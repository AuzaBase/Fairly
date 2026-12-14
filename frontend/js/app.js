// Fairly frontend: hash router and pages. No build step. All numbers come from the chain (via the API or
// the public RPC). Writes go only through the user's wallet, after the user has seen what will be signed.
import { CONFIG } from "./config.js";
import { api } from "./api.js";
import { ABI, STATUS, reader, explorerAddress, explorerTx, fmtEth, fmtTokens, timeLeft } from "./chain.js";
import { connect, disconnect, getState, onWalletChange, detectedWallets, switchToTargetChain, signer, connectedAddress } from "./wallet.js";

const app = document.getElementById("app");
const walletSlot = document.getElementById("wallet-slot");
const banner = document.getElementById("net-banner");
let factoryAddress = "";

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const short = (a) => (a ? `${a.slice(0, 6)}…${a.slice(-4)}` : "");
const pct = (raised, target) => (target > 0n ? Math.min(100, Number((raised * 10000n) / target) / 100) : 0);

function state(kind, html) {
  return `<div class="state ${kind}" role="${kind === "error" ? "alert" : "status"}">${html}</div>`;
}
function loading(label = "Loading…") {
  return state("pending", esc(label));
}
function errorBox(err) {
  return state("error", esc(err?.message || String(err)));
}
function statusPill(s) {
  const cls = s === "Active" ? "active" : s === "Succeeded" ? "ok" : "bad";
  return `<span class="pill ${cls}">${esc(s)}</span>`;
}

// ---------- wallet UI ----------
function renderWallet() {
  const s = getState();
  if (s.connected) {
    walletSlot.innerHTML = `
      <span class="small mono">${esc(short(s.address))}</span>
      ${s.wrongChain ? `<button class="btn secondary" id="switch">Switch network</button>` : ""}
      <button class="btn secondary" id="disc">Disconnect</button>`;
    banner.hidden = !s.wrongChain;
    banner.textContent = `Wrong network. Fairly runs on ${CONFIG.chainName} (chain ${CONFIG.chainId}).`;
    document.getElementById("disc").onclick = () => disconnect();
    const sw = document.getElementById("switch");
    if (sw) sw.onclick = () => switchToTargetChain().catch((e) => alert(e.message));
  } else {
    banner.hidden = true;
    const wallets = detectedWallets();
    walletSlot.innerHTML = wallets.length
      ? `<div class="wallet-buttons">${wallets.map((w) => `<button class="btn secondary" data-w="${esc(w.uuid)}">Connect ${esc(w.name)}</button>`).join(" ")}</div>`
      : `<span class="small muted">No wallet found. Install Coinbase Wallet or MetaMask.</span>`;
    walletSlot.querySelectorAll("[data-w]").forEach((b) => (b.onclick = () => connect(b.dataset.w).catch((e) => alert(e.message))));
  }
}
let lastAddress = null;
onWalletChange((st) => {
  renderWallet();
  // Re-render only when the connected account actually changes, so forms keep their input otherwise.
  const addr = st.connected ? st.address : null;
  if (addr !== lastAddress) {
    lastAddress = addr;
    if (/^\/campaign\//.test(location.hash)) route();
  }
});

// ---------- data ----------
async function loadCampaigns() {
  return api.campaigns();
}

// ---------- pages ----------
async function pageHome() {
  app.innerHTML = `
    <section class="hero">
      <p class="eyebrow">Non-custodial token launches on Base</p>
      <h1>Fair launches.<br />Equal access.</h1>
      <p class="lede">One fixed price for everyone. Sales close at target, wallets are capped at 3% of supply, and contributors can always get a full refund if a sale fails.</p>
      <div class="actions">
        <a class="btn" href="#/explore">Explore launches</a>
        <a class="btn secondary" href="#/create">Create a launch</a>
      </div>
      <ul class="trust" aria-label="Rules">
        <li>Fixed price</li><li>Target up to $15,000</li><li>3% wallet cap</li><li>Refund if a sale fails</li><li>Funds stay in the contract</li>
      </ul>
    </section>
    <section class="section-head"><h2>Live stats</h2></section>
    <section class="grid stats" id="stats">${loading("Reading campaigns…")}</section>
    <section class="section-head" style="margin-top:40px"><h2>How it works</h2></section>
    <section>
      <div class="grid cards">
        <div class="card"><h3>Fixed price</h3><p class="muted small">Price = target ÷ public tokens. Same for everyone. Allocation = your contribution ÷ total raised × public tokens, computed on-chain.</p></div>
        <div class="card"><h3>Closes at target</h3><p class="muted small">A sale closes the moment it reaches its target, and any excess is returned in the same transaction.</p></div>
        <div class="card"><h3>Refunds on failure</h3><p class="muted small">If the deadline passes below target, or a launch is not verified in time, every contributor can refund directly from the contract.</p></div>
      </div>
    </section>
    <section class="section-head" style="margin-top:32px"><h2>Fees</h2></section>
    <section class="panel">
      <p class="muted small">Shown before you participate. Taken only from proceeds after a verified launch.</p>
      <table class="table"><thead><tr><th>Platform</th><th>Total fee</th><th>Split</th></tr></thead><tbody>
        <tr><td>O1 Exchange</td><td>1.5%</td><td>0.5% O1, 0.8% creator (retained), 0.2% Fairly</td></tr>
      </tbody></table>
    </section>`;
  try {
    const list = await loadCampaigns();
    const totalRaised = list.reduce((a, c) => a + BigInt(c.raised), 0n);
    const successful = list.filter((c) => c.status === "Succeeded" && c.launched).length;
    const active = list.filter((c) => c.status === "Active").length;
    const contributors = list.reduce((a, c) => a + Number(c.contributorCount), 0);
    document.getElementById("stats").innerHTML = [
      ["Total raised", fmtEth(totalRaised)],
      ["Verified launches", successful],
      ["Active campaigns", active],
      ["Total contributors", contributors],
    ].map(([l, v]) => `<div class="card"><div class="label">${l}</div><div class="value">${esc(v)}</div></div>`).join("");
  } catch (e) {
    document.getElementById("stats").innerHTML = errorBox(e);
  }
}

async function pageExplore(filter = "All") {
  const filters = ["All", "Active", "Succeeded", "Failed"];
  app.innerHTML = `
    <h1 style="font-size:1.8rem">Explore launches</h1>
    <div class="filters" role="group" aria-label="Filter">
      ${filters.map((f) => `<button data-f="${f}" aria-pressed="${f === filter}">${f}</button>`).join("")}
    </div>
    <div id="list">${loading("Loading campaigns…")}</div>`;
  app.querySelectorAll("[data-f]").forEach((b) => (b.onclick = () => pageExplore(b.dataset.f)));
  try {
    const list = (await loadCampaigns()).filter((c) => filter === "All" || c.status === filter);
    if (!list.length) {
      document.getElementById("list").innerHTML = state("empty", filter === "All" ? "No campaigns yet." : `No ${filter.toLowerCase()} campaigns.`);
      return;
    }
    document.getElementById("list").innerHTML = `<div class="grid cards">${list.map(cardHtml).join("")}</div>`;
  } catch (e) {
    document.getElementById("list").innerHTML = errorBox(e);
  }
}

function cardHtml(c) {
  const m = c.metadata;
  const name = m?.name ?? "Untitled campaign";
  const symbol = m?.symbol ?? "—";
  const logo = m?.logoDataUrl
    ? `<img class="token-logo" src="${m.logoDataUrl}" alt="" width="44" height="44" />`
    : `<div class="token-logo token-initials" aria-hidden="true">${esc((symbol === "—" ? "?" : symbol).slice(0, 3))}</div>`;
  const price = BigInt(c.publicTokens) > 0n ? (BigInt(c.targetWei) * 10n ** 18n) / BigInt(c.publicTokens) : 0n;
  const left = c.deadline ? timeLeft(c.deadline) : "";
  return `<a class="card cardlink" href="#/campaign/${c.sale}">
    <div style="display:flex;gap:12px;align-items:center">${logo}
      <div><div style="font-weight:700">${esc(name)} <span class="muted small">${esc(symbol)}</span></div>
      <div class="small muted">by ${esc(short(c.creator))} · ${esc(c.platform)}</div></div></div>
    <div style="margin-top:12px">${statusPill(c.status)} <span class="small muted">${esc(left)}</span></div>
    <div class="progress" aria-label="progress"><span style="width:${pct(BigInt(c.raised), BigInt(c.targetWei))}%"></span></div>
    <div class="small">${fmtEth(c.raised)} of ${fmtEth(c.targetWei)} · ${Number(c.contributorCount)} contributors</div>
    <div class="small muted">Price ${fmtEth(price, 8)} per token · max 3% of supply per wallet</div>
  </a>`;
}

async function pageCampaign(sale) {
  app.innerHTML = loading("Loading campaign…");
  let c;
  try {
    c = await api.campaign(sale);
  } catch (e) {
    app.innerHTML = errorBox(e);
    return;
  }
  if (!c) {
    app.innerHTML = state("empty", "Campaign not found.");
    return;
  }
  const m = c.metadata;
  const targetWei = BigInt(c.targetWei);
  const raised = BigInt(c.raised);
  const price = BigInt(c.publicTokens) > 0n ? (targetWei * 10n ** 18n) / BigInt(c.publicTokens) : 0n;
  const views = `
    <p><a href="#/explore">← All launches</a></p>
    <div class="split">
      <section class="panel">
        <div style="display:flex;gap:14px;align-items:center">
          ${m?.logoDataUrl ? `<img src="${m.logoDataUrl}" alt="" width="56" height="56" style="border-radius:10px;object-fit:cover" />` : ""}
          <div><h1 style="font-size:1.6rem;margin:0">${esc(m?.name ?? "Untitled campaign")} <span class="muted">${esc(m?.symbol ?? "")}</span></h1>
          <div>${statusPill(c.status)} ${c.launched ? `<span class="pill ok">Launch verified</span>` : ""}</div></div>
        </div>
        <p class="muted">${esc(m?.description ?? "No description provided.")}</p>
        <div class="progress"><span style="width:${pct(raised, targetWei)}%"></span></div>
        <p class="small">${fmtEth(raised)} raised of ${fmtEth(targetWei)} target (${esc(String(c.targetUsdCents ? "$" + (Number(c.targetUsdCents) / 100).toLocaleString() : "—"))})</p>
        <dl class="kv">
          <dt>Price</dt><dd>${fmtEth(price, 8)} per token (fixed)</dd>
          <dt>Max per wallet</dt><dd>${fmtEth(BigInt(c.walletCapWei ?? 0))} (3% of supply)</dd>
          <dt>Public allocation</dt><dd>${fmtTokens(BigInt(c.publicTokens))} tokens</dd>
          <dt>Total supply</dt><dd>${fmtTokens(BigInt(c.totalSupply))} tokens</dd>
          <dt>Platform</dt><dd>${esc(c.platform)}</dd>
          <dt>Time left</dt><dd>${esc(timeLeft(c.deadline))}</dd>
          <dt>Contributors</dt><dd>${Number(c.contributorCount)}</dd>
          <dt>Creator</dt><dd class="mono">${esc(c.creator)}</dd>
          <dt>Contracts</dt><dd class="small"><a href="${explorerAddress(c.sale)}" target="_blank" rel="noopener">Sale ${esc(short(c.sale))}</a> · <a href="${explorerAddress(c.distribution)}" target="_blank" rel="noopener">Distribution ${esc(short(c.distribution))}</a><br><span class="muted">Verification status: check the BaseScan link. This page does not claim a verified status.</span></dd>
        </dl>
      </section>
      <section class="panel" id="action"></section>
    </div>
    <section class="panel" style="margin-top:24px"><h2>Transaction history</h2><div id="history">${loading("Reading events…")}</div></section>
    <section id="creator-panel"></section>`;
  app.innerHTML = views;
  renderAction(c);
  loadHistory(c);
  renderCreatorPanel(c);
}

async function renderAction(c) {
  const el = document.getElementById("action");
  const addr = connectedAddress();
  const sale = new ethers.Contract(c.sale, ABI.sale, reader());
  const dist = new ethers.Contract(c.distribution, ABI.dist, reader());
  try {
    const [statusNum, raised, targetWei, walletCap, launchGrace, succeededAt, launched] = await Promise.all([
      sale.status(), sale.raised(), sale.targetWei(), sale.walletCapWei(), sale.launchGrace(), sale.succeededAt(), dist.launched(),
    ]);
    const status = STATUS[Number(statusNum)];
    const now = Math.floor(Date.now() / 1000);
    const stalled = status === "Succeeded" && !launched && now > Number(succeededAt) + Number(launchGrace);
    let mine = 0n, refunded = false, allocation = 0n, eligible = 0n;
    if (addr) {
      [mine, refunded, eligible] = await Promise.all([sale.contributed(addr), sale.refunded(addr), sale.maxContributionFor(addr)]);
      allocation = await dist.allocationOf(addr);
    }
    let html = `<h2>Contribute</h2>`;

    if (status === "Active") {
      html += contributeForm({ c, eligible, targetWei, raised, addr });
    } else if (status === "Succeeded") {
      html += state("success", launched ? "Target reached and launch verified." : "Target reached. The sale is closed; the launch is being verified.");
    } else {
      html += state("error", "Target not reached before the deadline. Contributors can refund in full.");
    }

    html += `<h3 style="margin-top:20px">Your position</h3>`;
    html += addr
      ? `<dl class="kv"><dt>Contributed</dt><dd>${fmtEth(mine)}</dd>
         <dt>Expected allocation</dt><dd>${fmtTokens(allocation)} tokens ${status === "Active" ? "(if the sale closes at target)" : ""}</dd></dl>`
      : `<p class="muted small">Connect a wallet to see your contribution and allocation.</p>`;

    const canRefund = (status === "Failed" || stalled) && mine > 0n && !refunded;
    if (canRefund) {
      html += `<h3 style="margin-top:20px">Refund</h3>
        <p class="small">${stalled ? "The launch was not verified within the grace period, so contributors may refund." : "The sale failed. You may refund your full contribution."}</p>
        <button class="btn" id="refund">Review refund</button>`;
    } else if (refunded) {
      html += state("success", "You have already refunded your contribution.");
    }
    el.innerHTML = html;
    bindContribute(c, { eligible, addr });
    bindRefund(c, { stalled, mine });
  } catch (e) {
    el.innerHTML = errorBox(e);
  }
}

function contributeForm({ c, eligible, targetWei, raised, addr }) {
  const maxEth = ethers.formatEther(eligible);
  return `
    ${addr ? "" : `<p class="small muted">Connect a wallet to contribute.</p>`}
    <div class="field">
      <label for="amt">Amount (ETH)</label>
      <input id="amt" inputmode="decimal" placeholder="0.0" ${addr ? "" : "disabled"} />
      <span class="hint">Max you can contribute now: <strong>${esc(maxEth)} ETH</strong>. Anything above the remaining target or your wallet cap is returned to you in the same transaction.</span>
      <span class="err" id="amt-err"></span>
    </div>
    <div class="sign-box" id="estimate" aria-live="polite">Enter an amount to see your estimated allocation.</div>
    <button class="btn" id="review" ${addr ? "" : "disabled"}>Review contribution</button>
    <div id="confirm"></div>`;
}

function bindContribute(c, { eligible, addr }) {
  const input = document.getElementById("amt");
  if (!input) return;
  const targetWei = BigInt(c.targetWei);
  const publicTokens = BigInt(c.publicTokens);
  const update = () => {
    const err = document.getElementById("amt-err");
    const est = document.getElementById("estimate");
    err.textContent = "";
    let v;
    try {
      v = ethers.parseEther(input.value.trim() || "0");
    } catch {
      err.textContent = "Enter a number in ETH, for example 0.05.";
      est.textContent = "";
      return null;
    }
    if (v <= 0n) {
      est.textContent = "Enter an amount to see your estimated allocation.";
      return null;
    }
    const accepted = v < eligible ? v : eligible;
    const excess = v - accepted;
    const alloc = (accepted * publicTokens) / targetWei; // assumes the sale closes at target
    est.innerHTML = `<dl class="kv small">
      <dt>You send</dt><dd>${fmtEth(v)}</dd>
      <dt>Accepted</dt><dd>${fmtEth(accepted)}</dd>
      <dt>Returned to you</dt><dd>${fmtEth(excess)}</dd>
      <dt>Estimated allocation</dt><dd>${fmtTokens(alloc)} tokens</dd>
    </dl>
    <p class="muted small" style="margin:8px 0 0">Estimate assumes the sale reaches its target. If it does not, you receive a full refund and no tokens.</p>`;
    if (accepted === 0n) err.textContent = "You cannot contribute more right now.";
    return { v, accepted, excess };
  };
  input.addEventListener("input", update);
  document.getElementById("review").onclick = () => {
    const r = update();
    if (!r || r.accepted === 0n) return;
    const sale = new ethers.Contract(c.sale, ABI.sale, reader());
    const data = new ethers.Interface(ABI.sale).encodeFunctionData("contribute", []);
    document.getElementById("confirm").innerHTML = `
      <div class="sign-box" role="region" aria-label="What you will sign">
        <strong>You are about to sign this transaction</strong>
        <dl class="kv small" style="margin-top:8px">
          <dt>Network</dt><dd>${esc(CONFIG.chainName)} (${CONFIG.chainId})</dd>
          <dt>To (contract)</dt><dd class="mono">${esc(c.sale)}</dd>
          <dt>Function</dt><dd>contribute()</dd>
          <dt>Value sent</dt><dd>${fmtEth(r.v)}</dd>
          <dt>Excess returned</dt><dd>${fmtEth(r.excess)} (same transaction)</dd>
          <dt>Calldata</dt><dd class="mono small">${esc(data)}</dd>
        </dl>
        <p class="small muted">Your wallet shows the final gas fee. Fairly never holds your funds: they stay in the sale contract until the rules settle them.</p>
        <button class="btn" id="sign">Sign and send</button>
        <button class="btn secondary" id="cancel">Cancel</button>
        <div id="tx-status"></div>
      </div>`;
    document.getElementById("cancel").onclick = () => (document.getElementById("confirm").innerHTML = "");
    document.getElementById("sign").onclick = () => sendTx({ to: c.sale, data, value: r.v }, "tx-status", () => renderAction(c));
  };
}

function bindRefund(c, { stalled }) {
  const btn = document.getElementById("refund");
  if (!btn) return;
  btn.onclick = () => {
    const data = new ethers.Interface(ABI.sale).encodeFunctionData("refund", []);
    btn.insertAdjacentHTML("afterend", `
      <div class="sign-box">
        <strong>You are about to sign this transaction</strong>
        <dl class="kv small" style="margin-top:8px">
          <dt>To</dt><dd class="mono">${esc(c.sale)}</dd>
          <dt>Function</dt><dd>refund()</dd>
          <dt>Value</dt><dd>0 ETH (your contribution is returned to you)</dd>
          <dt>Reason</dt><dd>${stalled ? "launch not verified in time" : "sale failed"}</dd>
          <dt>Calldata</dt><dd class="mono small">${esc(data)}</dd>
        </dl>
        <button class="btn" id="sign-refund">Sign and send refund</button>
        <div id="tx-status-refund"></div>
      </div>`);
    btn.disabled = true;
    document.getElementById("sign-refund").onclick = () => sendTx({ to: c.sale, data, value: 0n }, "tx-status-refund", () => renderAction(c));
  };
}

async function sendTx(tx, statusId, done) {
  const out = document.getElementById(statusId);
  try {
    const s = await signer();
    out.innerHTML = state("pending", "Waiting for your wallet…");
    const sent = await s.sendTransaction(tx);
    out.innerHTML = state("pending", `Submitted. Waiting for confirmation… <a href="${explorerTx(sent.hash)}" target="_blank" rel="noopener">view</a>`);
    const receipt = await sent.wait();
    if (receipt.status === 1) {
      out.innerHTML = state("success", `Confirmed on-chain. <a href="${explorerTx(sent.hash)}" target="_blank" rel="noopener">view transaction</a>`);
      done?.();
    } else {
      out.innerHTML = state("error", "The transaction was mined but reverted. Nothing was changed by it.");
    }
  } catch (e) {
    out.innerHTML = errorBox(e.shortMessage ? new Error(e.shortMessage) : e);
  }
}

async function loadHistory(c) {
  const el = document.getElementById("history");
  try {
    const sale = new ethers.Contract(c.sale, ABI.sale, reader());
    const head = await reader().getBlockNumber();
    const from = Math.max(0, head - 90000); // public RPC window; older events are not shown (documented limitation)
    const [contrib, refunds] = await Promise.all([
      sale.queryFilter(sale.filters.Contributed(), from, head),
      sale.queryFilter(sale.filters.Refunded(), from, head),
    ]);
    const rows = [...contrib.map((e) => ({ b: e.blockNumber, t: e.transactionHash, k: "Contribution", who: e.args[0], amt: e.args[1] })),
      ...refunds.map((e) => ({ b: e.blockNumber, t: e.transactionHash, k: "Refund", who: e.args[0], amt: e.args[1] }))].sort((a, b) => b.b - a.b);
    if (!rows.length) {
      el.innerHTML = state("empty", "No transactions in the recent block window.");
      return;
    }
    el.innerHTML = `<table class="table"><thead><tr><th>Type</th><th>Contributor</th><th>Amount</th><th>Tx</th></tr></thead><tbody>
      ${rows.slice(0, 100).map((r) => `<tr><td>${r.k}</td><td class="mono">${esc(short(r.who))}</td><td>${fmtEth(r.amt)}</td><td><a href="${explorerTx(r.t)}" target="_blank" rel="noopener">${esc(short(r.t))}</a></td></tr>`).join("")}
      </tbody></table><p class="small muted">Showing the last ~90,000 blocks from the public RPC.</p>`;
  } catch (e) {
    el.innerHTML = errorBox(e);
  }
}

async function renderCreatorPanel(c) {
  const el = document.getElementById("creator-panel");
  const addr = connectedAddress();
  if (!addr || addr.toLowerCase() !== c.creator.toLowerCase()) return;
  try {
    const l = await api.launch(c.id);
    el.innerHTML = `<section class="panel" style="margin-top:24px"><h2>Creator: launch</h2>
      ${state("pending", `Launch state: ${esc(l.state)}. A verified launch is required before proceeds can be withdrawn.`)}
      ${l.steps ? `<p class="small">Unsigned steps from O1 (review in full; your wallet signs):</p><pre class="mono small" style="white-space:pre-wrap">${esc(JSON.stringify(l.steps, null, 2))}</pre>` : `<p class="muted small">No launch steps yet. The keeper prepares them after the sale closes and metadata is saved.</p>`}
      ${l.steps && l.state === "prepared" ? `
        <div class="field"><label for="ltx">Launch transaction hash</label><input id="ltx" placeholder="0x…" /></div>
        <button class="btn secondary" id="ltxbtn">Sign message and report transaction</button>
        <div id="ltx-status"></div>` : ""}
      <p class="small muted">After the O1 launch, transfer the public allocation (${fmtTokens(BigInt(c.publicTokens))} tokens) to the distribution contract ${esc(c.distribution)}. The keeper verifies it on-chain.</p>
    </section>`;
    const btn = document.getElementById("ltxbtn");
    if (btn) {
      btn.onclick = async () => {
        const out = document.getElementById("ltx-status");
        try {
          const hash = document.getElementById("ltx").value.trim();
          if (!/^0x[0-9a-fA-F]{64}$/.test(hash)) throw new Error("Enter a 32-byte transaction hash.");
          const s = await signer();
          const msg = `Fairly launch tx\nsale: ${c.sale.toLowerCase()}\ntx: ${hash.toLowerCase()}\ncreator: ${c.creator.toLowerCase()}`;
          out.innerHTML = state("pending", "Waiting for your wallet to sign the message…");
          const signature = await s.signMessage(msg);
          await api.reportLaunchTx({ sale: c.sale, txHash: hash, signature });
          out.innerHTML = state("success", "Reported. The keeper will verify it on-chain before anything is marked launched.");
        } catch (e) {
          out.innerHTML = errorBox(e);
        }
      };
    }
  } catch (e) {
    el.innerHTML = errorBox(e);
  }
}

// ---------- create ----------
const LOGO_TYPES = ["image/png", "image/jpeg", "image/webp"];

function pageCreate() {
  app.innerHTML = `
    <h1 style="font-size:1.8rem">Create a launch</h1>
    <p class="muted">Terms are fixed once the sale is created: target, price, deadline, public allocation and platform cannot be changed.</p>
    <div class="split">
      <section class="panel">
        <form id="create-form" novalidate>
          <div class="field"><label for="name">Token name</label><input id="name" maxlength="40" required /><span class="hint">2–40 characters</span><span class="err" data-e="name"></span></div>
          <div class="row2">
            <div class="field"><label for="symbol">Symbol</label><input id="symbol" maxlength="10" /><span class="hint">2–10 uppercase letters or digits</span><span class="err" data-e="symbol"></span></div>
            <div class="field"><label for="logo">Logo</label><input id="logo" type="file" accept="image/png,image/jpeg,image/webp" /><span class="hint">PNG, JPEG or WebP, up to 150 KB</span><span class="err" data-e="logo"></span></div>
          </div>
          <div class="field"><label for="desc">Description</label><textarea id="desc" rows="3" maxlength="500"></textarea><span class="hint">Up to 500 characters</span><span class="err" data-e="desc"></span></div>
          <div class="row2">
            <div class="field"><label for="target">Target (USD)</label><input id="target" inputmode="numeric" value="5000" /><span class="hint">$1,000 to $15,000</span><span class="err" data-e="target"></span></div>
            <div class="field"><label for="price">Price per token (USD)</label><input id="price" inputmode="decimal" value="0.001" /><span class="hint">Fixed for the whole sale. Up to 6 decimals.</span><span class="err" data-e="price"></span></div>
          </div>
          <div class="row2">
            <div class="field"><label for="pub">Public allocation (%)</label><input id="pub" inputmode="decimal" value="50" /><span class="hint">1–50% of supply goes to contributors</span><span class="err" data-e="pub"></span></div>
            <div class="field"><label for="dur">Duration (hours)</label><input id="dur" inputmode="decimal" value="24" /><span class="hint">1 to 48 hours. The sale starts when you create it.</span><span class="err" data-e="dur"></span></div>
          </div>
          <div class="sign-box" id="supply-preview" aria-live="polite"></div>
          <div class="field"><label for="plat">Launch platform</label>
            <input value="O1 Exchange" disabled />
            <span class="hint">Launches run on O1 Exchange. More platforms come later.</span></div>
          <button class="btn" type="submit" id="review-btn">Review launch</button>
        </form>
      </section>
      <section class="panel" id="review-panel">
        <h2>Review</h2>
        <p class="muted small">Fill in the form and review the terms. Nothing is signed until you confirm on the next step.</p>
      </section>
    </div>`;
  document.getElementById("create-form").onsubmit = (e) => {
    e.preventDefault();
    reviewCreate();
  };
  document.getElementById("create-form").addEventListener("input", updatePreview);
  updatePreview();
}

// Token economics from target and price. Supply is calculated, not typed.
// publicWhole = target / price (whole tokens sold); totalWhole = publicWhole / publicShare.
function computeTerms(targetUsd, priceMicro, publicBps) {
  const bps = BigInt(publicBps);
  const publicWhole = (BigInt(targetUsd) * 1000000n) / priceMicro;
  const totalWhole = (publicWhole * 10000n + bps - 1n) / bps; // round up so public >= publicWhole
  const totalRaw = totalWhole * 10n ** 18n;
  const publicRaw = (totalRaw * bps) / 10000n;
  return { publicWhole, totalWhole, totalRaw, publicRaw };
}

function readCreateForm() {
  const v = (id) => document.getElementById(id).value.trim();
  const errs = {};
  const name = v("name");
  const symbol = v("symbol");
  const desc = v("desc");
  const targetStr = v("target");
  const priceStr = v("price");
  const pubStr = v("pub");
  const durStr = v("dur");
  if (name.length < 2 || name.length > 40) errs.name = "Name must be 2 to 40 characters.";
  if (!/^[A-Z0-9]{2,10}$/.test(symbol)) errs.symbol = "Use 2 to 10 uppercase letters or digits.";
  if (desc.length > 500) errs.desc = "Description must be 500 characters or fewer.";
  const target = /^\d+$/.test(targetStr) ? Number(targetStr) : NaN;
  if (!(target >= CONFIG.minTargetUsd && target <= CONFIG.maxTargetUsd)) {
    errs.target = `Enter a whole-dollar amount from $${CONFIG.minTargetUsd.toLocaleString()} to $${CONFIG.maxTargetUsd.toLocaleString()}.`;
  }
  let priceMicro = 0n;
  if (/^\d+(\.\d{1,6})?$/.test(priceStr)) priceMicro = ethers.parseUnits(priceStr, 6);
  if (priceMicro <= 0n) errs.price = "Enter a price in USD greater than 0, with up to 6 decimals.";
  const pub = Number(pubStr);
  if (!(pub > 0 && pub <= 50)) errs.pub = "Public allocation must be above 0% and at most 50%.";
  const hours = Number(durStr);
  if (!(hours >= 1 && hours <= 48)) errs.dur = "Duration must be between 1 and 48 hours.";
  const publicBps = BigInt(Math.round(pub * 100));
  let terms = null;
  if (!errs.target && !errs.price && !errs.pub) {
    terms = computeTerms(target, priceMicro, publicBps);
    if (terms.publicWhole <= 0n) errs.price = "Price is too high for this target: no whole tokens would be sold.";
  }
  const logoFile = document.getElementById("logo").files[0];
  return { errs, name, symbol, desc, target, priceMicro, pub, publicBps, hours, terms, logoFile };
}

function showErrors(errs) {
  document.querySelectorAll("[data-e]").forEach((el) => (el.textContent = errs[el.dataset.e] ?? ""));
}

function updatePreview() {
  const el = document.getElementById("supply-preview");
  if (!el) return;
  const f = readCreateForm();
  if (!f.terms) {
    el.innerHTML = `<span class="muted small">Enter a target, a price and an allocation to see the token supply.</span>`;
    return;
  }
  const t = f.terms;
  const priceUsd = Number(f.priceMicro) / 1e6;
  const fdv = Number(t.totalWhole) * priceUsd;
  el.innerHTML = `<dl class="kv small">
    <dt>Total supply (calculated)</dt><dd>${t.totalWhole.toLocaleString()} tokens</dd>
    <dt>Sold to contributors</dt><dd>${t.publicWhole.toLocaleString()} tokens (${f.pub}%)</dd>
    <dt>Price per token</dt><dd>$${priceUsd.toLocaleString(undefined, { maximumFractionDigits: 6 })} (fixed)</dd>
    <dt>Max per wallet</dt><dd>${(t.totalWhole * 3n / 100n).toLocaleString()} tokens (3% of supply)</dd>
    <dt>Fully diluted value</dt><dd>$${fdv.toLocaleString(undefined, { maximumFractionDigits: 0 })}</dd>
  </dl>
  <p class="muted small" style="margin:8px 0 0">Supply = target ÷ price, grossed up by the public allocation. It is fixed once the sale is created.</p>`;
}

async function reviewCreate() {
  const f = readCreateForm();
  if (!f.logoFile) f.errs.logo = "Choose a logo image.";
  else if (!LOGO_TYPES.includes(f.logoFile.type) || f.logoFile.size > 150 * 1024) f.errs.logo = "Logo must be PNG, JPEG or WebP and at most 150 KB.";
  showErrors(f.errs);
  const panel = document.getElementById("review-panel");
  if (Object.keys(f.errs).length || !f.terms) {
    panel.innerHTML = state("error", "Fix the highlighted fields to review this launch.");
    return;
  }
  panel.innerHTML = loading("Reading the current ETH price…");
  try {
    if (!factoryAddress) throw new Error("No factory is deployed on this network yet.");
    const factory = new ethers.Contract(factoryAddress, ABI.factory, reader());
    const cents = BigInt(f.target) * 100n;
    const t = f.terms;
    const targetWei = await factory.usdCentsToWei(cents);
    const walletCap = (targetWei * 300n) / f.publicBps;
    const priceWei = (targetWei * 10n ** 18n) / t.publicRaw;
    const durationSec = Math.round(f.hours * 3600);
    const params = { targetUsdCents: cents, totalSupply: t.totalRaw, publicBps: f.publicBps, duration: durationSec, platform: 0 };
    f.logoDataUrl = await readAsDataUrl(f.logoFile);
    f.params = params;
    panel.innerHTML = `
      <h2>Review</h2>
      <dl class="kv small">
        <dt>Name / symbol</dt><dd>${esc(f.name)} / ${esc(f.symbol)}</dd>
        <dt>Target</dt><dd>$${f.target.toLocaleString()} ≈ ${fmtEth(targetWei)} at the current price (fixed once created)</dd>
        <dt>Total supply</dt><dd>${t.totalWhole.toLocaleString()} tokens (calculated)</dd>
        <dt>Sold to contributors</dt><dd>${t.publicWhole.toLocaleString()} tokens (${f.pub}%)</dd>
        <dt>Price per token</dt><dd>${fmtEth(priceWei, 8)} (fixed; ≈ $${(Number(f.priceMicro) / 1e6).toString()})</dd>
        <dt>Max per wallet</dt><dd>${fmtEth(walletCap)} (3% of total supply)</dd>
        <dt>Duration</dt><dd>${f.hours} hour(s), starts when you create the sale</dd>
        <dt>Platform</dt><dd>O1 Exchange</dd>
        <dt>Fees</dt><dd>1.5% total: 0.5% O1, 0.8% creator, 0.2% Fairly</dd>
      </dl>
      <div class="sign-box">
        <strong>You are about to sign this transaction</strong>
        <dl class="kv small" style="margin-top:8px">
          <dt>To (factory)</dt><dd class="mono">${esc(factoryAddress)}</dd>
          <dt>Function</dt><dd>createCampaign(params)</dd>
          <dt>Value</dt><dd>0 ETH</dd>
        </dl>
        <p class="small muted">After it is confirmed, you will be asked to sign a message to attach your logo and description to the campaign. Metadata is stored off-chain.</p>
        <button class="btn" id="deploy">Sign and create launch</button>
        <div id="create-status"></div>
      </div>`;
    document.getElementById("deploy").onclick = () => deployCampaign(f);
  } catch (e) {
    panel.innerHTML = errorBox(e);
  }
}

function readAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(r.result);
    r.onerror = () => reject(new Error("Could not read the logo file."));
    r.readAsDataURL(file);
  });
}

async function deployCampaign(f) {
  const out = document.getElementById("create-status");
  try {
    const s = await signer();
    const factory = new ethers.Contract(factoryAddress, ABI.factory, s);
    out.innerHTML = state("pending", "Waiting for your wallet…");
    const tx = await factory.createCampaign(f.params);
    out.innerHTML = state("pending", `Submitted. Waiting for confirmation… <a href="${explorerTx(tx.hash)}" target="_blank" rel="noopener">view</a>`);
    const receipt = await tx.wait();
    if (receipt.status !== 1) throw new Error("The transaction reverted. No campaign was created.");
    const iface = new ethers.Interface(ABI.factory);
    let sale = null;
    for (const log of receipt.logs) {
      try {
        const parsed = iface.parseLog(log);
        if (parsed?.name === "CampaignCreated") sale = parsed.args.sale;
      } catch {}
    }
    if (!sale) throw new Error("Campaign created, but the sale address was not found in the receipt.");
    out.innerHTML = state("pending", "Campaign created. Sign the metadata message to publish your logo and description.");
    const clean = { name: f.name, symbol: f.symbol, description: f.desc, logoDataUrl: f.logoDataUrl };
    const logoHash = ethers.sha256(ethers.toUtf8Bytes(f.logoDataUrl));
    const creator = await s.getAddress();
    const msg = [
      "Fairly campaign metadata",
      `sale: ${sale.toLowerCase()}`,
      `creator: ${creator.toLowerCase()}`,
      `name: ${clean.name}`,
      `symbol: ${clean.symbol}`,
      `description: ${clean.description}`,
      `logoSha256: ${logoHash}`,
    ].join("\n");
    const signature = await s.signMessage(msg);
    await api.saveMetadata({ ...clean, sale, creator, signature });
    out.innerHTML = state("success", `Launch created and metadata saved. <a href="#/campaign/${sale}">Open campaign</a>`);
  } catch (e) {
    out.innerHTML = errorBox(e.shortMessage ? new Error(e.shortMessage) : e);
  }
}

// ---------- router ----------
async function route() {
  const hash = location.hash.replace(/^#/, "") || "/";
  if (hash === "/" || hash === "") return pageHome();
  if (hash === "/explore") return pageExplore();
  if (hash === "/create") return pageCreate();
  const m = /^\/campaign\/(0x[0-9a-fA-F]{40})$/.exec(hash);
  if (m) return pageCampaign(m[1]);
  app.innerHTML = state("empty", "Page not found. <a href=\"#/\">Go home</a>");
}

async function boot() {
  renderWallet();
  try {
    const cfg = await api.config();
    factoryAddress = cfg.factoryAddress || "";
    CONFIG.factoryAddress = factoryAddress;
    if (cfg.chainId !== CONFIG.chainId) console.warn("API chain differs from frontend config");
  } catch (e) {
    // Keep the shell usable (for example the create form) and show the API problem where data is needed.
    banner.hidden = false;
    banner.textContent = `API unavailable: ${e.message}`;
  }
  window.addEventListener("hashchange", route);
  route();
}
boot();
