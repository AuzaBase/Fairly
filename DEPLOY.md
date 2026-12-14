# Fairly: deployment guide (Base mainnet, 8453)

**Status: nothing is deployed. Mainnet deployment spends real ETH. Do it only after: the contract tests pass in CI,
Slither is run and triaged, an independent audit is complete, and the owner approves in writing.**

Mainnet is enabled in code, but gated by two explicit flags so nothing happens by accident:

- Backend reads and the API: `CHAIN_ID=8453` plus `ALLOW_MAINNET=true`.
- Deploy script: `ALLOW_MAINNET_DEPLOY=true` (the owner sets it in their own shell, for one command).

For a rehearsal, use Base Sepolia (`CHAIN_ID=84532`, `--network baseSepolia`) first.

## 0. Preconditions (must all be true)

- [ ] `npx hardhat test` passes on a machine where the Hardhat native binary loads (this session could not run it).
- [ ] Slither run and findings triaged (not yet run).
- [ ] Independent security review completed (not done).
- [ ] Chainlink ETH/USD feed address for the target network verified on the explorer (`ETH_USD_FEED_ADDRESS`).
- [ ] O1 quote address and O1 creator-signing flow confirmed with O1 (see Open decisions).
- [ ] Owner approval recorded for each network.

## 1. Testnet keys

Create a NEW key for testnet deployment with `npx hardhat` or your own wallet. Fund it only with Base Sepolia faucet ETH.
Put it in `contracts/.env` as `DEPLOYER_PRIVATE_KEY`. Never reuse a key that has held mainnet funds.
The keeper uses a separate testnet key (`KEEPER_PRIVATE_KEY`) in `backend/.env`.

## 2. Deploy to Base Sepolia (84532)

```powershell
cd contracts
copy .env.example .env   # then fill in values
npm install
npx hardhat compile
npx hardhat run scripts/deploy.js --network baseSepolia
```

`scripts/deploy.js` refuses chain 8453. It writes `deployments/baseSepolia.json`, including constructor args.
Set `FACTORY_ADDRESS` in `backend/.env` to the printed FairlyFactory address.

## 3. Verify on BaseScan (Sepolia)

```powershell
cd contracts
npx hardhat run scripts/verify-deployment.js --network baseSepolia
```

Needs `BASESCAN_API_KEY`. Verification status is shown on the explorer only. The frontend does not claim verification.

## 4. Run the backend (API + keeper)

```powershell
cd backend
copy .env.example .env   # fill in values; keep KEEPER_ENABLED=false until reviewed
npm test
npm start
```

`npm start` runs `node src/index.js`. Set `KEEPER_ENABLED=true` only on a testnet deployment you control.

## 5. Run the frontend

```powershell
cd frontend
python -m http.server 5173
```

Open http://localhost:5173. The API must allow this origin (`CORS_ORIGIN`). `frontend/js/config.js` holds only public values.
Mainnet is intentionally not enabled in the frontend config.

## Limitations to know before any use

- **O1 only**: Fairly launches through O1 Exchange only. Other platforms are rejected by the factory.
- **O1 launch flow**: `POST /launches/prepare` returns unsigned steps that the creator wallet must sign. The frontend shows the raw steps; it does not yet sign them. Creator reports the hash, and the keeper verifies on-chain.
- **Keeper trust**: the keeper can call `markLaunched`, which releases creator proceeds. It cannot move contributor ETH.
- **Metadata** (name, symbol, logo, description) is stored off-chain in the backend JSON store. It is creator-signed but not on-chain.
- **Event history** in the UI covers only the last ~90,000 blocks from the public RPC.
- **Bot resistance** is limited to a minimum contribution and the 3% wallet cap.
- **WalletConnect** is not included. Only EIP-6963 injected wallets (Coinbase Wallet, MetaMask, others that announce) work.
- **Tests**: `contracts/test/fairly.test.js` has not been run in this environment.

## Open decisions (owner)

1. Feel: out of scope for now (no documented launch API).
2. O1: confirm the quote address, the status string meaning "confirmed", and whether the creator signs the prepared steps in the app.
3. Launch-grace period (default 14 days) and whether refunds after a stalled launch are the right default.
4. ETH/USD feed address for Base Sepolia and Base mainnet.
