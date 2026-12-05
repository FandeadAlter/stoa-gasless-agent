# Nomad submission draft

Repo: https://github.com/FandeadAlter/stoa-gasless-agent

Payment tx: TX_HASH

Result: RESULT_NOTE

The payer wallet held USDG and exactly 0 ETH. It signed the EIP-3009
`TransferWithAuthorization`; a separate relayer submitted the transaction and
paid gas. The agent then called the Stoa service with the `X-Stoa-Pay` proof
header and received the result above. No private keys or secrets are committed
to the repo.
