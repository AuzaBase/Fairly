// Entry point: API server plus keeper loop. Configuration comes from env (see backend/.env.example).
import { createChain } from "./chain.js";
import { O1Adapter } from "./adapters/o1.js";
import { JsonStore } from "./store.js";
import { createServer } from "./server.js";
import { tick } from "./runner.js";

function env(name, fallback = "") {
  return process.env[name] ?? fallback;
}

const config = {
  chainId: Number(env("CHAIN_ID", "8453")),
  chainName: env("CHAIN_NAME", "Base"),
  explorer: env("EXPLORER_URL", "https://basescan.org"),
  factoryAddress: env("FACTORY_ADDRESS"),
  rpcUrl: env("RPC_URL", "https://mainnet.base.org"),
  port: Number(env("PORT", "8787")),
  corsOrigin: env("CORS_ORIGIN", "http://localhost:5173"),
  keeperIntervalMs: Number(env("KEEPER_INTERVAL_MS", "60000")),
  keeperEnabled: env("KEEPER_ENABLED", "false") === "true",
  dataFile: env("DATA_FILE", "./data/store.json"),
  o1BaseUrl: env("O1_BASE_URL", "https://api.launch.o1.exchange/v1"),
  o1ApiKey: env("O1_API_KEY"), // server-side only
  quoteAddress: env("O1_QUOTE_ADDRESS"),
};

if (!config.factoryAddress) console.warn("FACTORY_ADDRESS is not set: the API will fail until a testnet deployment exists.");
// Mainnet (8453) is allowed only when the owner sets ALLOW_MAINNET=true in the environment.
if (config.chainId === 8453 && env("ALLOW_MAINNET") !== "true") {
  throw new Error("Chain 8453 requires ALLOW_MAINNET=true. Set it only after owner approval.");
}

// Without a factory address (no deployment yet) the API still starts and reports zero campaigns.
const emptyChain = {
  factoryAddress: "",
  async listCampaigns() {
    return [];
  },
  async snapshot() {
    throw new Error("no factory configured");
  },
};
const chain = config.factoryAddress
  ? createChain({
      rpcUrl: config.rpcUrl,
      chainId: config.chainId,
      factoryAddress: config.factoryAddress,
      keeperPrivateKey: env("KEEPER_PRIVATE_KEY"),
    })
  : emptyChain;
const store = new JsonStore(config.dataFile);
const o1 = new O1Adapter({ baseUrl: config.o1BaseUrl, apiKey: config.o1ApiKey });
const log = (m) => console.log(`[${new Date().toISOString()}] ${m}`);

const server = createServer({ chain, store, config, o1, log });
server.listen(config.port, () => log(`API listening on :${config.port} (chain ${config.chainId})`));

if (config.keeperEnabled) {
  const run = async () => {
    try {
      const summary = await tick({
        chain,
        o1,
        store,
        metadataFor: (sale) => store.getMetadata(sale),
        launchConfig: { chainId: config.chainId, quoteAddress: config.quoteAddress },
        log,
      });
      for (const s of summary) if (s.action !== "none") log(`keeper campaign ${s.id}: ${s.action} - ${s.reason}`);
    } catch (err) {
      log(`keeper tick failed: ${err.message}`);
    }
  };
  setInterval(run, config.keeperIntervalMs);
  run();
  log("keeper loop started");
} else {
  log("keeper disabled (KEEPER_ENABLED != true)");
}
