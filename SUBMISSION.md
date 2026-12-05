# Nomad submission

Repo: https://github.com/FandeadAlter/stoa-gasless-agent

Payment tx: 0xd93c2e23bc3c833985683ee1258012b5aa5b801095978c6314a7fc63a814bd16

Result: The paid Stoa example service returned HTTP 200 with a USDG trade brief. Safety verdict: ok; simulated buy and sell both succeeded, buy/sell tax 0%, round-trip -0.05%. Market context in the result: USDG price $1.00015, BTC $42,775.20, ETH $1,321.23, Fear and Greed 2 (Extreme fear).

The payer wallet held 0.010001 USDG and exactly 0 ETH before payment. It signed the EIP-3009 `TransferWithAuthorization` for 0.01 USDG; a separate relayer submitted the transaction and paid gas. After payment the payer held 0.000001 USDG and still exactly 0 ETH. The agent then called the Stoa service with the `X-Stoa-Pay` proof header and received the result above. No private keys or secrets are committed to the repo.
