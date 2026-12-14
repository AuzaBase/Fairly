// Read/write API for the frontend. Holds no secrets. Writes are signed by the campaign creator.
import http from "node:http";
import { verifyMessage } from "ethers";
import { buildSignedMetadata, MetadataError } from "./metadata.js";
import { LAUNCH_STATES } from "./keeper.js";
import { SALE_STATUS_NAMES, PLATFORM_NAMES } from "./chain.js";

const MAX_BODY = 300 * 1024;

export function launchTxMessage(sale, txHash, creator) {
  return `Fairly launch tx\nsale: ${sale.toLowerCase()}\ntx: ${txHash.toLowerCase()}\ncreator: ${creator.toLowerCase()}`;
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on("data", (c) => {
      size += c.length;
      if (size > MAX_BODY) {
        reject(Object.assign(new Error("body too large"), { status: 413 }));
        req.destroy();
      } else chunks.push(c);
    });
    req.on("end", () => {
      try {
        resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : {});
      } catch {
        reject(Object.assign(new Error("invalid JSON"), { status: 400 }));
      }
    });
    req.on("error", reject);
  });
}

function send(res, status, obj, origin) {
  res.writeHead(status, {
    "content-type": "application/json",
    "access-control-allow-origin": origin || "*",
    "access-control-allow-headers": "content-type",
    "access-control-allow-methods": "GET,POST,OPTIONS",
  });
  res.end(JSON.stringify(obj, (_, v) => (typeof v === "bigint" ? v.toString() : v)));
}

export function createServer({ chain, store, config, o1, log = () => {} }) {
  const allowedOrigin = config.corsOrigin || "*";

  async function listCampaigns() {
    const campaigns = await chain.listCampaigns();
    const out = [];
    for (const c of campaigns) {
      const snap = await chain.snapshot(c);
      out.push({
        id: c.id,
        sale: c.sale,
        distribution: c.distribution,
        creator: c.creator,
        platform: PLATFORM_NAMES[c.platform] ?? "unknown",
        deadline: c.deadline,
        targetWei: c.targetWei,
        totalSupply: c.totalSupply,
        publicTokens: c.publicTokens,
        status: SALE_STATUS_NAMES[snap.saleStatus] ?? "unknown",
        raised: snap.raised,
        targetUsdCents: snap.targetUsdCents,
        walletCapWei: snap.walletCapWei,
        contributorCount: snap.contributorCount,
        launched: snap.launched,
        metadata: store.getMetadata(c.sale),
        launchState: store.getLaunch(`campaign:${c.id}`)?.state ?? LAUNCH_STATES.NEW,
      });
    }
    return out;
  }

  async function findCampaign(sale) {
    const list = await chain.listCampaigns();
    return list.find((c) => c.sale.toLowerCase() === sale.toLowerCase()) ?? null;
  }

  return http.createServer(async (req, res) => {
    const url = new URL(req.url, "http://localhost");
    const origin = allowedOrigin;
    if (req.method === "OPTIONS") return send(res, 204, {}, origin);
    try {
      if (req.method === "GET" && url.pathname === "/") {
        return send(res, 200, {
          service: "Fairly API",
          website: "http://localhost:5173/index.html",
          endpoints: ["/api/health", "/api/config", "/api/campaigns", "/api/campaigns/:sale", "/api/metadata (POST)", "/api/launch/:id", "/api/launch-tx (POST)"],
        }, origin);
      }
      if (req.method === "GET" && url.pathname === "/api/health") {
        return send(res, 200, { ok: true, chainId: config.chainId }, origin);
      }
      if (req.method === "GET" && url.pathname === "/api/config") {
        return send(res, 200, {
          chainId: config.chainId,
          chainName: config.chainName,
          explorer: config.explorer,
          factoryAddress: config.factoryAddress,
        }, origin);
      }
      if (req.method === "GET" && url.pathname === "/api/campaigns") {
        return send(res, 200, { campaigns: await listCampaigns() }, origin);
      }
      const m = /^\/api\/campaigns\/(0x[0-9a-fA-F]{40})$/.exec(url.pathname);
      if (req.method === "GET" && m) {
        const c = await findCampaign(m[1]);
        if (!c) return send(res, 404, { error: "campaign not found" }, origin);
        const all = await listCampaigns();
        const item = all.find((x) => x.id === c.id);
        return send(res, 200, { campaign: item }, origin);
      }
      if (req.method === "POST" && url.pathname === "/api/metadata") {
        const body = await readBody(req);
        const c = await findCampaign(String(body.sale ?? ""));
        if (!c) return send(res, 404, { error: "sale not found on this factory" }, origin);
        const record = buildSignedMetadata({
          sale: c.sale,
          creator: body.creator,
          body,
          onchainCreator: c.creator,
          signature: body.signature,
        });
        store.setMetadata(c.sale, record);
        return send(res, 200, { ok: true }, origin);
      }
      if (req.method === "GET" && /^\/api\/launch\/\d+$/.test(url.pathname)) {
        const id = Number(url.pathname.split("/").pop());
        const rec = store.getLaunch(`campaign:${id}`);
        return send(res, 200, { state: rec?.state ?? LAUNCH_STATES.NEW, steps: rec?.steps ?? null, txHash: rec?.txHash ?? null }, origin);
      }
      if (req.method === "POST" && url.pathname === "/api/launch-tx") {
        // Creator reports the hash of the launch transaction they signed in their own wallet.
        const body = await readBody(req);
        const c = await findCampaign(String(body.sale ?? ""));
        if (!c) return send(res, 404, { error: "sale not found" }, origin);
        if (!/^0x[0-9a-fA-F]{64}$/.test(String(body.txHash ?? ""))) return send(res, 400, { error: "txHash must be 32-byte hex" }, origin);
        const msg = launchTxMessage(c.sale, body.txHash, c.creator);
        if (verifyMessage(msg, body.signature).toLowerCase() !== c.creator.toLowerCase()) {
          return send(res, 403, { error: "signature does not match the creator" }, origin);
        }
        const key = `campaign:${c.id}`;
        const rec = store.getLaunch(key);
        if (!rec || (rec.state !== LAUNCH_STATES.PREPARED && rec.state !== LAUNCH_STATES.TX_SEEN)) {
          return send(res, 409, { error: "launch is not awaiting a creator transaction" }, origin);
        }
        store.setLaunch(key, { ...rec, state: LAUNCH_STATES.TX_SEEN, txHash: body.txHash.toLowerCase() });
        return send(res, 200, { ok: true, state: LAUNCH_STATES.TX_SEEN }, origin);
      }
      return send(res, 404, { error: "not found" }, origin);
    } catch (err) {
      if (err instanceof MetadataError) return send(res, 400, { error: err.message }, origin);
      const status = err.status ?? 500;
      log(`request ${req.method} ${url.pathname} failed: ${err.message}`);
      return send(res, status, { error: status === 500 ? "internal error" : err.message }, origin);
    }
  });
}
