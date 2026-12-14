// Keeper tick: reads campaigns, advances each launch record through the state machine, and sends
// the on-chain markLaunched only after on-chain checks pass. Dependencies are injected so it can be
// tested with fakes. Nothing here marks success from an API response alone.
import { decideNextAction, backoffMs, LAUNCH_STATES } from "./keeper.js";
import { AdapterError } from "./adapters/o1.js";

// ASSUMPTION to confirm with O1 docs: the status string that means "launch confirmed".
export const O1_CONFIRMED_STATUSES = new Set(["confirmed", "success", "succeeded"]);

export const FEEL_UNSUPPORTED_REASON = "Feel has no documented launch-creation API. Feel campaigns are not launched by the keeper.";

/**
 * @param deps { chain, o1, store, now?, log?, metadataFor(sale), launchConfig: { chainId, quoteAddress } }
 */
export async function tick(deps) {
  const { chain, o1, store, metadataFor, launchConfig, now = () => Date.now(), log = () => {} } = deps;
  const summary = [];
  const campaigns = await chain.listCampaigns();

  for (const campaign of campaigns) {
    const key = `campaign:${campaign.id}`;
    const snap = await chain.snapshot(campaign);
    const record = store.getLaunch(key) ?? { state: LAUNCH_STATES.NEW, attempts: 0 };
    const decision = decideNextAction({
      saleStatus: snap.saleStatus,
      launched: snap.launched,
      record,
      now: now(),
    });
    if (decision.action === "none") {
      summary.push({ id: campaign.id, action: "none", reason: decision.reason });
      continue;
    }

    try {
      if (decision.action === "prepare") {
        if (campaign.platform !== 0) {
          store.setLaunch(key, { ...record, state: LAUNCH_STATES.FAILED_FINAL, lastError: FEEL_UNSUPPORTED_REASON });
          summary.push({ id: campaign.id, action: "prepare", reason: FEEL_UNSUPPORTED_REASON });
          continue;
        }
        const meta = metadataFor(campaign.sale);
        if (!meta) {
          summary.push({ id: campaign.id, action: "none", reason: "waiting for signed campaign metadata" });
          continue;
        }
        const prepared = await o1.prepareLaunch({
          chainId: launchConfig.chainId,
          creator: campaign.creator,
          name: meta.name,
          symbol: meta.symbol,
          description: meta.description,
          imageBase64: meta.logoDataUrl.split(",")[1],
          imageType: meta.logoDataUrl.slice(5, meta.logoDataUrl.indexOf(";")),
          quoteAddress: launchConfig.quoteAddress,
        });
        store.setLaunch(key, {
          state: LAUNCH_STATES.PREPARED,
          attempts: 0,
          steps: prepared.steps,
          idempotencyKey: `fairly:${chain.factoryAddress}:${campaign.id}:launch`,
        });
        summary.push({ id: campaign.id, action: "prepare", reason: "unsigned steps stored for creator" });
      } else if (decision.action === "verify") {
        const status = await o1.getTransactionStatus(launchConfig.chainId, record.txHash);
        if (!O1_CONFIRMED_STATUSES.has(String(status.status).toLowerCase())) {
          summary.push({ id: campaign.id, action: "verify", reason: `platform status ${status.status}; not confirmed` });
          continue;
        }
        if (!status.tokenAddress || !(await chain.txSucceeded(record.txHash))) {
          summary.push({ id: campaign.id, action: "verify", reason: "missing token address or failed on-chain receipt" });
          continue;
        }
        const check = await chain.verifyToken({ token: status.tokenAddress, campaign });
        if (!check.supplyMatches || !check.funded) {
          // Not final: the creator may still need to fund the distribution contract.
          store.setLaunch(key, { ...record, state: LAUNCH_STATES.TX_SEEN, lastCheck: check, token: status.tokenAddress });
          summary.push({ id: campaign.id, action: "verify", reason: "token not yet verified on-chain (supply or funding)" });
          continue;
        }
        store.setLaunch(key, { ...record, state: LAUNCH_STATES.VERIFIED_TOKEN, token: status.tokenAddress });
        summary.push({ id: campaign.id, action: "verify", reason: "token verified on-chain" });
      } else if (decision.action === "mark") {
        const result = await chain.markLaunched({ campaign, token: record.token, launchRef: record.txHash });
        if (!result.ok) throw new Error(`markLaunched reverted in ${result.hash}`);
        store.setLaunch(key, { ...record, state: LAUNCH_STATES.MARKED, markTx: result.hash });
        summary.push({ id: campaign.id, action: "mark", reason: `markLaunched confirmed in ${result.hash}` });
      }
    } catch (err) {
      const retryable = err instanceof AdapterError ? err.retryable : true;
      const attempts = (record.attempts ?? 0) + 1;
      store.setLaunch(key, {
        ...record,
        state: retryable ? LAUNCH_STATES.FAILED_RETRYABLE : LAUNCH_STATES.FAILED_FINAL,
        attempts,
        lastError: err.message,
        nextRetryAt: retryable ? now() + backoffMs(attempts) : null,
      });
      log(`campaign ${campaign.id}: ${err.message}`);
      summary.push({ id: campaign.id, action: decision.action, reason: `error: ${err.message}`, retryable });
    }
  }
  return summary;
}
