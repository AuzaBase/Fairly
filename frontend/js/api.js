// Thin client for the backend API. Everything here is public data or creator-signed writes.
import { CONFIG } from "./config.js";

async function call(path, init) {
  let res;
  try {
    res = await fetch(`${CONFIG.apiBase}${path}`, { headers: { "content-type": "application/json" }, ...init });
  } catch {
    throw new Error("Could not reach the Fairly API. Check that the backend is running.");
  }
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json.error || `API error ${res.status}`);
  return json;
}

export const api = {
  config: () => call("/api/config"),
  campaigns: () => call("/api/campaigns").then((r) => r.campaigns),
  campaign: (sale) => call(`/api/campaigns/${sale}`).then((r) => r.campaign),
  saveMetadata: (body) => call("/api/metadata", { method: "POST", body: JSON.stringify(body) }),
  launch: (id) => call(`/api/launch/${id}`),
  reportLaunchTx: (body) => call("/api/launch-tx", { method: "POST", body: JSON.stringify(body) }),
};
