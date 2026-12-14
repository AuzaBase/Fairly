// Wallet connection via EIP-6963 (multi-wallet discovery: Coinbase Wallet, MetaMask, and other injected
// Base-compatible wallets announce themselves) with a fallback to window.ethereum.
// WalletConnect is NOT enabled in this build: it needs a project ID and a bundled provider (see DEPLOY.md).
// The wallet signs everything. This module never asks for keys or seed phrases.
import { CONFIG } from "./config.js";

const providers = new Map(); // uuid -> { info, provider }
const listeners = new Set();
let active = null; // { info, provider, address, chainId, browserProvider }

export function onWalletChange(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}
function emit() {
  for (const fn of listeners) fn(getState());
}

window.addEventListener("eip6963:announceProvider", (ev) => {
  const { info, provider } = ev.detail;
  providers.set(info.uuid, { info, provider });
  emit();
});
window.dispatchEvent(new Event("eip6963:requestProvider"));

export function detectedWallets() {
  const list = [...providers.values()].map((p) => ({ uuid: p.info.uuid, name: p.info.name, icon: p.info.icon, provider: p.provider }));
  if (!list.length && window.ethereum) list.push({ uuid: "injected", name: "Browser wallet", icon: "", provider: window.ethereum });
  return list;
}

export function getState() {
  return active
    ? { connected: true, address: active.address, chainId: active.chainId, walletName: active.walletName, wrongChain: active.chainId !== CONFIG.chainId }
    : { connected: false, wallets: detectedWallets().length };
}

export async function connect(uuid) {
  const w = detectedWallets().find((x) => x.uuid === uuid);
  if (!w) throw new Error("That wallet is not available in this browser.");
  const accounts = await w.provider.request({ method: "eth_requestAccounts" });
  if (!accounts || !accounts.length) throw new Error("No account was returned by the wallet.");
  const chainHex = await w.provider.request({ method: "eth_chainId" });
  active = {
    provider: w.provider,
    walletName: w.name,
    address: ethers.getAddress(accounts[0]),
    chainId: parseInt(chainHex, 16),
    browserProvider: new ethers.BrowserProvider(w.provider),
  };
  w.provider.on?.("accountsChanged", (a) => {
    if (!a.length) disconnect();
    else {
      active.address = ethers.getAddress(a[0]);
      emit();
    }
  });
  w.provider.on?.("chainChanged", (h) => {
    active.chainId = parseInt(h, 16);
    emit();
  });
  emit();
  return getState();
}

export function disconnect() {
  active = null;
  emit();
}

export async function switchToTargetChain() {
  if (!active) throw new Error("Connect a wallet first.");
  try {
    await active.provider.request({ method: "wallet_switchEthereumChain", params: [{ chainId: CONFIG.chainHex }] });
  } catch (err) {
    if (err.code === 4902) {
      await active.provider.request({
        method: "wallet_addEthereumChain",
        params: [{ chainId: CONFIG.chainHex, chainName: CONFIG.chainName, rpcUrls: [CONFIG.rpcUrl], nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 }, blockExplorerUrls: [CONFIG.explorer] }],
      });
    } else throw err;
  }
  active.chainId = CONFIG.chainId;
  emit();
}

/** Returns an ethers Signer bound to the connected wallet. Used only to send transactions the user reviewed. */
export async function signer() {
  if (!active) throw new Error("Connect a wallet first.");
  return active.browserProvider.getSigner();
}

export function connectedAddress() {
  return active?.address ?? null;
}
