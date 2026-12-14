// Read-only chain access through the public RPC, plus ABIs. Writes go through the user's wallet only.
import { CONFIG } from "./config.js";

export const ABI = {
  factory: [
    "function campaignCount() view returns (uint256)",
    "function getCampaign(uint256 id) view returns (tuple(address sale, address distribution, address creator, uint8 platform, uint64 createdAt, uint64 deadline, uint256 targetWei, uint256 totalSupply, uint256 publicTokens))",
    "function usdCentsToWei(uint256 cents) view returns (uint256)",
    "function createCampaign(tuple(uint256 targetUsdCents, uint256 totalSupply, uint16 publicBps, uint64 duration, uint8 platform) p) returns (uint256 id, address sale, address distribution)",
    "event CampaignCreated(uint256 indexed id, address indexed creator, address sale, address distribution, uint8 platform, uint256 targetWei, uint64 deadline, uint256 totalSupply, uint256 publicTokens)",
  ],
  sale: [
    "function status() view returns (uint8)",
    "function raised() view returns (uint256)",
    "function targetWei() view returns (uint256)",
    "function targetUsdCents() view returns (uint256)",
    "function deadline() view returns (uint64)",
    "function walletCapWei() view returns (uint256)",
    "function contributorCount() view returns (uint256)",
    "function creator() view returns (address)",
    "function contributed(address) view returns (uint256)",
    "function refunded(address) view returns (bool)",
    "function maxContributionFor(address) view returns (uint256)",
    "function succeededAt() view returns (uint64)",
    "function proceedsWithdrawn() view returns (bool)",
    "function publicTokens() view returns (uint256)",
    "function totalSupply() view returns (uint256)",
    "function launchGrace() view returns (uint64)",
    "function contribute() payable",
    "function refund()",
    "function withdrawProceeds()",
    "event Contributed(address indexed contributor, uint256 accepted, uint256 excessReturned, uint256 totalRaised)",
    "event Refunded(address indexed contributor, uint256 amount)",
  ],
  dist: [
    "function launched() view returns (bool)",
    "function token() view returns (address)",
    "function allocationOf(address) view returns (uint256)",
    "function claimed(address) view returns (uint256)",
    "function claim()",
  ],
};

export const STATUS = ["Active", "Succeeded", "Failed"];
export const PLATFORM = ["O1", "Feel"];

let readProvider = null;
export function reader() {
  if (!readProvider) readProvider = new ethers.JsonRpcProvider(CONFIG.rpcUrl, CONFIG.chainId, { staticNetwork: true });
  return readProvider;
}

export function explorerAddress(addr) {
  return `${CONFIG.explorer}/address/${addr}`;
}
export function explorerTx(hash) {
  return `${CONFIG.explorer}/tx/${hash}`;
}

export function fmtEth(wei, digits = 4) {
  const n = Number(ethers.formatEther(wei));
  return `${n.toLocaleString(undefined, { maximumFractionDigits: digits })} ETH`;
}

export function fmtTokens(raw, decimals = 18) {
  return Number(ethers.formatUnits(raw, decimals)).toLocaleString(undefined, { maximumFractionDigits: 2 });
}

export function timeLeft(deadlineSec) {
  const s = deadlineSec - Math.floor(Date.now() / 1000);
  if (s <= 0) return "Ended";
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return h > 0 ? `${h}h ${m}m left` : `${m}m left`;
}
