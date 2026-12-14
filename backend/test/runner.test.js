import { test } from "node:test";
import assert from "node:assert/strict";
import { tick } from "../src/runner.js";
import { LAUNCH_STATES } from "../src/keeper.js";
import { AdapterError } from "../src/adapters/o1.js";

const SALE = "0x1111111111111111111111111111111111111111";
const DIST = "0x2222222222222222222222222222222222222222";
const CREATOR = "0x3333333333333333333333333333333333333333";
const TOKEN = "0x4444444444444444444444444444444444444444";
const TX = "0x" + "ab".repeat(32);

function memStore() {
  const m = new Map();
  return {
    getLaunch: (k) => m.get(k) ?? null,
    setLaunch: (k, r) => m.set(k, { ...r }),
    raw: m,
  };
}

function fakeChain({ saleStatus = 1, launched = false, platform = 0, verify = { supplyMatches: true, funded: true }, txOk = true, mark = { hash: "0xmark", ok: true } } = {}) {
  const calls = { mark: 0 };
  return {
    calls,
    factoryAddress: "0xfactory",
    async listCampaigns() {
      return [{ id: 0, sale: SALE, distribution: DIST, creator: CREATOR, platform, totalSupply: 100n, publicTokens: 50n }];
    },
    async snapshot() {
      return { saleStatus, launched, raised: 5n, contributorCount: 2 };
    },
    async verifyToken() {
      return verify;
    },
    async txSucceeded() {
      return txOk;
    },
    async markLaunched() {
      calls.mark++;
      return mark;
    },
  };
}

function fakeO1({ prepare, status } = {}) {
  const calls = { prepare: 0, status: 0 };
  return {
    calls,
    async prepareLaunch(input) {
      calls.prepare++;
      if (prepare instanceof Error) throw prepare;
      return { steps: [{ to: "0xc0ffee", data: "0x" }], input };
    },
    async getTransactionStatus() {
      calls.status++;
      return status ?? { status: "pending", tokenAddress: null };
    },
  };
}

const META = { name: "Test Coin", symbol: "TST", description: "d", logoDataUrl: "data:image/png;base64,AAAA" };
const LAUNCH_CFG = { chainId: 84532, quoteAddress: "0x5555555555555555555555555555555555555555" };

test("no metadata means no prepare call", async () => {
  const store = memStore();
  const o1 = fakeO1();
  const out = await tick({ chain: fakeChain(), o1, store, metadataFor: () => null, launchConfig: LAUNCH_CFG });
  assert.equal(o1.calls.prepare, 0);
  assert.equal(out[0].action, "none");
});

test("succeeded campaign with metadata prepares once; second tick does not re-prepare", async () => {
  const store = memStore();
  const o1 = fakeO1();
  const chain = fakeChain();
  await tick({ chain, o1, store, metadataFor: () => META, launchConfig: LAUNCH_CFG });
  await tick({ chain, o1, store, metadataFor: () => META, launchConfig: LAUNCH_CFG });
  assert.equal(o1.calls.prepare, 1);
  assert.equal(store.getLaunch("campaign:0").state, LAUNCH_STATES.PREPARED);
});

test("non-O1 campaigns are ignored and never prepared", async () => {
  const store = memStore();
  const o1 = fakeO1();
  const out = await tick({ chain: fakeChain({ platform: 1 }), o1, store, metadataFor: () => META, launchConfig: LAUNCH_CFG });
  assert.equal(o1.calls.prepare, 0);
  assert.equal(out[0].action, "none");
  assert.equal(store.getLaunch("campaign:0"), null);
});

test("O1 outage sets retryable failure with backoff and does not mark anything", async () => {
  const store = memStore();
  const err = new AdapterError("O1 returned HTTP 503", { platform: "O1", status: 503, retryable: true });
  const o1 = fakeO1({ prepare: err });
  const chain = fakeChain();
  let t = 1_000_000;
  await tick({ chain, o1, store, metadataFor: () => META, launchConfig: LAUNCH_CFG, now: () => t });
  const rec = store.getLaunch("campaign:0");
  assert.equal(rec.state, LAUNCH_STATES.FAILED_RETRYABLE);
  assert.ok(rec.nextRetryAt > t);
  assert.equal(chain.calls.mark, 0);
  // still inside backoff: no new prepare
  await tick({ chain, o1, store, metadataFor: () => META, launchConfig: LAUNCH_CFG, now: () => t });
  assert.equal(o1.calls.prepare, 1);
});

test("pending platform status never marks launched", async () => {
  const store = memStore();
  store.setLaunch("campaign:0", { state: LAUNCH_STATES.TX_SEEN, txHash: TX, attempts: 0 });
  const chain = fakeChain();
  const o1 = fakeO1({ status: { status: "pending", tokenAddress: null } });
  await tick({ chain, o1, store, metadataFor: () => META, launchConfig: LAUNCH_CFG });
  assert.equal(chain.calls.mark, 0);
  assert.equal(store.getLaunch("campaign:0").state, LAUNCH_STATES.TX_SEEN);
});

test("confirmed platform status but unfunded token keeps waiting (not final)", async () => {
  const store = memStore();
  store.setLaunch("campaign:0", { state: LAUNCH_STATES.TX_SEEN, txHash: TX, attempts: 0 });
  const chain = fakeChain({ verify: { supplyMatches: true, funded: false } });
  const o1 = fakeO1({ status: { status: "confirmed", tokenAddress: TOKEN } });
  await tick({ chain, o1, store, metadataFor: () => META, launchConfig: LAUNCH_CFG });
  assert.equal(chain.calls.mark, 0);
  assert.equal(store.getLaunch("campaign:0").state, LAUNCH_STATES.TX_SEEN);
});

test("failed on-chain receipt blocks verification", async () => {
  const store = memStore();
  store.setLaunch("campaign:0", { state: LAUNCH_STATES.TX_SEEN, txHash: TX, attempts: 0 });
  const chain = fakeChain({ txOk: false });
  const o1 = fakeO1({ status: { status: "confirmed", tokenAddress: TOKEN } });
  await tick({ chain, o1, store, metadataFor: () => META, launchConfig: LAUNCH_CFG });
  assert.equal(chain.calls.mark, 0);
});

test("verified token leads to exactly one markLaunched call", async () => {
  const store = memStore();
  store.setLaunch("campaign:0", { state: LAUNCH_STATES.TX_SEEN, txHash: TX, attempts: 0 });
  const chain = fakeChain();
  const o1 = fakeO1({ status: { status: "confirmed", tokenAddress: TOKEN } });
  await tick({ chain, o1, store, metadataFor: () => META, launchConfig: LAUNCH_CFG }); // -> VERIFIED_TOKEN
  await tick({ chain, o1, store, metadataFor: () => META, launchConfig: LAUNCH_CFG }); // -> MARKED
  await tick({ chain, o1, store, metadataFor: () => META, launchConfig: LAUNCH_CFG }); // no-op
  assert.equal(chain.calls.mark, 1);
  assert.equal(store.getLaunch("campaign:0").state, LAUNCH_STATES.MARKED);
});

test("failed markLaunched receipt is retried, not recorded as success", async () => {
  const store = memStore();
  store.setLaunch("campaign:0", { state: LAUNCH_STATES.VERIFIED_TOKEN, token: TOKEN, txHash: TX, attempts: 0 });
  const chain = fakeChain({ mark: { hash: "0xbad", ok: false } });
  await tick({ chain, o1: fakeO1(), store, metadataFor: () => META, launchConfig: LAUNCH_CFG, now: () => 0 });
  const rec = store.getLaunch("campaign:0");
  assert.equal(rec.state, LAUNCH_STATES.FAILED_RETRYABLE);
});

test("unsucceeded sales are never touched", async () => {
  const store = memStore();
  const o1 = fakeO1();
  await tick({ chain: fakeChain({ saleStatus: 0 }), o1, store, metadataFor: () => META, launchConfig: LAUNCH_CFG });
  assert.equal(o1.calls.prepare, 0);
});
