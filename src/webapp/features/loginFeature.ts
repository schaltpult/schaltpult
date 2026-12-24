// Username/password sign-in for the standalone browser app. Webapp-only:
// VS Code has no equivalent. Copy stays local to this feature (not a catalog entry).

import type { ClientHttp } from "../../client/ports.js";
import { brandLockup } from "../brand.js";
import type { ShellController } from "../shell.js";

const ERROR_INVALID = "Invalid username or password.";
const ERROR_RATE_LIMITED = "Too many attempts — wait a moment and try again.";
const ERROR_GENERIC = "Sign-in failed. Try again.";

export type LoginFeatureCtx = {
  readonly http: ClientHttp;
  readonly shell: ShellController;
  /** Called once the session cookie is set; enters the authorized boot. */
  onSignedIn(): void | Promise<void>;
};

export type LoginFeature = {
  /** Append the form into the shell's login region. */
  mount(): void;
  /** Show a fresh form; focuses the username field unless `focus === false`. */
  open(focus?: boolean): void;
  /** Reset the form and invalidate any in-flight sign-in. */
  close(): void;
};

export function createLoginFeature(ctx: LoginFeatureCtx): LoginFeature {
  const form = document.createElement("form");
  form.dataset.role = "login-form";
  form.setAttribute("novalidate", "");
  form.setAttribute("autocomplete", "on");

  const brand = brandLockup(48);

  const heading = document.createElement("h2");
  heading.id = "login-heading";
  heading.textContent = "Sign in";
  form.setAttribute("aria-labelledby", heading.id);

  const error = document.createElement("p");
  error.dataset.role = "login-error";
  error.setAttribute("role", "alert");
  error.hidden = true;

  const usernameLabel = document.createElement("label");
  usernameLabel.htmlFor = "login-username";
  usernameLabel.textContent = "Username";
  const username = document.createElement("input");
  username.id = "login-username";
  username.name = "username";
  username.type = "text";
  username.autocomplete = "username";
  username.dataset.role = "login-username";

  const passwordLabel = document.createElement("label");
  passwordLabel.htmlFor = "login-password";
  passwordLabel.textContent = "Password";
  const password = document.createElement("input");
  password.id = "login-password";
  password.name = "password";
  password.type = "password";
  password.autocomplete = "current-password";
  password.dataset.role = "login-password";

  const submit = document.createElement("button");
  submit.type = "submit";
  submit.className = "acp-btn";
  submit.dataset.variant = "primary";
  submit.dataset.role = "login-submit";
  submit.textContent = "Sign in";

  form.append(brand, heading, error, usernameLabel, username, passwordLabel, password, submit);

  /** Bumped on submit/open/close; a response from an older generation is
   * dropped instead of touching the form or entering the authorized boot. */
  let generation = 0;
  let busy = false;

  function clearError(): void {
    error.textContent = "";
    error.hidden = true;
  }
  function showError(message: string): void {
    error.textContent = message;
    error.hidden = false;
  }
  function setBusy(next: boolean): void {
    busy = next;
    username.disabled = next;
    password.disabled = next;
    submit.disabled = next;
    if (next) form.setAttribute("data-busy", "true");
    else form.removeAttribute("data-busy");
  }

  async function submitPassword(): Promise<void> {
    if (busy) return;
    const gen = ++generation;
    setBusy(true);
    clearError();
    try {
      const response = await ctx.http("/api/session/password", { method: "POST", json: { username: username.value, password: password.value } });
      if (gen !== generation) return;
      if (response.ok) {
        password.value = "";
        setBusy(false);
        try { await ctx.onSignedIn(); } catch { /* main owns the connection state */ }
        return;
      }
      setBusy(false);
      showError(response.status === 401 ? ERROR_INVALID : response.status === 429 ? ERROR_RATE_LIMITED : ERROR_GENERIC);
    } catch {
      if (gen !== generation) return;
      setBusy(false);
      showError(ERROR_GENERIC);
    }
  }

  form.addEventListener("submit", event => {
    event.preventDefault();
    void submitPassword();
  });

  function reset(): void {
    generation += 1;
    setBusy(false);
    clearError();
    password.value = "";
  }

  return {
    mount() {
      ctx.shell.regions.login.replaceChildren(form);
    },
    open(focus = true) {
      reset();
      if (focus) username.focus();
    },
    close() {
      reset();
    },
  };
}
