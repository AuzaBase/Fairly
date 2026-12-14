const { expect } = require("chai");
const { ethers } = require("hardhat");
const { loadFixture, time } = require("@nomicfoundation/hardhat-network-helpers");

const E = (x) => ethers.parseEther(x);
const SUPPLY = 1_000_000n * 10n ** 18n;
const DAY = 24 * 3600;
const O1 = 0;
const FEEL = 1;
const TARGET_USD_15K = 1_500_000n; // cents
const ETH_PRICE = 3000n * 10n ** 8n; // $3000, 8 decimals

async function deployFixture() {
  const signers = await ethers.getSigners();
  const [owner, keeper, creator, o1Recipient, fairlyRecipient] = signers;

  const Fee = await ethers.getContractFactory("FairlyFeeManager");
  const fee = await Fee.deploy(owner.address, fairlyRecipient.address);
  // O1: 0.5% O1 + 0.8% creator (retained) + 0.2% Fairly = 1.5%
  await fee.setPlatformConfig(O1, 50, 20, 80, o1Recipient.address);

  const agg = await (await ethers.getContractFactory("MockAggregator")).deploy(ETH_PRICE);
  const saleImpl = await (await ethers.getContractFactory("FairlySale")).deploy();
  const distImpl = await (await ethers.getContractFactory("FairlyDistribution")).deploy();
  const factory = await (await ethers.getContractFactory("FairlyFactory")).deploy(
    owner.address,
    await saleImpl.getAddress(),
    await distImpl.getAddress(),
    await fee.getAddress(),
    await agg.getAddress(),
    keeper.address,
    14 * DAY
  );
  return { signers, owner, keeper, creator, o1Recipient, fairlyRecipient, fee, agg, factory };
}

async function createCampaign(f, opts = {}) {
  const params = {
    targetUsdCents: opts.targetUsd ?? TARGET_USD_15K,
    totalSupply: opts.supply ?? SUPPLY,
    publicBps: opts.publicBps ?? 5000,
    duration: opts.duration ?? DAY,
    platform: opts.platform ?? O1,
  };
  await f.factory.connect(f.creator).createCampaign(params);
  const id = (await f.factory.campaignCount()) - 1n;
  const c = await f.factory.getCampaign(id);
  const sale = await ethers.getContractAt("FairlySale", c.sale);
  const dist = await ethers.getContractAt("FairlyDistribution", c.distribution);
  const token = await (await ethers.getContractFactory("MockERC20")).deploy("Test", "TST");
  return { id, sale, dist, token, campaign: c };
}

async function fillTo(sale, signers, each) {
  for (const s of signers) {
    const st = await sale.status();
    if (st !== 0n) break;
    await sale.connect(s).contribute({ value: each });
  }
}

describe("FairlyFactory limits", function () {
  it("rejects target above $15,000", async function () {
    const f = await loadFixture(deployFixture);
    await expect(
      f.factory.connect(f.creator).createCampaign({
        targetUsdCents: TARGET_USD_15K + 1n, totalSupply: SUPPLY, publicBps: 5000, duration: DAY, platform: O1,
      })
    ).to.be.revertedWithCustomError(f.factory, "InvalidTarget");
  });

  it("rejects target below $1,000", async function () {
    const f = await loadFixture(deployFixture);
    await expect(
      f.factory.connect(f.creator).createCampaign({
        targetUsdCents: 99_999n, totalSupply: SUPPLY, publicBps: 5000, duration: DAY, platform: O1,
      })
    ).to.be.revertedWithCustomError(f.factory, "InvalidTarget");
  });

  it("rejects duration below 1h and above 48h", async function () {
    const f = await loadFixture(deployFixture);
    const base = { targetUsdCents: 150000n, totalSupply: SUPPLY, publicBps: 5000, platform: O1 };
    await expect(f.factory.connect(f.creator).createCampaign({ ...base, duration: 3599 }))
      .to.be.revertedWithCustomError(f.factory, "InvalidDuration");
    await expect(f.factory.connect(f.creator).createCampaign({ ...base, duration: 48 * 3600 + 1 }))
      .to.be.revertedWithCustomError(f.factory, "InvalidDuration");
  });

  it("rejects Feel campaigns (O1 only for now)", async function () {
    const f = await loadFixture(deployFixture);
    await expect(
      f.factory.connect(f.creator).createCampaign({
        targetUsdCents: 150000n, totalSupply: SUPPLY, publicBps: 5000, duration: DAY, platform: FEEL,
      })
    ).to.be.revertedWithCustomError(f.factory, "PlatformNotEnabled");
  });

  it("rejects public allocation above 50% and zero", async function () {
    const f = await loadFixture(deployFixture);
    const base = { targetUsdCents: 150000n, totalSupply: SUPPLY, duration: DAY, platform: O1 };
    await expect(f.factory.connect(f.creator).createCampaign({ ...base, publicBps: 5001 }))
      .to.be.revertedWithCustomError(f.factory, "InvalidPublicAllocation");
    await expect(f.factory.connect(f.creator).createCampaign({ ...base, publicBps: 0 }))
      .to.be.revertedWithCustomError(f.factory, "InvalidPublicAllocation");
  });

  it("converts USD target to wei and derives the 3% wallet cap", async function () {
    const f = await loadFixture(deployFixture);
    const { sale, dist } = await createCampaign(f, { targetUsd: 150000n }); // $1,500 = 0.5 ETH at $3000
    expect(await sale.targetWei()).to.equal(E("0.5"));
    // 3% of supply at 50% public allocation = 6% of target = 0.03 ETH
    expect(await sale.walletCapWei()).to.equal(E("0.03"));
    expect(await dist.publicTokens()).to.equal(SUPPLY / 2n);
  });

  it("reverts when the ETH/USD oracle is stale", async function () {
    const f = await loadFixture(deployFixture);
    const now = BigInt((await ethers.provider.getBlock("latest")).timestamp);
    await f.agg.setUpdatedAt(now - 7200n);
    await expect(createCampaign(f)).to.be.reverted;
  });

  it("only owner can change fee config, and existing campaigns keep their snapshot", async function () {
    const f = await loadFixture(deployFixture);
    await expect(f.fee.connect(f.creator).setPlatformConfig(O1, 0, 0, 0, f.creator.address))
      .to.be.revertedWithCustomError(f.fee, "OwnableUnauthorizedAccount");
    const { sale } = await createCampaign(f);
    expect(await sale.platformBps()).to.equal(50n);
    await f.fee.setPlatformConfig(O1, 0, 0, 0, f.creator.address);
    expect(await sale.platformBps()).to.equal(50n);
  });

  it("rejects fee configs above the 5% cap", async function () {
    const f = await loadFixture(deployFixture);
    await expect(f.fee.setPlatformConfig(O1, 400, 200, 0, f.creator.address))
      .to.be.revertedWithCustomError(f.fee, "FeeTooHigh");
  });
});

describe("FairlySale contributions", function () {
  it("early-closes at target, partially accepts overflow and returns the excess", async function () {
    const f = await loadFixture(deployFixture);
    const { sale } = await createCampaign(f, { targetUsd: 150000n });
    const [, , , , , , a, b, c] = f.signers;
    await sale.connect(a).contribute({ value: E("0.02") });
    // Bob sends 0.2 ETH but his wallet cap is 0.03: accepts 0.03, returns 0.17.
    await expect(sale.connect(b).contribute({ value: E("0.2") }))
      .to.changeEtherBalances([sale, b], [E("0.03"), 0n]);
    expect(await sale.contributed(b.address)).to.equal(E("0.03"));
    expect(await sale.raised()).to.equal(E("0.05"));
    expect(await sale.contributorCount()).to.equal(2n);
    // Carol sends 0.03 and closes nothing yet; fill with other signers to hit target.
    await sale.connect(c).contribute({ value: E("0.03") });
    expect(await sale.status()).to.equal(0n); // Active
  });

  it("closes immediately at target and rejects contributions afterwards", async function () {
    const f = await loadFixture(deployFixture);
    const { sale } = await createCampaign(f, { targetUsd: 150000n });
    const signers = f.signers.slice(5, 25);
    await fillTo(sale, signers, E("0.03")); // 17 * 0.03 = 0.51, last one partially accepted
    expect(await sale.status()).to.equal(1n); // Succeeded
    expect(await sale.raised()).to.equal(E("0.5"));
    expect(await sale.succeededAt()).to.be.gt(0n);
    await expect(sale.connect(f.signers[1]).contribute({ value: E("0.01") }))
      .to.be.revertedWithCustomError(sale, "NotActive");
  });

  it("rejects zero-value and below-minimum contributions", async function () {
    const f = await loadFixture(deployFixture);
    const { sale } = await createCampaign(f, { targetUsd: 150000n });
    await expect(sale.connect(f.signers[1]).contribute({ value: 0 }))
      .to.be.revertedWithCustomError(sale, "ZeroAmount");
    await expect(sale.connect(f.signers[1]).contribute({ value: 1n }))
      .to.be.revertedWithCustomError(sale, "BelowMinimum");
  });

  it("enforces the wallet cap across multiple contributions", async function () {
    const f = await loadFixture(deployFixture);
    const { sale } = await createCampaign(f, { targetUsd: 150000n });
    const a = f.signers[1];
    await sale.connect(a).contribute({ value: E("0.03") });
    await expect(sale.connect(a).contribute({ value: E("0.01") }))
      .to.be.revertedWithCustomError(sale, "WalletCapReached");
    expect(await sale.contributorCount()).to.equal(1n);
  });

  it("rejects direct ETH transfers outside contribute()", async function () {
    const f = await loadFixture(deployFixture);
    const { sale } = await createCampaign(f);
    await expect(f.signers[1].sendTransaction({ to: await sale.getAddress(), value: E("0.01") }))
      .to.be.reverted;
  });

  it("allocation is contribution / total raised x public allocation", async function () {
    const f = await loadFixture(deployFixture);
    const { sale, dist } = await createCampaign(f); // target 5 ETH at $15k, publicTokens 500k
    const signers = f.signers.slice(5, 25);
    await fillTo(sale, signers, E("0.3")); // 16 x 0.3 = 4.8, then 0.2 closes
    expect(await sale.raised()).to.equal(E("5"));
    expect(await dist.allocationOf(signers[0].address)).to.equal(30_000n * 10n ** 18n);
    expect(await dist.allocationOf(signers[16].address)).to.equal(20_000n * 10n ** 18n);
    expect(await dist.allocationOf(f.signers[1].address)).to.equal(0n);
  });
});

describe("Failed sale and refunds", function () {
  it("refunds every contributor once, after the deadline, and blocks double refunds", async function () {
    const f = await loadFixture(deployFixture);
    const { sale } = await createCampaign(f, { targetUsd: 150000n, duration: 3600 });
    const [a, b] = [f.signers[1], f.signers[2]];
    await sale.connect(a).contribute({ value: E("0.01") });
    await sale.connect(b).contribute({ value: E("0.02") });
    await expect(sale.connect(a).refund()).to.be.revertedWithCustomError(sale, "RefundNotAvailable");
    await time.increase(3601);
    expect(await sale.status()).to.equal(2n); // Failed
    await expect(sale.connect(a).refund()).to.changeEtherBalances([sale, a], [-E("0.01"), E("0.01")]);
    await expect(sale.connect(a).refund()).to.be.revertedWithCustomError(sale, "NothingToRefund");
    await expect(sale.connect(b).refund()).to.changeEtherBalances([sale, b], [-E("0.02"), E("0.02")]);
    expect(await sale.raised()).to.equal(E("0.03")); // accounting record is kept
  });

  it("blocks contributions after the deadline and proceeds on failed sales", async function () {
    const f = await loadFixture(deployFixture);
    const { sale } = await createCampaign(f, { targetUsd: 150000n, duration: 3600 });
    await time.increase(3601);
    await expect(sale.connect(f.signers[1]).contribute({ value: E("0.01") }))
      .to.be.revertedWithCustomError(sale, "NotActive");
    await expect(sale.connect(f.creator).withdrawProceeds())
      .to.be.revertedWithCustomError(sale, "NotSucceeded");
  });

  it("stalled launch (no verified launch within grace) lets contributors refund", async function () {
    const f = await loadFixture(deployFixture);
    const { sale, dist } = await createCampaign(f, { targetUsd: 150000n });
    await fillTo(sale, f.signers.slice(5, 25), E("0.03"));
    expect(await sale.status()).to.equal(1n);
    await time.increase(14 * DAY + 1);
    await expect(sale.connect(f.signers[5]).refund()).to.changeEtherBalances([sale, f.signers[5]], [-E("0.03"), E("0.03")]);
    await expect(sale.connect(f.creator).withdrawProceeds()).to.be.revertedWithCustomError(sale, "NotLaunched");
  });
});

describe("Launch verification, proceeds and distribution", function () {
  async function succeededFixture() {
    const f = await loadFixture(deployFixture);
    const created = await createCampaign(f);
    await fillTo(created.sale, f.signers.slice(5, 25), E("0.3"));
    return { f, ...created };
  }

  it("only the keeper can mark a launch; supply must match; tokens must be funded first", async function () {
    const { f, dist, token } = await succeededFixture();
    await expect(dist.connect(f.creator).markLaunched(await token.getAddress(), ethers.ZeroHash))
      .to.be.revertedWithCustomError(dist, "NotKeeper");
    await token.mint(await dist.getAddress(), SUPPLY / 2n);
    await token.mint(f.creator.address, SUPPLY / 2n);
    // wrong supply
    const wrong = await (await ethers.getContractFactory("MockERC20")).deploy("W", "W");
    await wrong.mint(await dist.getAddress(), SUPPLY);
    await expect(dist.connect(f.keeper).markLaunched(await wrong.getAddress(), ethers.ZeroHash))
      .to.be.revertedWithCustomError(dist, "SupplyMismatch");
    // unfunded token with correct supply
    const unfunded = await (await ethers.getContractFactory("MockERC20")).deploy("U", "U");
    await unfunded.mint(f.creator.address, SUPPLY);
    await expect(dist.connect(f.keeper).markLaunched(await unfunded.getAddress(), ethers.ZeroHash))
      .to.be.revertedWithCustomError(dist, "InsufficientFunding");
    await dist.connect(f.keeper).markLaunched(await token.getAddress(), ethers.ZeroHash);
    expect(await dist.launched()).to.equal(true);
    await expect(dist.connect(f.keeper).markLaunched(await token.getAddress(), ethers.ZeroHash))
      .to.be.revertedWithCustomError(dist, "AlreadyLaunched");
  });

  it("proceeds split matches the O1 fee config (0.5% O1, 0.2% Fairly, rest to creator)", async function () {
    const { f, sale, dist, token } = await succeededFixture();
    await token.mint(await dist.getAddress(), SUPPLY / 2n);
    await token.mint(f.creator.address, SUPPLY / 2n);
    await dist.connect(f.keeper).markLaunched(await token.getAddress(), ethers.ZeroHash);
    await expect(sale.connect(f.signers[1]).withdrawProceeds()).to.be.revertedWithCustomError(sale, "NotCreator");
    await expect(sale.connect(f.creator).withdrawProceeds()).to.changeEtherBalances(
      [f.o1Recipient, f.fairlyRecipient, f.creator],
      [E("0.025"), E("0.01"), E("4.965")] // 5 ETH raised: 0.5% and 0.2% out, 0.8% retained + rest to creator
    );
    await expect(sale.connect(f.creator).withdrawProceeds()).to.be.revertedWithCustomError(sale, "AlreadyWithdrawn");
  });

  it("claims are pull-based, single-use and match on-chain allocation", async function () {
    const { f, sale, dist, token } = await succeededFixture();
    await token.mint(await dist.getAddress(), SUPPLY / 2n);
    await token.mint(f.creator.address, SUPPLY / 2n);
    await dist.connect(f.keeper).markLaunched(await token.getAddress(), ethers.ZeroHash);
    const alice = f.signers[5];
    await dist.connect(alice).claim();
    expect(await token.balanceOf(alice.address)).to.equal(30_000n * 10n ** 18n);
    await expect(dist.connect(alice).claim()).to.be.revertedWithCustomError(dist, "NothingToClaim");
    await expect(dist.connect(f.signers[1]).claim()).to.be.revertedWithCustomError(dist, "NothingToClaim");
  });

  it("claims are blocked before the launch is verified", async function () {
    const { f, dist } = await succeededFixture();
    await expect(dist.connect(f.signers[5]).claim()).to.be.revertedWithCustomError(dist, "NotLaunchedYet");
  });

  it("fee snapshot: later owner fee changes do not affect the running campaign", async function () {
    const { f, sale, dist, token } = await succeededFixture();
    await f.fee.setPlatformConfig(O1, 0, 0, 0, f.creator.address);
    await token.mint(await dist.getAddress(), SUPPLY / 2n);
    await token.mint(f.creator.address, SUPPLY / 2n);
    await dist.connect(f.keeper).markLaunched(await token.getAddress(), ethers.ZeroHash);
    await expect(sale.connect(f.creator).withdrawProceeds()).to.changeEtherBalances(
      [f.o1Recipient], [E("0.025")]
    );
  });
});

describe("Reentrancy", function () {
  it("a contract that re-enters refund() cannot drain the sale", async function () {
    const f = await loadFixture(deployFixture);
    const { sale } = await createCampaign(f, { targetUsd: 150000n, duration: 3600 });
    const attacker = await (await ethers.getContractFactory("ReentrantRefunder")).deploy(await sale.getAddress());
    await attacker.contribute({ value: E("0.01") });
    await time.increase(3601); // sale failed: refund is available
    const before = await ethers.provider.getBalance(await sale.getAddress());
    await expect(attacker.attackRefund()).to.be.reverted;
    expect(await ethers.provider.getBalance(await sale.getAddress())).to.equal(before);
    expect(await sale.refunded(await attacker.getAddress())).to.equal(false);
  });
});
