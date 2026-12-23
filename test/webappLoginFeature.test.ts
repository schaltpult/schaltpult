// Username/password sign-in feature on the shared fake DOM: the form is built
// once, revealed only by the shell surface, posts strict JSON, disables its
// controls while pending and keeps a stale generation from touching the form.

import assert from "node:assert/strict";
import { join, resolve } from "node:path";
import { Element, loadWebviewModule, minimalContext, textOf, type MinimalContext } from "./support/fakeDom.js";
import { deferred, type Deferred } from "./support/deferred.js";
import { settle } from "./support/ticks.js";

type LoginFeature = { mount(): void; open(focus?: boolean): void; close(): void };
type ShellLike = {
  regions: { login: Element };
  showSurface(surface: "launcher" | "empty" | "chat" | "login"): void;
};

type ResponseLike = { ok: boolean; status: number };

type FetchCall = { url: string; init: { method?: string; headers?: Record<string, string>; body?: string } };

type FieldElement = Element & { type?: string; name?: string; autocomplete?: string };

type Setup = {
  env: MinimalContext;
  shell: ShellLike;
  feature: LoginFeature;
  region: Element;
  username: FieldElement;
  password: FieldElement;
  submit: FieldElement;
  error: Element;
  fetchCalls: FetchCall[];
  logs: string[];
  readonly signedIn: number;
  respondNext(response: ResponseLike | Promise<ResponseLike>): void;
  formElement(): Element;
};

function setup(): Setup {
  const env = minimalContext();
  const logs: string[] = [];
  const spy = (...args: unknown[]): void => {
    logs.push(args.map(value => {
      try { return typeof value === "string" ? value : JSON.stringify(value); } catch { return String(value); }
    }).join(" "));
  };
  env.context.console = { log: spy, info: spy, warn: spy, error: spy, debug: spy };
  const fetchCalls: FetchCall[] = [];
  const responseQueue: Array<ResponseLike | Promise<ResponseLike>> = [];
  env.context.fetch = async (url: unknown, init: unknown) => {
    fetchCalls.push({ url: String(url), init: (init ?? {}) as FetchCall["init"] });
    const queued = responseQueue.shift();
    return queued ?? { ok: false, status: 500 };
  };
  const { createShell } = loadWebviewModule(env.context, resolve(__dirname, "../src/webapp/shell.js")) as {
    createShell(args: { root: Element; on: Record<string, never> }): ShellLike;
  };
  const shell = createShell({ root: env.root, on: {} });
  const region = shell.regions.login;
  let signedIn = 0;
  const module = loadWebviewModule(
    env.context,
    join(__dirname, "..", "src", "webapp", "features", "loginFeature.js"),
  ) as { createLoginFeature(ctx: { http: unknown; shell: ShellLike; onSignedIn(): void }): LoginFeature };
  const { browserHttp } = loadWebviewModule(env.context, resolve(__dirname, "../src/webapp/browserPorts.js")) as { browserHttp: unknown };
  const feature = module.createLoginFeature({ http: browserHttp, shell, onSignedIn: () => { signedIn += 1; } });
  const form = () => {
    const found = region.querySelector("[data-role='login-form']");
    assert.ok(found, "the form is mounted");
    return found;
  };
  const field = (role: string): FieldElement => {
    const found = region.querySelector(`[data-role='${role}']`);
    assert.ok(found, `missing field ${role}`);
    return found;
  };
  return {
    env,
    shell,
    feature,
    region,
    get username() { return field("login-username"); },
    get password() { return field("login-password"); },
    get submit() { return field("login-submit"); },
    get error() { return field("login-error"); },
    fetchCalls,
    logs,
    get signedIn() { return signedIn; },
    respondNext: response => { responseQueue.push(response); },
    formElement: form,
  };
}

function submitForm(s: Setup): void {
  const prevented = s.formElement().dispatch("submit");
  assert.equal(prevented, true, "the submit listener prevents the default navigation");
}

describe("webapp login feature (compiled module via shared fakeDom)", () => {
  it("mounts the form hidden until the shell shows the login surface, with accessible controls", () => {
    const s = setup();
    const shell = s.shell;
    assert.equal(s.region.hidden, true, "the login region starts hidden");
    assert.equal(s.region.querySelector("[data-role='login-form']"), undefined, "nothing is built into the region before mount");
    s.feature.mount();
    assert.equal(s.region.hidden, true, "mount never shows the surface itself");
    const form = s.formElement();
    assert.equal(form.tag, "form");
    assert.equal(form.getAttribute("novalidate"), "");
    assert.equal(form.getAttribute("aria-labelledby"), "login-heading");

    const heading = s.region.find(node => node.id === "login-heading");
    assert.equal(heading?.textContent, "Sign in");
    assert.equal(s.username.type, "text");
    assert.equal(s.username.name, "username");
    assert.equal(s.username.autocomplete, "username");
    assert.equal(s.password.type, "password");
    assert.equal(s.password.name, "password");
    assert.equal(s.password.autocomplete, "current-password");
    assert.equal(s.submit.tag, "button");
    assert.equal(s.submit.type, "submit");
    assert.equal(s.submit.textContent, "Sign in");
    const labels = form.querySelectorAll("label");
    assert.deepEqual(labels.map(label => label.textContent), ["Username", "Password"]);
    assert.deepEqual(labels.map(label => (label as Element & { htmlFor?: string }).htmlFor), [s.username.id, s.password.id]);
    assert.equal(s.error.hidden, true);
    assert.equal(s.error.getAttribute("role"), "alert");

    shell.showSurface("login");
    assert.equal(s.region.hidden, false);
    assert.equal(shell.regions.login.hidden, false);
    shell.showSurface("empty");
    assert.equal(s.region.hidden, true, "another surface hides the login region again");
    const hiddenSurfaces = ["chat", "empty", "launcher"].map(surface => {
      shell.showSurface(surface as "chat" | "empty" | "launcher");
      return s.region.hidden;
    });
    assert.deepEqual(hiddenSurfaces, [true, true, true]);
  });

  it("posts strict JSON to the password route with the typed credentials", async () => {
    const s = setup();
    s.feature.mount();
    s.username.value = "alice";
    s.password.value = "correct-horse-battery-staple";
    s.respondNext({ ok: true, status: 200 });
    submitForm(s);
    await settle();
    assert.equal(s.fetchCalls.length, 1);
    const call = s.fetchCalls[0]!;
    assert.equal(call.url, "/api/session/password");
    assert.equal(call.init.method, "POST");
    assert.equal(call.init.headers?.["Content-Type"], "application/json");
    assert.deepEqual(JSON.parse(call.init.body ?? ""), {
      username: "alice",
      password: "correct-horse-battery-staple",
    });
    assert.equal(s.signedIn, 1);
  });

  it("disables every control while pending, ignores a second submit, and re-enables after a 401", async () => {
    const s = setup();
    s.feature.mount();
    s.username.value = "alice";
    s.password.value = "wrong-password-123";
    const pending = deferred<ResponseLike>();
    s.respondNext(pending.promise);
    submitForm(s);
    assert.equal(s.username.disabled, true);
    assert.equal(s.password.disabled, true);
    assert.equal(s.submit.disabled, true);
    assert.equal(s.formElement().getAttribute("data-busy"), "true");

    submitForm(s);
    assert.equal(s.fetchCalls.length, 1, "a double submit while pending is ignored");

    pending.resolve({ ok: false, status: 401 });
    await settle();
    assert.equal(s.username.disabled, false);
    assert.equal(s.password.disabled, false);
    assert.equal(s.submit.disabled, false);
    assert.equal(s.formElement().hasAttribute("data-busy"), false);
    assert.equal(s.error.hidden, false);
    assert.equal(s.error.textContent, "Invalid username or password.");
    assert.equal(s.username.value, "alice", "the username survives a rejected attempt");
    assert.equal(s.password.value, "wrong-password-123", "the password survives a rejected attempt");
    assert.equal(s.signedIn, 0);
    assert.ok(!s.logs.some(line => line.includes("wrong-password-123")), "the password is never logged");
  });

  it("clears the password and calls onSignedIn once on a 200", async () => {
    const s = setup();
    s.feature.mount();
    s.username.value = "alice";
    s.password.value = "correct-horse-battery-staple";
    const pending = deferred<ResponseLike>();
    s.respondNext(pending.promise);
    submitForm(s);
    pending.resolve({ ok: true, status: 200 });
    await settle();
    await settle();
    assert.equal(s.signedIn, 1);
    assert.equal(s.password.value, "", "the password is cleared once accepted");
    assert.equal(s.username.value, "alice");
    assert.equal(s.error.hidden, true);
    assert.equal(s.submit.disabled, false);
    assert.equal(s.formElement().hasAttribute("data-busy"), false);
    assert.ok(!s.logs.some(line => line.includes("correct-horse-battery-staple")), "the password is never logged");
  });

  it("maps 429 to the rate-limit copy, other statuses and network failures to the generic copy", async () => {
    const s = setup();
    s.feature.mount();
    s.username.value = "alice";
    s.password.value = "secret-password-123";

    s.respondNext({ ok: false, status: 429 });
    submitForm(s);
    await settle();
    assert.equal(s.error.hidden, false);
    assert.equal(s.error.textContent, "Too many attempts — wait a moment and try again.");
    assert.equal(s.signedIn, 0);
    assert.equal(s.password.value, "secret-password-123", "a rate-limited attempt keeps the values");

    s.respondNext({ ok: false, status: 500 });
    submitForm(s);
    await settle();
    assert.equal(s.error.textContent, "Sign-in failed. Try again.");

    s.respondNext(Promise.reject(new Error("network down")));
    submitForm(s);
    await settle();
    assert.equal(s.error.textContent, "Sign-in failed. Try again.");
    assert.equal(s.username.disabled, false);
    assert.equal(s.password.disabled, false);
    assert.equal(s.submit.disabled, false);
    assert.equal(s.formElement().hasAttribute("data-busy"), false);

    // A later successful response clears the previous error.
    s.respondNext({ ok: true, status: 200 });
    submitForm(s);
    await settle();
    await settle();
    assert.equal(s.signedIn, 1);
    assert.equal(s.error.hidden, true);
    assert.equal(s.error.textContent, "");
    assert.ok(!s.logs.some(line => line.includes("secret-password-123")));
  });

  it("open(true) focuses the username, open(false) never steals focus, and open resets error and busy state", async () => {
    const s = setup();
    s.feature.mount();
    s.env.document.activeElement = null;
    s.feature.open(true);
    assert.equal(s.env.document.activeElement, s.username);

    s.submit.focus();
    s.feature.open(false);
    assert.equal(s.env.document.activeElement, s.submit, "a non-focusing open leaves focus where it was");

    // Show an error, then open again: the error is cleared and the username is focused.
    s.username.value = "alice";
    s.password.value = "wrong-password-123";
    s.respondNext({ ok: false, status: 401 });
    submitForm(s);
    await settle();
    assert.equal(s.error.hidden, false);
    s.feature.open(true);
    assert.equal(s.env.document.activeElement, s.username);
    assert.equal(s.error.hidden, true);
    assert.equal(s.error.textContent, "");
    assert.equal(s.password.value, "", "open starts with a fresh password field");

    // Open while a request is pending: controls re-enable and the late response is ignored.
    const pending = deferred<ResponseLike>();
    s.respondNext(pending.promise);
    submitForm(s);
    assert.equal(s.username.disabled, true);
    s.feature.open(true);
    assert.equal(s.username.disabled, false);
    assert.equal(s.password.disabled, false);
    assert.equal(s.submit.disabled, false);
    assert.equal(s.formElement().hasAttribute("data-busy"), false);
    pending.resolve({ ok: true, status: 200 });
    await settle();
    await settle();
    assert.equal(s.signedIn, 0, "a late success after open is ignored");
    assert.equal(s.error.hidden, true);
  });

  it("close resets busy, error and password, and stale responses from before close are ignored", async () => {
    const s = setup();
    s.feature.mount();
    s.username.value = "alice";
    s.password.value = "wrong-password-123";
    const pendingSuccess = deferred<ResponseLike>();
    s.respondNext(pendingSuccess.promise);
    submitForm(s);
    assert.equal(s.username.disabled, true);
    s.feature.close();
    assert.equal(s.username.disabled, false);
    assert.equal(s.password.disabled, false);
    assert.equal(s.submit.disabled, false);
    assert.equal(s.formElement().hasAttribute("data-busy"), false);
    assert.equal(s.password.value, "");
    assert.equal(s.error.hidden, true);
    pendingSuccess.resolve({ ok: true, status: 200 });
    await settle();
    await settle();
    assert.equal(s.signedIn, 0, "a late 200 after close never enters the authorized boot");

    // Reopen, submit, close while pending, then deliver a late 401: no error appears.
    s.feature.open(false);
    s.password.value = "wrong-password-123";
    const pendingFailure = deferred<ResponseLike>();
    s.respondNext(pendingFailure.promise);
    submitForm(s);
    s.feature.close();
    pendingFailure.resolve({ ok: false, status: 401 });
    await settle();
    assert.equal(s.error.hidden, true);
    assert.equal(s.error.textContent, "");
    assert.equal(s.signedIn, 0);
  });

  it("textOf keeps the form copy local (no catalog lookup) and the submit control names Sign in", () => {
    const s = setup();
    s.feature.mount();
    assert.match(textOf(s.formElement()), /Sign in/);
    assert.match(textOf(s.formElement()), /Username/);
    assert.match(textOf(s.formElement()), /Password/);
  });
});
