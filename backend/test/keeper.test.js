import { test } from "node:test";
import assert from "node:assert/strict";
import { decideNextAction, backoffMs, LAUNCH_STATES, SALE_STATUS } from "../src/keeper.js";
import { O1Adapter, AdapterError } from "../src/adapters/o1.js";
import { FeelAdapter, FeelLaunchUnsupportedError } from "../src/adapters/feel.js";

const base = { saleStatus: SALE_STATUS.SUCCEEDED, launched: false, now: 1_000_000 };

test("active or failed sales never trigger launch work", () => {
  assert.equal(decideNextAction({ ...base, saleStatus: SALE_STATUS.ACTIVE }).action, "none");
  assert.equal(decideNextAction({ ...base, saleStatus: SALE_STATUS.FAILED }).action, "none");
});

test("succeeded and unlaunched sale starts a prepare step exactly from NEW", () => {
  assert.equal(decideNextAction({ ...base }).action, "prepare");
});

test("no second prepare while the creator has not signed yet (idempotency)", () => {
  assert.equal(decideNextAction({ ...base, record: { state: LAUNCH_STATES.PREPARED } }).action, "none");
});

test("verify only after a tx is seen; mark only after token verification", () => {
  assert.equal(decideNextAction({ ...base, record: { state: LAUNCH_STATES.TX_SEEN } }).action, "verify");
  assert.equal(decideNextAction({ ...base, record: { state: LAUNCH_STATES.VERIFIED_TOKEN } }).action, "mark");
});

test("retryable failure waits for backoff then retries", () => {
  const record = { state: LAUNCH_STATES.FAILED_RETRYABLE, nextRetryAt: 2_000_000 };
  assert.equal(decideNextAction({ ...base, now: 1_500_000, record }).action, "none");
  assert.equal(decideNextAction({ ...base, now: 2_000_001, record }).action, "prepare");
});

test("final failure and already-launched never act again", () => {
  assert.equal(decideNextAction({ ...base, record: { state: LAUNCH_STATES.FAILED_FINAL } }).action, "none");
  assert.equal(decideNextAction({ ...base, launched: true, record: { state: LAUNCH_STATES.VERIFIED_TOKEN } }).action, "none");
});

test("backoff grows and is capped at one hour", () => {
  assert.equal(backoffMs(1), 30_000);
  assert.equal(backoffMs(2), 60_000);
  assert.equal(backoffMs(20), 60 * 60 * 1000);
});

function fakeFetch(responses) {
  const calls = [];
  const fn = async (url, init) => {
    calls.push({ url, init });
    const r = responses.shift();
    if (r instanceof Error) throw r;
    return new Response(r.body === undefined ? "" : JSON.stringify(r.body), { status: r.status ?? 200 });
  };
  fn.calls = calls;
  return fn;
}

test("O1 prepare sends the API key header and returns unsigned steps", async () => {
  const f = fakeFetch([{ status: 200, body: { steps: [{ to: "0xabc", data: "0x" }] } }]);
  const o1 = new O1Adapter({ apiKey: "test-key", fetchImpl: f });
  const out = await o1.prepareLaunch({ creator: "0x1111111111111111111111111111111111111111", name: "A", symbol: "A", quoteAddress: "0x2222222222222222222222222222222222222222" });
  assert.equal(out.steps.length, 1);
  assert.equal(f.calls[0].url, "https://api.launch.o1.exchange/v1/launches/prepare");
  assert.equal(f.calls[0].init.headers["x-api-key"], "test-key");
});

test("O1 HTTP 500 and 429 are retryable; 400 is not", async () => {
  for (const [status, retryable] of [[500, true], [429, true], [400, false]]) {
    const o1 = new O1Adapter({ apiKey: "k", fetchImpl: fakeFetch([{ status, body: { error: "x" } }]) });
    await assert.rejects(
      o1.prepareLaunch({ creator: "0x1", name: "A", symbol: "A" }),
      (e) => e instanceof AdapterError && e.retryable === retryable && e.status === status
    );
  }
});

test("O1 network error is retryable and never reports success", async () => {
  const o1 = new O1Adapter({ apiKey: "k", fetchImpl: fakeFetch([new Error("ECONNRESET")]) });
  await assert.rejects(o1.getTransactionStatus(8453, "0xabc"), (e) => e.retryable === true);
});

test("O1 non-JSON success body is treated as an error", async () => {
  const fetchImpl = async () => new Response("<html>oops</html>", { status: 200 });
  const o1 = new O1Adapter({ apiKey: "k", fetchImpl });
  await assert.rejects(o1.prepareLaunch({ creator: "0x1", name: "A", symbol: "A" }), AdapterError);
});

test("Feel cannot create launches (documented limitation)", async () => {
  const feel = new FeelAdapter({ fetchImpl: fakeFetch([]) });
  await assert.rejects(feel.prepareLaunch(), FeelLaunchUnsupportedError);
});

test("Feel read-only lookup uses the documented path", async () => {
  const f = fakeFetch([{ status: 200, body: { ok: true } }]);
  const feel = new FeelAdapter({ fetchImpl: f });
  await feel.getLaunch("base", "0x3333333333333333333333333333333333333333");
  assert.equal(f.calls[0].url, "https://api.feel.cash/v1/launches/base/0x3333333333333333333333333333333333333333");
});
