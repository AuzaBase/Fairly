// Verifies every contract in deployments/<network>.json on BaseScan through hardhat-verify.
// Needs BASESCAN_API_KEY in the environment. Usage: npx hardhat run scripts/verify-deployment.js --network baseSepolia
const fs = require("node:fs");
const path = require("node:path");
const hre = require("hardhat");

async function main() {
  const file = path.join(__dirname, "..", "deployments", `${hre.network.name}.json`);
  const dep = JSON.parse(fs.readFileSync(file, "utf8"));
  for (const [name, c] of Object.entries(dep.contracts)) {
    console.log(`verifying ${name} at ${c.address}`);
    try {
      await hre.run("verify:verify", { address: c.address, constructorArguments: c.constructorArgs });
    } catch (e) {
      // "Already Verified" is success for our purposes
      if (String(e.message).includes("Already Verified")) console.log("  already verified");
      else console.error(`  failed: ${e.message}`);
    }
  }
}

main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
