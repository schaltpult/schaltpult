// HTTP and WebSocket probe helpers for the auth/host suites. Every socket
// probe terminates its client on every path and has a timeout, so a refused or
// silent upgrade fails the test instead of hanging until mocha's deadline.
import http from "node:http";
import { openSocket } from "./wsClient.js";

export type HttpResult = { status: number; headers: http.IncomingHttpHeaders; body: string };

export type HttpRequestOptions = {
  method?: string;
  headers?: Record<string, string>;
  body?: string | Buffer;
  localAddress?: string;
  /** Abort the request after this long (default 10 000 ms). */
  timeoutMs?: number;
};

/** One request to `127.0.0.1:port`; resolves status, headers and the text body. */
export function httpRequest(port: number, path: string, options: HttpRequestOptions = {}): Promise<HttpResult> {
  const timeoutMs = options.timeoutMs ?? 10_000;
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (run: () => void): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      run();
    };
    const req = http.request({
      host: "127.0.0.1",
      port,
      path,
      method: options.method ?? "GET",
      headers: options.headers,
      ...(options.localAddress === undefined ? {} : { localAddress: options.localAddress }),
    }, res => {
      const chunks: Buffer[] = [];
      res.on("data", chunk => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)));
      res.on("end", () => finish(() => resolve({
        status: res.statusCode ?? 0,
        headers: res.headers,
        body: Buffer.concat(chunks).toString("utf8"),
      })));
    });
    const timer = setTimeout(() => {
      req.destroy(new Error(`timed out after ${timeoutMs}ms: ${options.method ?? "GET"} ${path}`));
    }, timeoutMs);
    req.on("error", error => finish(() => reject(error)));
    req.end(options.body);
  });
}

/** Status of a refused WS upgrade; rejects when the upgrade is admitted. The
 *  socket is always terminated before settling. */
export function wsUpgradeStatus(port: number, headers: Record<string, string>, timeoutMs = 5000): Promise<number> {
  return new Promise((resolve, reject) => {
    let settled = false;
    let timer: NodeJS.Timeout | undefined;
    const ws = openSocket(`http://127.0.0.1:${port}`, headers.cookie ?? "", {
      headers,
      onUnexpectedResponse: res => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        ws.terminate();
        resolve(res.statusCode ?? 0);
      },
    });
    const fail = (error: Error): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      ws.terminate();
      reject(error);
    };
    timer = setTimeout(() => fail(new Error(`upgrade status timeout after ${timeoutMs}ms`)), timeoutMs);
    ws.once("open", () => fail(new Error("upgrade was admitted")));
    ws.once("error", error => fail(error instanceof Error ? error : new Error(String(error))));
    ws.once("close", () => fail(new Error("socket closed before an answer")));
  });
}

export type WsConnectionStatus =
  | { status: 101; frame: Record<string, unknown> }
  | { status: number; frame?: undefined };

/** Connect a WS upgrade and report either the HTTP refusal status or the
 *  first frame after an admitted upgrade. Always terminates the socket. */
export function wsConnectionStatus(
  port: number,
  headers: Record<string, string>,
  options: { timeoutMs?: number } = {},
): Promise<WsConnectionStatus> {
  const timeoutMs = options.timeoutMs ?? 5000;
  return new Promise((resolve, reject) => {
    let settled = false;
    let timer: NodeJS.Timeout | undefined;
    const ws = openSocket(`http://127.0.0.1:${port}`, headers.cookie ?? "", {
      headers,
      onUnexpectedResponse: res => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        ws.terminate();
        resolve({ status: res.statusCode ?? 0 });
      },
    });
    const fail = (error: Error): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      ws.terminate();
      reject(error);
    };
    timer = setTimeout(() => fail(new Error(`WS probe timeout after ${timeoutMs}ms`)), timeoutMs);
    ws.once("message", data => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      ws.terminate();
      try {
        resolve({ status: 101, frame: JSON.parse(data.toString()) as Record<string, unknown> });
      } catch (error) {
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
    ws.once("error", error => fail(error instanceof Error ? error : new Error(String(error))));
    ws.once("close", () => fail(new Error("socket closed before an answer")));
  });
}
