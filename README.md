# Fairly: Fair launches. Equal access.

Open-source, non-custodial fair-launch launchpad on Base (chain ID 8453).

> **Status: built for Base mainnet (chain 8453), not yet audited.** No contract is deployed yet. Mainnet deployment spends real ETH and needs the owner's approval and their own key (see DEPLOY.md). Use with real funds only after an independent audit.

## Repository layout

| Path | What it is |
|---|---|
| `contracts/` | Solidity contracts (Hardhat). FairlyFactory, FairlySale, FairlyDistribution, FairlyFeeManager. Tests in `test/`. |
| `backend/` | Node 20+ API and keeper. O1 Exchange launch adapter. |
| `frontend/` | Static frontend, no build step. Wallets via EIP-6963. Vendored `ethers` UMD (MIT). |
| `DEPLOY.md` | Testnet deployment, verification, and the owner decisions still open. |

## How a sale works

- Creator sets target (max $15,000 at creation), public allocation (max 50%), duration (1 to 48 h), platform.
- Fixed price: target ÷ public tokens. Same for everyone.
- Sale closes the moment it reaches target. Excess is returned in the same transaction.
- Wallet cap: 3% of total supply.
- Allocation: contribution ÷ total raised × public tokens, computed on-chain.
- Failure (deadline passed below target, or launch not verified within the grace period): full refunds, permissionless.
- Creator proceeds are released only after the keeper verifies the launch on-chain.

## Run it

Requirements: Node.js 20+. Hardhat's native binary must load on your machine.

```powershell
cd contracts; npm ci --legacy-peer-deps; npx hardhat test
cd ../backend; npm ci; npm test
cd ../frontend; python -m http.server 5173
```

For the backend API and testnet deployment, follow `DEPLOY.md`.

## Known limitations

- Not audited. Slither and an independent review are still to do.
- O1 Exchange is the only launch platform for now.
- O1 prepare returns unsigned steps; the creator signs them in their own wallet. The app does not sign them yet.
- The keeper can release creator proceeds by calling `markLaunched`. It cannot move contributor funds.
- Campaign metadata (name, symbol, logo, description) is off-chain and creator-signed.
- No WalletConnect yet: only injected EIP-6963 wallets.

## Security

See [SECURITY.md](SECURITY.md). Report vulnerabilities privately.

## License

MIT. See [LICENSE](LICENSE).
