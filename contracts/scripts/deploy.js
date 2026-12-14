// Testnet deployment script. Refuses Base mainnet (8453) in this build.
// Usage (after reviewing DEPLOY.md):  npx hardhat run scripts/deploy.js --network baseSepolia
const fs = require("node:fs");
const path = require("node:path");
const { ethers, network } = require("hardhat");

const DEFAULT_FAIRLY_RECIPIENT = "0xE31FFA6802BFdf31cC93f49AE746eF42745C8E1A"; // from project owner brief
const TWO_WEEKS = 14 * 24 * 3600;

function required(name) {
  const v = process.env[name];
  if (!v) throw new Error(`Missing env var ${name}`);
  return v;
}

async function main() {
  const chainId = Number((await ethers.provider.getNetwork()).chainId);
  if (chainId === 8453) {
    // Mainnet deploys spend real ETH. Only the owner runs this, with their own key, after approval.
    if (process.env.ALLOW_MAINNET_DEPLOY !== "true") {
      throw new Error("Refusing Base mainnet (8453). Set ALLOW_MAINNET_DEPLOY=true only after owner approval.");
    }
  } else if (chainId !== 84532) {
    throw new Error(`Unexpected chain ${chainId}; expected Base 8453 or Base Sepolia 84532`);
  }

  const [deployer] = await ethers.getSigners();
  console.log("deployer", deployer.address, "network", network.name);

  const feedAddress = required("ETH_USD_FEED_ADDRESS");
  const keeper = required("KEEPER_ADDRESS");
  const o1Recipient = required("O1_PLATFORM_RECIPIENT");
  const fairlyRecipient = process.env.FAIRLY_FEE_RECIPIENT || DEFAULT_FAIRLY_RECIPIENT;
  const grace = Number(process.env.LAUNCH_GRACE_SECONDS || TWO_WEEKS);

  const fee = await (await ethers.getContractFactory("FairlyFeeManager")).deploy(deployer.address, fairlyRecipient);
  await fee.waitForDeployment();
  await (await fee.setPlatformConfig(0, 50, 20, 80, o1Recipient)).wait();

  const sale = await (await ethers.getContractFactory("FairlySale")).deploy();
  await sale.waitForDeployment();
  const dist = await (await ethers.getContractFactory("FairlyDistribution")).deploy();
  await dist.waitForDeployment();

  const factoryArgs = [deployer.address, await sale.getAddress(), await dist.getAddress(), await fee.getAddress(), feedAddress, keeper, grace];
  const factory = await (await ethers.getContractFactory("FairlyFactory")).deploy(...factoryArgs);
  await factory.waitForDeployment();

  const out = {
    network: network.name,
    chainId,
    deployedAt: new Date().toISOString(),
    deployer: deployer.address,
    contracts: {
      FairlyFeeManager: { address: await fee.getAddress(), constructorArgs: [deployer.address, fairlyRecipient] },
      FairlySale: { address: await sale.getAddress(), constructorArgs: [] },
      FairlyDistribution: { address: await dist.getAddress(), constructorArgs: [] },
      FairlyFactory: { address: await factory.getAddress(), constructorArgs: factoryArgs },
    },
  };
  const file = path.join(__dirname, "..", "deployments", `${network.name}.json`);
  fs.writeFileSync(file, JSON.stringify(out, null, 2));
  console.log("wrote", file);
  console.log("Next: npx hardhat run scripts/verify-deployment.js --network", network.name);
}

main().catch((e) => {
  console.error(e.message);
  process.exitCode = 1;
});
