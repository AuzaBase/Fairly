// Feel.cash adapter.
// Docs (fetched 2026-12-14): https://docs.feel.cash/developers-and-integrators/api.md
// Base URL: https://api.feel.cash/v1 (no auth; read-only; 120 req / 60 s per IP).
// The public API documents ONLY GET /launches and GET /launches/:chain/:address.
// There is NO documented token-launch creation endpoint and NO trading endpoint.
// Therefore this adapter cannot create launches. It is a read-only verifier for Feel-listed coins.
// Feel launches must be executed through a path Feel documents (to be confirmed with Feel) and then verified on-chain.

import { AdapterError } from "./o1.js";

export class FeelLaunchUnsupportedError extends AdapterError {
  constructor() {
    super(
      "Feel.cash public API v1 has no token-launch creation endpoint. Feel launches cannot be started by this backend. " +
        "Confirm a documented Feel launch path before enabling Feel campaigns.",
      { platform: "Feel", retryable: false }
    );
    this.name = "FeelLaunchUnsupportedError";
  }
}

export class FeelAdapter {
  constructor({ baseUrl = "https://api.feel.cash/v1", fetchImpl = fetch, timeoutMs = 15000 } = {}) {
    this.platform = "Feel";
    this.baseUrl = baseUrl.replace(/\/$/, "");
    this.fetch = fetchImpl;
    this.timeoutMs = timeoutMs;
  }

  async #get(path) {
    let res;
    try {
      res = await this.fetch(`${this.baseUrl}${path}`, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(this.timeoutMs) });
    } catch (err) {
      throw new AdapterError(`Feel request failed: ${err.message}`, { platform: "Feel", retryable: true });
    }
    if (!res.ok) {
      throw new AdapterError(`Feel returned HTTP ${res.status}`, { platform: "Feel", status: res.status, retryable: res.status === 429 || res.status >= 500 });
    }
    return res.json();
  }

  async getLaunch(chain, address) {
    return this.#get(`/launches/${chain}/${address}`);
  }

  async listLaunches(params = {}) {
    const q = new URLSearchParams(Object.entries(params).filter(([, v]) => v !== undefined).map(([k, v]) => [k, String(v)]));
    return this.#get(`/launches${q.toString() ? `?${q}` : ""}`);
  }

  async prepareLaunch() {
    throw new FeelLaunchUnsupportedError();
  }
}
