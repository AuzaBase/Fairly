// Chain access for the keeper and API. Reads work without a key. Writes need KEEPER_PRIVATE_KEY,
// which must be a dedicated testnet key that holds no meaningful funds. Refuses chain 8453 in this build.
import { JsonRpcProvider, Contract, Wallet } from "ethers";

export const FACTORY_ABI = [
  "function campaignCount() view returns (uint256)",
  "function getCampaign(uint256 id) view returns (tuple(address sale, address distribution, address creator, uint8 platform, uint64 createdAt, uint64 deadline, uint256 targetWei, uint256 totalSupply, uint256 publicTokens))",
];
export const SALE_ABI = [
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
  "function succeededAt() view returns (uint64)",
  "function proceedsWithdrawn() view returns (bool)",
  "function platformBps() view returns (uint16)",
  "function fairlyBps() view returns (uint16)",
  "function publicTokens() view returns (uint256)",
  "function totalSupply() view returns (uint256)",
  "function launchGrace() view returns (uint64)",
  "event Contributed(address indexed contributor, uint256 accepted, uint256 excessReturned, uint256 totalRaised)",
  "event Refunded(address indexed contributor, uint256 amount)",
  "event ProceedsWithdrawn(uint256 toCreator, uint256 toPlatform, uint256 toFairly)",
];
export const DIST_ABI = [
  "function launched() view returns (bool)",
  "function token() view returns (address)",
  "function launchRef() view returns (bytes32)",
  "function allocationOf(address) view returns (uint256)",
  "function markLaunched(address token, bytes32 launchRef)",
  "event LaunchVerified(address indexed token, bytes32 launchRef, uint256 fundedAmount)",
  "event Claimed(address indexed user, uint256 amount)",
];
export const ERC20_ABI = [
  "function totalSupply() view returns (uint256)",
  "function balanceOf(address) view returns (uint256)",
  "function symbol() view returns (string)",
  "function decimals() view returns (uint8)",
];

export const SALE_STATUS_NAMES = ["Active", "Succeeded", "Failed"];
export const PLATFORM_NAMES = ["O1", "Feel"];

export function createChain({ rpcUrl, chainId, factoryAddress, keeperPrivateKey = "" }) {
  if (Number(chainId) === 8453) throw new Error("Chain 8453 is disabled in this build (testnet only).");
  const provider = new JsonRpcProvider(rpcUrl, Number(chainId), { staticNetwork: true });
  const factory = new Contract(factoryAddress, FACTORY_ABI, provider);
  const wallet = keeperPrivateKey ? new Wallet(keeperPrivateKey, provider) : null;

  return {
    provider,
    wallet,
    factoryAddress,

    async listCampaigns() {
      const n = Number(await factory.campaignCount());
      const out = [];
      for (let id = 0; id < n; id++) {
        const c = await factory.getCampaign(id);
        out.push({
          id,
          sale: c.sale,
          distribution: c.distribution,
          creator: c.creator,
          platform: Number(c.platform),
          createdAt: Number(c.createdAt),
          deadline: Number(c.deadline),
          targetWei: c.targetWei,
          totalSupply: c.totalSupply,
          publicTokens: c.publicTokens,
        });
      }
      return out;
    },

    async snapshot(campaign) {
      const sale = new Contract(campaign.sale, SALE_ABI, provider);
      const dist = new Contract(campaign.distribution, DIST_ABI, provider);
      const [saleStatus, raised, launched, contributorCount, targetUsdCents, walletCapWei] = await Promise.all([
        sale.status(),
        sale.raised(),
        dist.launched(),
        sale.contributorCount(),
        sale.targetUsdCents(),
        sale.walletCapWei(),
      ]);
      return {
        saleStatus: Number(saleStatus),
        raised,
        launched,
        contributorCount: Number(contributorCount),
        targetUsdCents,
        walletCapWei,
      };
    },

    /** Checks a candidate token on-chain: supply matches the campaign and publicTokens are already held by the distribution. */
    async verifyToken({ token, campaign }) {
      const erc = new Contract(token, ERC20_ABI, provider);
      const [supply, held] = await Promise.all([erc.totalSupply(), erc.balanceOf(campaign.distribution)]);
      return { supplyMatches: supply === campaign.totalSupply, funded: held >= campaign.publicTokens, held };
    },

    async txSucceeded(hash) {
      const r = await provider.getTransactionReceipt(hash);
      return Boolean(r && r.status === 1);
    },

    async markLaunched({ campaign, token, launchRef }) {
      if (!wallet) throw new Error("KEEPER_PRIVATE_KEY is not configured");
      const dist = new Contract(campaign.distribution, DIST_ABI, wallet);
      const tx = await dist.markLaunched(token, launchRef);
      const receipt = await tx.wait();
      return { hash: tx.hash, ok: receipt.status === 1 };
    },
  };
}
