# Stoa Gasless Agent

A dry-run-first AI-agent payment prototype for Stoa agent services on Robinhood
Chain. The payer holds USDG and **zero ETH**. It signs an EIP-3009
`TransferWithAuthorization`; a separate relayer submits that authorization and
pays the gas. The agent then calls the paid service with Stoa's proof header.

> “Gasless” means gasless for the payer. The on-chain transaction still needs
> gas, paid by the relayer. Stoa does not submit the authorization.

## Flow

1. List active Stoa services and select the cheapest, or use
   `STOA_SERVICE_ID`.
2. Call the service without payment and record its HTTP `402` response.
3. Use the exact x402 terms embedded in that response. If a service does not
   embed them, fetch fresh terms from
   `GET https://stoadex.com/api/v1/services/<id>/call`.
4. Validate the chain, USDG contract, recipient, amount, nonce, EIP-712
   domain, spend cap, and proof-header template.
5. Sign `TransferWithAuthorization` with the payer wallet. Signing sends no
   transaction and needs no ETH.
6. In dry-run mode, simulate `USDG.transferWithAuthorization`, write a
   redacted artifact, and stop. Nothing is submitted and no USDG is spent.
7. In live mode, a separate relayer submits the authorization. The agent then
   calls the service once with
   `X-Stoa-Pay: stoa3009:<service>:<payment>:<block>:<payer>`.

## Safety model

- Dry-run is the default.
- Without `PAYER_PRIVATE_KEY`, dry-run creates an ephemeral in-memory wallet.
  Its key is never printed or saved.
- Private keys are read only from environment variables.
- A live EIP-3009 signature is spendable by anyone who sees it, so artifacts
  contain only hashes of the signature and calldata.
- `MAX_USDG` defaults to `0.01`, matching Stoa's example service.
- Live mode requires `--send`, `CONFIRM_PAYMENT=YES`, a funded payer, a
  separate relayer, a successful simulation, and—by default—exactly zero ETH
  in the payer wallet.
- One payment buys one service call. If the paid call fails after settlement,
  the agent reports the transaction and does not blindly retry.

## Run the dry-run

Requirements: Node.js 20+.

```bash
npm install
npm test
npm run dry-run
```

The result is written to `artifacts/dry-run-result.json`. It records:

- the unpaid service response;
- validated payment terms;
- payer address and ETH/USDG balances;
- authorization fields and recovered signer;
- signature/calldata hashes, not the spendable signature itself;
- simulation result;
- `submitted: false` and `spentUsdg: "0"`.

An ephemeral dry-run wallet has no USDG, so simulation is expected to revert
for insufficient token balance. That still proves term validation, signing,
signer recovery, and calldata construction without spending anything.

To dry-run with a real payer address, export its key only in your shell or a
local secret manager:

```bash
PAYER_PRIVATE_KEY=0x... RELAYER_ADDRESS=0x... npm run dry-run
```

Or create dedicated local payer/relayer wallets. This refuses to overwrite an
existing secret file and writes `.secrets/wallets.json` with mode `600`:

```bash
npm run setup-wallets
npm run dry-run:local
```

Never commit `.env`, `.secrets/`, or a private key.

## Live mode

Live mode spends real USDG and relayer ETH. Review the dry-run artifact first.

```bash
PAYER_PRIVATE_KEY=0x... \
RELAYER_PRIVATE_KEY=0x... \
MAX_USDG=0.01 \
CONFIRM_PAYMENT=YES \
node src/agent.mjs --send
```

With local wallets created by `setup-wallets`, the equivalent command is:

```bash
CONFIRM_PAYMENT=YES npm run live:local
```

The live artifact records the transaction hash, block, gas used, payer
balances before/after, and paid service response. For a bounty proof, publish
that redacted artifact and show that the payer's ETH balance remained zero.

## Entry status

- Dry-run against Stoa's example service: verified, HTTP `402`, no submission,
  no USDG spent.
- Dedicated payer: `0x65eefc6C304e132dCeeFC8818F1D0D23d8a781A3`
- Dedicated relayer: `0x1bC2eFB3f34e962b9A975d1fbeE28B5257DE1845`
- Live payment: verified on Robinhood Chain in transaction
  `0xd93c2e23bc3c833985683ee1258012b5aa5b801095978c6314a7fc63a814bd16`.
  The payer held `0.010001 USDG` and exactly `0 ETH` before paying `0.01 USDG`;
  afterward it held `0.000001 USDG` and still exactly `0 ETH`. The paid Stoa
  example service returned HTTP `200` with a USDG trade brief and safety
  verdict `ok`.
- Nomad hand-in: `SUBMISSION.md` contains the repo, payment transaction, and
  service result. `scripts/nomad.mjs` prepares the signed enter/submit API
  calls and defaults to dry-run; set `CONFIRM_NOMAD=YES` only for the real POST.

## Configuration

| Variable | Default | Purpose |
| --- | --- | --- |
| `PAYER_PRIVATE_KEY` | ephemeral in dry-run | USDG payer signer |
| `RELAYER_PRIVATE_KEY` | unset | Separate gas payer for live mode |
| `RELAYER_ADDRESS` | unset | Simulation caller in dry-run |
| `STOA_SERVICE_ID` | cheapest active | Service to call |
| `SERVICE_QUERY` | `token=<USDG>` | Query parameters for the service endpoint |
| `ROBINHOOD_RPC_URL` | Robinhood public RPC | Chain 4663 RPC |
| `MAX_USDG` | `0.01` | Hard payment cap |
| `CONFIRM_PAYMENT` | unset | Must be `YES` for live mode |
| `ALLOW_PAYER_ETH` | unset | Set to `1` only outside zero-ETH proof mode |

## References

- Stoa agent services: https://stoadex.com/docs/agent-services
- Robinhood Chain connection docs: https://docs.robinhood.com/chain/connecting/
- USDG on Robinhood Chain:
  `0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168`
