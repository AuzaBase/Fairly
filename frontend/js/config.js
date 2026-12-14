// Public, non-secret frontend configuration. Never put API keys or private keys here.
export const CONFIG = {
  // Backend API base (read-only data + creator-signed metadata). Keep in sync with backend CORS_ORIGIN.
  apiBase: "http://localhost:8787",
  // Testnet by default. Mainnet (8453) is intentionally not enabled in this build.
  chainId: 8453,
  chainHex: "0x2105",
  chainName: "Base",
  rpcUrl: "https://mainnet.base.org",
  explorer: "https://basescan.org",
  // Filled at runtime from GET /api/config. Empty means "not deployed yet".
  factoryAddress: "",
  // Chain-side constants mirrored from FairlySale / FairlyFactory (verify against the deployed bytecode before mainnet).
  minTargetUsd: 1000,
  maxTargetUsd: 15000,
  maxPublicBps: 5000,
  walletCapBps: 300,
  minDurationSec: 3600,
  maxDurationSec: 48 * 3600,
};
