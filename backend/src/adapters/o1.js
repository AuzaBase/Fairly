// O1 Exchange Launchpad adapter.
// Docs (fetched 2026-12-14): https://docs.o1.exchange/launchpad/api/quickstart.md and /launches.md
// Base URL: https://api.launch.o1.exchange/v1
// Auth: header `x-api-key`, read from the server-side env var O1_API_KEY only. Never sent to the browser.
// The API returns UNSIGNED wallet steps for the creator wallet to sign. This adapter never signs anything.

export class AdapterError extends Error {
  constructor(message, { platform, status, retryable, body } = {}) {
    super(message);
    this.name = "AdapterError";
    this.platform = platform;
    this.status = status;
    this.retryable = Boolean(retryable);
    this.body = body;
  }
}

export class O1Adapter {
  constructor({ baseUrl = "https://api.launch.o1.exchange/v1", apiKey = "", fetchImpl = fetch, timeoutMs = 15000 } = {}) {
    this.platform = "O1";
    this.baseUrl = baseUrl.replace(/\/$/, "");
    this.apiKey = apiKey;
    this.fetch = fetchImpl;
    this.timeoutMs = timeoutMs;
  }

  async #request(method, path, body) {
    const headers = { accept: "application/json" };
    if (body !== undefined) headers["content-type"] = "application/json";
    if (this.apiKey) headers["x-api-key"] = this.apiKey;

    let res;
    try {
      res = await this.fetch(`${this.baseUrl}${path}`, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (err) {
      throw new AdapterError(`O1 request failed: ${err.message}`, { platform: "O1", retryable: true });
    }

    let json = null;
    const text = await res.text();
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = null;
    }

    if (!res.ok) {
      const retryable = res.status === 429 || res.status >= 500;
      throw new AdapterError(`O1 returned HTTP ${res.status}`, { platform: "O1", status: res.status, retryable, body: json });
    }
    if (json === null) {
      throw new AdapterError("O1 returned a non-JSON body", { platform: "O1", status: res.status, retryable: true });
    }
    return json;
  }

  /**
   * Build the unsigned launch steps. Caller (creator wallet) must sign them.
   * @param {object} input { chainId, creator, name, symbol, description, imageBase64?, imageType?, quoteAddress, idempotencyKey }
   */
  async prepareLaunch(input) {
    if (!input.creator || !input.name || !input.symbol) {
      throw new AdapterError("prepareLaunch requires creator, name and symbol", { platform: "O1" });
    }
    const body = {
      chain_id: input.chainId ?? 8453,
      creator: input.creator,
      market: "standard",
      quote_address: input.quoteAddress,
      token: {
        name: input.name,
        symbol: input.symbol,
        description: input.description ?? "",
        image_base64: input.imageBase64,
        image_type: input.imageType,
      },
    };
    const json = await this.#request("POST", "/launches/prepare", body);
    return { steps: json.steps ?? json.transactions ?? json, raw: json };
  }

  /** Transaction status on Base. Used to confirm the launch transaction before any on-chain step. */
  async getTransactionStatus(chainId, hash) {
    const json = await this.#request("GET", `/transactions/${chainId}/${hash}`);
    return { status: json.status ?? "unknown", tokenAddress: json.token_address ?? null, raw: json };
  }
}
