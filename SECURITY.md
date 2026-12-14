# Security policy

Fairly holds user funds in smart contracts. It has **not been audited**. Do not use it with real funds yet.

## Reporting a vulnerability

Please do not open a public issue for security problems. Use GitHub's private vulnerability reporting
on this repository (Security tab, "Report a vulnerability"). Include the contract, the function, and a
reproduction (a Hardhat test is ideal). We will acknowledge within 7 days.

## Scope

- `contracts/` (FairlyFactory, FairlySale, FairlyDistribution, FairlyFeeManager)
- `backend/` keeper and API
- `frontend/` wallet and transaction flows

## Known limitations

See the "Known limitations" section of README.md and DEPLOY.md. Keeper trust, the Feel launch gap,
and the O1 signing flow are documented there.
