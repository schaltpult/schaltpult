param([Parameter(Mandatory=$true)][string]$PipeName)
$ErrorActionPreference = 'Stop'
try {
Add-Type -ReferencedAssemblies 'System.Web.Extensions','System.Core' -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Collections.Concurrent;
using System.Diagnostics;
using System.IO;
using System.IO.Pipes;
using System.Runtime.InteropServices;
using System.Security.AccessControl;
using System.Security.Principal;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;

public static class OwnedAgentBridge {
    [DllImport("kernel32.dll", SetLastError=true)] static extern IntPtr CreateJobObject(IntPtr attributes, string name);
    [DllImport("kernel32.dll", SetLastError=true)] static extern bool SetInformationJobObject(IntPtr job, int kind, ref Limits limits, uint size);
    [DllImport("kernel32.dll", SetLastError=true)] static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);
    [DllImport("kernel32.dll", SetLastError=true)] static extern bool TerminateJobObject(IntPtr job, uint code);
    [DllImport("kernel32.dll", SetLastError=true)] static extern bool TerminateProcess(IntPtr process, uint code);
    [DllImport("kernel32.dll", SetLastError=true)] static extern bool QueryInformationJobObject(IntPtr job, int kind, out Accounting accounting, uint size, IntPtr returned);
    [DllImport("kernel32.dll", SetLastError=true)] static extern bool CloseHandle(IntPtr handle);
    [DllImport("kernel32.dll")] static extern IntPtr GetCurrentProcess();
    [DllImport("kernel32.dll")] static extern IntPtr GetStdHandle(int kind);
    [StructLayout(LayoutKind.Sequential)] struct BasicLimits {
        public long ProcessTime, JobTime;
        public uint Flags;
        public UIntPtr MinWorking, MaxWorking;
        public uint ActiveProcessLimit;
        public UIntPtr Affinity;
        public uint Priority, Scheduling;
    }
    [StructLayout(LayoutKind.Sequential)] struct IoCounters { public ulong Read, Write, Other, ReadBytes, WriteBytes, OtherBytes; }
    [StructLayout(LayoutKind.Sequential)] struct Limits {
        public BasicLimits Basic;
        public IoCounters Io;
        public UIntPtr ProcessMemory, JobMemory, PeakProcessMemory, PeakJobMemory;
    }
    [StructLayout(LayoutKind.Sequential)] struct Accounting {
        public long UserTime, KernelTime, PeriodUserTime, PeriodKernelTime;
        public uint PageFaults, TotalProcesses, ActiveProcesses, TerminatedProcesses;
    }
    static IntPtr job;
    static StreamWriter writer;
    static readonly object outputLock = new object();
    static readonly object stopLock = new object();
    static readonly object exitLock = new object();
    static bool exitReported;
    static bool stopping;
    static bool forceRequested;
    static Process agent;
    static readonly BlockingCollection<Action> inputRequests = new BlockingCollection<Action>();
    static Exception NativeError(string operation) {
        return new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error(), operation);
    }
    static void Check(bool result, string operation) { if (!result) throw NativeError(operation); }
    static void TerminateOwnedJob() {
        if (TerminateJobObject(job, 1)) return;
        Exception error = NativeError("TerminateJobObject");
        Accounting counts;
        if (QueryInformationJobObject(job, 1, out counts, (uint)Marshal.SizeOf(typeof(Accounting)), IntPtr.Zero)
            && counts.ActiveProcesses == 0) return;
        throw error;
    }
    static void Send(object message) {
        lock (outputLock) {
            if (writer != null) { writer.WriteLine(new JavaScriptSerializer().Serialize(message)); writer.Flush(); }
        }
    }
    static void Retire() {
        // WR-06: only the stopping flag lives under stopLock — the teardown
        // below does blocking I/O (Send needs outputLock; WaitForExit is
        // unbounded) and must never hold stopLock.
        lock (stopLock) {
            if (stopping) return;
            stopping = true;
        }
        if (job == IntPtr.Zero) Environment.Exit(1);
        if (agent != null) {
            if (!agent.HasExited && !TerminateProcess(agent.Handle, 1) && !agent.HasExited) throw NativeError("TerminateProcess owned root");
            agent.WaitForExit();
            ReportExit();
        }
        Accounting counts;
        Check(QueryInformationJobObject(job, 1, out counts, (uint)Marshal.SizeOf(typeof(Accounting)), IntPtr.Zero), "QueryInformationJobObject");
        // The sole job handle belongs to this helper; helper death retires every member.
        try { Send(new { type = "retiring" }); } catch (IOException) { }
        TerminateOwnedJob();
    }
    static void Force() {
        // Force has a separate claim; an ordinary stop may still be running.
        lock (stopLock) {
            if (forceRequested) return;
            forceRequested = true;
            stopping = true;
        }
        if (job == IntPtr.Zero) Environment.Exit(1);
        try { Send(new { type = "retiring" }); } catch (IOException) { }
        TerminateOwnedJob();
    }
    static bool IsStopping() {
        lock (stopLock) { return stopping; }
    }
    static void ReportExit() {
        lock (exitLock) {
            if (exitReported) return;
            exitReported = true;
            try { Send(new { type = "exit", code = agent.ExitCode }); } catch (IOException) { }
        }
    }
    public static string Quote(string value) {
        StringBuilder b = new StringBuilder("\"");
        int slashes = 0;
        foreach (char c in value) {
            if (c == '\\') { slashes++; continue; }
            if (c == '"') { b.Append('\\', slashes * 2 + 1); b.Append(c); }
            else { b.Append('\\', slashes); b.Append(c); }
            slashes = 0;
        }
        b.Append('\\', slashes * 2); b.Append('"');
        return b.ToString();
    }
    static string Executable(string command, string cwd, Dictionary<string, string> env) {
        if (String.IsNullOrEmpty(command) || command.IndexOf('\0') >= 0) throw new ArgumentException("Invalid executable");
        List<string> bases = new List<string>();
        if (Path.IsPathRooted(command)) bases.Add(command);
        else if (command.IndexOfAny(new char[] { '/', '\\' }) >= 0) bases.Add(Path.GetFullPath(Path.Combine(cwd, command)));
        else {
            string path;
            if (!env.TryGetValue("PATH", out path)) throw new ArgumentException("Executable lookup requires PATH");
            foreach (string dir in path.Split(';')) {
                if (dir.Length != 0) bases.Add(Path.Combine(Path.IsPathRooted(dir) ? dir : Path.Combine(cwd, dir), command));
            }
        }
        foreach (string candidate in bases) {
            string ext = Path.GetExtension(candidate);
            if (ext.Length != 0 && File.Exists(candidate)) {
                if (!String.Equals(ext, ".exe", StringComparison.OrdinalIgnoreCase)) throw new ArgumentException("Agent executable must be a native .exe; shell scripts are not supported");
                return Path.GetFullPath(candidate);
            }
            if (!String.Equals(ext, ".exe", StringComparison.OrdinalIgnoreCase)) {
                string withExe = candidate + ".exe";
                if (File.Exists(withExe)) return Path.GetFullPath(withExe);
            }
        }
        throw new FileNotFoundException("Agent executable not found", command);
    }
    static Thread Relay(Stream input, Stream output, int closeHandle) {
        Thread t = new Thread(delegate() {
            try { input.CopyTo(output); output.Flush(); }
            catch (Exception e) {
                if (!stopping) {
                    try { Send(new { type = "error", error = e.Message }); } catch { }
                }
            } finally {
                if (closeHandle != 0) {
                    if (!CloseHandle(GetStdHandle(closeHandle))) {
                        try { Send(new { type = "error", error = NativeError("CloseHandle stdio").Message }); } catch { }
                    }
                }
            }
        });
        t.IsBackground = true; t.Start(); return t;
    }
    public static void Run(string pipeName) {
        try {
            PipeSecurity security = new PipeSecurity();
            security.SetAccessRuleProtection(true, false);
            security.AddAccessRule(new PipeAccessRule(WindowsIdentity.GetCurrent().User, PipeAccessRights.FullControl, AccessControlType.Allow));
            using (NamedPipeServerStream pipe = new NamedPipeServerStream(pipeName, PipeDirection.InOut, 1, PipeTransmissionMode.Byte, PipeOptions.None, 4096, 4096, security)) {
                // Inherited stdin carries lifetime only; EOF means actual owner loss, even before control attaches.
                Stream hostInput = Console.OpenStandardInput();
                Stream hostOutput = Console.OpenStandardOutput();
                Stream hostError = Console.OpenStandardError();
                Thread owner = new Thread(delegate() {
                    try {
                        while (hostInput.ReadByte() != -1) { }
                        Retire();
                    } catch (IOException) { Retire(); }
                      catch (ObjectDisposedException) { }
                });
                owner.IsBackground = true; owner.Start();
                pipe.WaitForConnection();
                writer = new StreamWriter(pipe, new UTF8Encoding(false), 4096, true);
                StreamReader reader = new StreamReader(pipe, new UTF8Encoding(false), false, 4096, true);
            job = CreateJobObject(IntPtr.Zero, null);
            if (job == IntPtr.Zero) throw NativeError("CreateJobObject");
            Limits limits = new Limits();
            limits.Basic.Flags = 0x2000;
            Check(SetInformationJobObject(job, 9, ref limits, (uint)Marshal.SizeOf(typeof(Limits))), "SetInformationJobObject");
            Check(AssignProcessToJobObject(job, GetCurrentProcess()), "AssignProcessToJobObject; enclosing job may forbid nesting");
                string configText = reader.ReadLine();
                if (configText == null) { Retire(); return; }
                Dictionary<string, object> config = new JavaScriptSerializer().Deserialize<Dictionary<string, object>>(configText);
                string cwd = (string)config["cwd"];
                Dictionary<string, string> env = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
                foreach (KeyValuePair<string, object> pair in (Dictionary<string, object>)config["env"]) {
                    if (pair.Value != null) env[pair.Key] = (string)pair.Value;
                }
                ProcessStartInfo start = new ProcessStartInfo();
                start.FileName = Executable((string)config["command"], cwd, env);
                StringBuilder args = new StringBuilder();
                foreach (object arg in (System.Collections.IEnumerable)config["args"]) {
                    string value = (string)arg;
                    if (value.IndexOf('\0') >= 0) throw new ArgumentException("NUL in argv");
                    if (args.Length > 0) args.Append(' ');
                    args.Append(Quote(value));
                }
                start.Arguments = args.ToString(); start.WorkingDirectory = cwd;
                start.UseShellExecute = false; start.CreateNoWindow = true;
                start.RedirectStandardInput = true; start.RedirectStandardOutput = true; start.RedirectStandardError = true;
                start.EnvironmentVariables.Clear();
                foreach (KeyValuePair<string, string> pair in env) start.EnvironmentVariables[pair.Key] = pair.Value;
                Process launched = new Process(); launched.StartInfo = start;
                if (!launched.Start()) throw new InvalidOperationException("Agent launch failed");
                agent = launched;
                Thread stdin = new Thread(delegate() {
                    bool inputClosed = false;
                    foreach (Action request in inputRequests.GetConsumingEnumerable()) {
                        if (inputClosed) continue;
                        try { request(); }
                        catch (IOException e) {
                            inputClosed = true;
                            try { agent.StandardInput.Close(); } catch (IOException) { }
                            try { Send(new { type = "inputError", error = e.Message }); } catch (IOException) { }
                        } catch (ObjectDisposedException) { inputClosed = true; }
                    }
                });
                stdin.IsBackground = true; stdin.Start();
                Relay(agent.StandardOutput.BaseStream, hostOutput, -11);
                Relay(agent.StandardError.BaseStream, hostError, -12);
                Send(new { type = "ready" });
                Thread exit = new Thread(delegate() {
                    agent.WaitForExit();
                    ReportExit();
                });
                exit.IsBackground = true; exit.Start();
                string line;
                while ((line = reader.ReadLine()) != null) {
                    Dictionary<string, object> request = new JavaScriptSerializer().Deserialize<Dictionary<string, object>>(line);
                    string type = (string)request["type"];
                    if (type == "input") {
                        byte[] bytes = Convert.FromBase64String((string)request["data"]);
                        inputRequests.Add(delegate() {
                            agent.StandardInput.BaseStream.Write(bytes, 0, bytes.Length);
                            agent.StandardInput.BaseStream.Flush();
                        });
                        continue;
                    }
                    if (type == "inputEnd") {
                        inputRequests.Add(delegate() { agent.StandardInput.Close(); });
                        inputRequests.CompleteAdding();
                        continue;
                    }
                    if (type == "force") {
                        Force();
                        return;
                    }
                    if (type != "stop") throw new ArgumentException("Invalid ownership request");
                    // Windows has no SIGTERM; close input, then retire the entire job at 5s.
                    if (IsStopping()) continue;
                    Thread deadline = new Thread(delegate() { Thread.Sleep(5000); Retire(); });
                    deadline.IsBackground = true; deadline.Start();
                    if (!inputRequests.IsAddingCompleted)
                        inputRequests.Add(delegate() { agent.StandardInput.Close(); });
                }
                Retire();
            }
        } catch (Exception e) {
            try { Send(new { type = "error", error = e.Message }); } catch { }
        } finally {
            if (job != IntPtr.Zero && !CloseHandle(job)) {
                try { Send(new { type = "error", error = NativeError("CloseHandle job").Message }); } catch { }
            }
        }
    }
}
'@ | Out-Null
[OwnedAgentBridge]::Run($PipeName)
} catch { exit 1 }
