# Fairly backend

- `src/server.js`: read API and creator-signed write endpoints. No secrets are returned.
- `src/runner.js` + `src/keeper.js`: keeper state machine. It marks a launch only after on-chain checks.
- `src/adapters/o1.js`: O1 Launchpad adapter (needs `O1_API_KEY`, server-side only).
- `src/adapters/feel.js`: read-only Feel adapter. Feel launch creation is unsupported.
- `src/chain.js`: ethers v6 reads, and keeper writes with `KEEPER_PRIVATE_KEY` (testnet).

Tests: `npm test` (node:test, 25 tests against fakes and mocked fetch).
