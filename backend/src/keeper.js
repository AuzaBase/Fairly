// Keeper: pure decision logic plus a runner that takes injected chain and adapter dependencies.
// Rules:
//  - Never mark a launch successful before on-chain verification (token supply, funding, tx receipt).
//  - Every platform call is keyed by an idempotency key (campaign id + platform + "launch") so retries never duplicate.
//  - API errors are recorded and retried with backoff; they never change on-chain state.

export const LAUNCH_STATES = Object.freeze({
  NEW: "new",
  PREPARED: "prepared", // unsigned steps returned; waiting for creator signature
  TX_SEEN: "tx_seen", // a launch tx hash was reported by the creator
  VERIFIED_TOKEN: "verified_token", // platform says confirmed; token verified on-chain
  MARKED: "marked", // keeper called markLaunched on-chain
  FAILED_RETRYABLE: "failed_retryable",
  FAILED_FINAL: "failed_final",
});

export const SALE_STATUS = Object.freeze({ ACTIVE: 0, SUCCEEDED: 1, FAILED: 2 });

/**
 * Pure function: given the on-chain campaign snapshot and our stored record, return the next action.
 * @returns {{action: "none"|"prepare"|"verify"|"mark", reason: string}}
 */
export function decideNextAction({ saleStatus, launched, record, now, retryAfterMs = 0 }) {
  if (saleStatus !== SALE_STATUS.SUCCEEDED) return { action: "none", reason: "sale not succeeded" };
  if (launched) return { action: "none", reason: "already marked launched on-chain" };
  const state = record?.state ?? LAUNCH_STATES.NEW;
  if (state === LAUNCH_STATES.FAILED_FINAL) return { action: "none", reason: "final failure; operator review required" };
  if (state === LAUNCH_STATES.FAILED_RETRYABLE && record?.nextRetryAt && now < record.nextRetryAt) {
    return { action: "none", reason: "waiting for retry backoff" };
  }
  if (state === LAUNCH_STATES.NEW || state === LAUNCH_STATES.FAILED_RETRYABLE) return { action: "prepare", reason: "start launch workflow" };
  if (state === LAUNCH_STATES.PREPARED) return { action: "none", reason: "waiting for creator signature" };
  if (state === LAUNCH_STATES.TX_SEEN) return { action: "verify", reason: "verify platform status and token" };
  if (state === LAUNCH_STATES.VERIFIED_TOKEN) return { action: "mark", reason: "token verified; mark on-chain" };
  return { action: "none", reason: `no action for state ${state}` };
}

export function backoffMs(attempt) {
  return Math.min(60 * 60 * 1000, 30_000 * 2 ** Math.max(0, attempt - 1));
}
