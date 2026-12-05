import { mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  Contract,
  Interface,
  JsonRpcProvider,
  Signature,
  Wallet,
  formatEther,
  formatUnits,
  getAddress,
  isAddress,
  keccak256,
  parseUnits,
  verifyTypedData,
} from "ethers";

export const CHAIN_ID = 4663;
export const USDG = "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168";
export const DEFAULT_RPC_URL = "https://rpc.mainnet.chain.robinhood.com";
export const STOA_API = "https://stoadex.com/api/v1";

export const TRANSFER_TYPES = {
  TransferWithAuthorization: [
    { name: "from", type: "address" },
    { name: "to", type: "address" },
    { name: "value", type: "uint256" },
    { name: "validAfter", type: "uint256" },
    { name: "validBefore", type: "uint256" },
    { name: "nonce", type: "bytes32" },
  ],
};

const USDG_ABI = [
  "function balanceOf(address account) view returns (uint256)",
  "function transferWithAuthorization(address from,address to,uint256 value,uint256 validAfter,uint256 validBefore,bytes32 nonce,uint8 v,bytes32 r,bytes32 s)",
  "error ERC20InsufficientBalance(address sender,uint256 balance,uint256 needed)",
  "error ERC20InvalidSender(address sender)",
  "error ERC20InvalidReceiver(address receiver)",
];
const usdgInterface = new Interface(USDG_ABI);

function parseArgs(argv) {
  const args = { dryRun: true, send: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--dry-run") args.dryRun = true;
    else if (arg === "--send") {
      args.send = true;
      args.dryRun = false;
    } else if (arg === "--service-id") args.serviceId = argv[++i];
    else if (arg === "--query") args.query = argv[++i];
    else if (arg === "--out") args.out = argv[++i];
    else if (arg === "--help" || arg === "-h") args.help = true;
    else throw new Error(`Unknown argument: ${arg}`);
  }
  return args;
}

async function fetchJson(url, options = {}) {
  const response = await fetch(url, {
    ...options,
    headers: { accept: "application/json", ...(options.headers ?? {}) },
    signal: AbortSignal.timeout(20_000),
  });
  const text = await response.text();
  let body;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = { raw: text.slice(0, 2_000) };
  }
  return { status: response.status, ok: response.ok, body };
}

function sameAddress(a, b) {
  return isAddress(a) && isAddress(b) && getAddress(a) === getAddress(b);
}

export function validateTerms(callBody, { serviceId, maxAmount }) {
  const x402 =
    callBody?.x402 ??
    callBody?.accepts?.find(
      (item) => item?.scheme === "exact" && item?.network === `eip155:${CHAIN_ID}`,
    );
  if (!x402) throw new Error("Payment response has no usable x402 terms");
  if (x402.network !== `eip155:${CHAIN_ID}`) {
    throw new Error(`Unexpected network: ${x402.network}`);
  }
  if (!sameAddress(x402.asset, USDG)) {
    throw new Error(`Unexpected asset: ${x402.asset}`);
  }
  if (!isAddress(x402.payTo)) throw new Error("Invalid payTo address");

  const amount = BigInt(x402.maxAmountRequired);
  if (amount <= 0n) throw new Error("Payment amount must be positive");
  if (amount > maxAmount) {
    throw new Error(
      `Payment ${formatUnits(amount, 6)} USDG exceeds MAX_USDG ${formatUnits(maxAmount, 6)}`,
    );
  }

  const domain = x402.sign?.domain;
  const message = x402.sign?.message;
  if (
    domain?.name !== "Global Dollar" ||
    String(domain?.version) !== "1" ||
    Number(domain?.chainId) !== CHAIN_ID ||
    !sameAddress(domain?.verifyingContract, USDG)
  ) {
    throw new Error("Unexpected EIP-712 domain");
  }
  if (!message || !sameAddress(message.to, x402.payTo)) {
    throw new Error("Authorization recipient does not match payTo");
  }
  if (BigInt(message.value) !== amount) {
    throw new Error("Authorization value does not match maxAmountRequired");
  }
  if (BigInt(message.validAfter ?? 0) !== 0n) {
    throw new Error("Unexpected validAfter value");
  }
  if (!/^0x[0-9a-fA-F]{64}$/.test(message.nonce ?? "")) {
    throw new Error("Invalid authorization nonce");
  }
  if (message.nonce.toLowerCase() !== String(x402.nonce).toLowerCase()) {
    throw new Error("Authorization nonce does not match x402 nonce");
  }

  const headerTemplate = x402.header?.["X-Stoa-Pay"];
  const headerMatch = new RegExp(
    `^stoa3009:${serviceId}:([A-Za-z0-9_-]+):([0-9]+):<payer address>$`,
  ).exec(headerTemplate ?? "");
  if (!headerMatch) {
    throw new Error("Unexpected X-Stoa-Pay header template");
  }
  if (callBody.pay?.id && callBody.pay.id !== headerMatch[1]) {
    throw new Error("Payment ID does not match proof header");
  }
  if (callBody.pay?.block && String(callBody.pay.block) !== headerMatch[2]) {
    throw new Error("Payment block does not match proof header");
  }

  return {
    x402,
    amount,
    domain,
    message,
    headerTemplate,
    paymentId: headerMatch[1],
    paymentBlock: headerMatch[2],
  };
}

export function buildAuthorization({ payer, terms, nowSeconds = Math.floor(Date.now() / 1000) }) {
  return {
    from: getAddress(payer),
    to: getAddress(terms.x402.payTo),
    value: terms.amount,
    validAfter: 0n,
    validBefore: BigInt(nowSeconds + 15 * 60),
    nonce: terms.message.nonce,
  };
}

export function encodeTransferWithAuthorization(authorization, signature) {
  const sig = Signature.from(signature);
  return usdgInterface.encodeFunctionData("transferWithAuthorization", [
    authorization.from,
    authorization.to,
    authorization.value,
    authorization.validAfter,
    authorization.validBefore,
    authorization.nonce,
    sig.v,
    sig.r,
    sig.s,
  ]);
}

function walletFromEnv(name) {
  const key = process.env[name];
  if (!key) return null;
  return new Wallet(key);
}

function jsonSafe(value) {
  return JSON.parse(
    JSON.stringify(value, (_key, item) =>
      typeof item === "bigint" ? item.toString() : item,
    ),
  );
}

async function writeArtifact(path, artifact) {
  const absolute = resolve(path);
  await mkdir(dirname(absolute), { recursive: true });
  await writeFile(absolute, `${JSON.stringify(jsonSafe(artifact), null, 2)}\n`, {
    mode: 0o600,
  });
  return absolute;
}

async function getBalances(provider, usdg, payer) {
  const [eth, token] = await Promise.all([
    provider.getBalance(payer),
    usdg.balanceOf(payer),
  ]);
  return { eth, token };
}

function balanceView(balances) {
  return {
    ethWei: balances.eth.toString(),
    eth: formatEther(balances.eth),
    usdgAtomic: balances.token.toString(),
    usdg: formatUnits(balances.token, 6),
  };
}

async function simulate(usdg, authorization, signature, caller) {
  const sig = Signature.from(signature);
  try {
    await usdg.transferWithAuthorization.staticCall(
      authorization.from,
      authorization.to,
      authorization.value,
      authorization.validAfter,
      authorization.validBefore,
      authorization.nonce,
      sig.v,
      sig.r,
      sig.s,
      { from: caller },
    );
    return { ok: true, caller };
  } catch (error) {
    return {
      ok: false,
      caller,
      error: String(error?.shortMessage ?? error?.reason ?? error?.message ?? error).slice(0, 500),
    };
  }
}

export async function run(argv = process.argv.slice(2)) {
  const args = parseArgs(argv);
  if (args.help) {
    console.log("Usage: node src/agent.mjs [--dry-run|--send] [--service-id ID] [--query token=0x...] [--out FILE]");
    return null;
  }

  const maxAmount = parseUnits(process.env.MAX_USDG ?? "0.01", 6);
  const servicesResponse = await fetchJson(`${STOA_API}/services`);
  if (!servicesResponse.ok) {
    throw new Error(`Service list failed with HTTP ${servicesResponse.status}`);
  }
  const services = servicesResponse.body?.services ?? [];
  const requestedId = args.serviceId ?? process.env.STOA_SERVICE_ID;
  const service = requestedId
    ? services.find((item) => item.id === requestedId)
    : services
        .filter((item) => item.active)
        .sort((a, b) => Number(a.price) - Number(b.price))[0];
  if (!service) throw new Error("No matching active Stoa service found");

  const query = args.query ?? process.env.SERVICE_QUERY ?? `token=${USDG}`;
  const endpoint = new URL(service.endpoint);
  if (query) {
    for (const [key, value] of new URLSearchParams(query)) {
      endpoint.searchParams.set(key, value);
    }
  }

  // Step 1: call without payment. Prefer the exact x402 terms in its 402
  // response; fall back to Stoa's /call endpoint for services that only link
  // to payment terms instead of embedding them.
  const unpaidCall = await fetchJson(endpoint);
  const hasEmbeddedTerms = unpaidCall.body?.accepts?.some(
    (item) => item?.scheme === "exact" && item?.network === `eip155:${CHAIN_ID}`,
  );
  let termsBody = unpaidCall.body;
  let termsSource = "service-402";
  if (!hasEmbeddedTerms) {
    const termsResponse = await fetchJson(`${STOA_API}/services/${service.id}/call`);
    if (!termsResponse.ok) {
      throw new Error(`Payment terms failed with HTTP ${termsResponse.status}`);
    }
    termsBody = termsResponse.body;
    termsSource = "stoa-call-endpoint";
  }
  const terms = validateTerms(termsBody, {
    serviceId: service.id,
    maxAmount,
  });

  const provider = new JsonRpcProvider(process.env.ROBINHOOD_RPC_URL ?? DEFAULT_RPC_URL);
  const network = await provider.getNetwork();
  if (Number(network.chainId) !== CHAIN_ID) {
    throw new Error(`RPC chain ID ${network.chainId} does not match ${CHAIN_ID}`);
  }

  const payerWallet = walletFromEnv("PAYER_PRIVATE_KEY") ?? Wallet.createRandom();
  const payerMode = process.env.PAYER_PRIVATE_KEY ? "environment" : "ephemeral-dry-run";
  const relayerWallet = walletFromEnv("RELAYER_PRIVATE_KEY");
  const relayerAddress = relayerWallet?.address ?? process.env.RELAYER_ADDRESS ?? null;
  if (relayerAddress && !isAddress(relayerAddress)) {
    throw new Error("Invalid relayer address");
  }

  const usdg = new Contract(USDG, USDG_ABI, provider);
  const balancesBefore = await getBalances(provider, usdg, payerWallet.address);

  // Step 2: the payer signs only. Signing needs no ETH and sends no transaction.
  const authorization = buildAuthorization({ payer: payerWallet.address, terms });
  const signature = await payerWallet.signTypedData(
    terms.domain,
    TRANSFER_TYPES,
    authorization,
  );
  const recoveredSigner = verifyTypedData(
    terms.domain,
    TRANSFER_TYPES,
    authorization,
    signature,
  );
  if (!sameAddress(recoveredSigner, payerWallet.address)) {
    throw new Error("Recovered signer does not match payer");
  }
  const calldata = encodeTransferWithAuthorization(authorization, signature);
  const simulationCaller = relayerAddress ?? payerWallet.address;
  const simulation = await simulate(usdg, authorization, signature, simulationCaller);

  const artifact = {
    mode: args.send ? "live" : "dry-run",
    submitted: false,
    spentUsdg: "0",
    createdAt: new Date().toISOString(),
    chainId: CHAIN_ID,
    service: {
      id: service.id,
      name: service.name,
      endpoint: endpoint.toString(),
      listedPriceUsdg: service.price,
    },
    unpaidCall: {
      status: unpaidCall.status,
      body: unpaidCall.body,
    },
    paymentTerms: {
      source: termsSource,
      paymentId: terms.paymentId,
      paymentBlock: terms.paymentBlock,
      asset: USDG,
      payTo: terms.x402.payTo,
      amountAtomic: terms.amount.toString(),
      amountUsdg: formatUnits(terms.amount, 6),
      nonce: terms.message.nonce,
      headerTemplate: terms.headerTemplate,
    },
    payer: {
      address: payerWallet.address,
      keySource: payerMode,
      balancesBefore: balanceView(balancesBefore),
    },
    authorization: {
      ...authorization,
      value: authorization.value.toString(),
      validAfter: authorization.validAfter.toString(),
      validBefore: authorization.validBefore.toString(),
      recoveredSigner,
      // A live EIP-3009 signature is spendable by anyone who sees it.
      // Artifacts therefore contain only hashes, never the signature/calldata.
      signatureHash: keccak256(signature),
      calldataHash: keccak256(calldata),
      calldataBytes: (calldata.length - 2) / 2,
    },
    simulation,
    relayer: relayerAddress
      ? { address: getAddress(relayerAddress), separateFromPayer: !sameAddress(relayerAddress, payerWallet.address) }
      : null,
  };

  if (!args.send) {
    const out = args.out ?? "artifacts/dry-run-result.json";
    const absolute = await writeArtifact(out, artifact);
    console.log(JSON.stringify({ ...jsonSafe(artifact), artifact: absolute }, null, 2));
    return artifact;
  }

  // Live mode is intentionally harder to enter than dry-run mode.
  if (process.env.CONFIRM_PAYMENT !== "YES") {
    throw new Error("Set CONFIRM_PAYMENT=YES only after reviewing the exact payment");
  }
  if (!process.env.PAYER_PRIVATE_KEY) throw new Error("PAYER_PRIVATE_KEY is required for --send");
  if (!relayerWallet) throw new Error("RELAYER_PRIVATE_KEY is required for --send");
  if (sameAddress(relayerWallet.address, payerWallet.address)) {
    throw new Error("Relayer must be separate from payer");
  }
  if (balancesBefore.eth !== 0n && process.env.ALLOW_PAYER_ETH !== "1") {
    throw new Error("Payer holds ETH; proof mode requires exactly 0 ETH");
  }
  if (balancesBefore.token < terms.amount) {
    throw new Error("Payer USDG balance is below the service price");
  }
  if (!simulation.ok) throw new Error(`Simulation failed: ${simulation.error}`);

  const relayer = relayerWallet.connect(provider);
  const relayerEth = await provider.getBalance(relayer.address);
  if (relayerEth === 0n) throw new Error("Relayer has no ETH for gas");

  const sig = Signature.from(signature);
  const tx = await usdg.connect(relayer).transferWithAuthorization(
    authorization.from,
    authorization.to,
    authorization.value,
    authorization.validAfter,
    authorization.validBefore,
    authorization.nonce,
    sig.v,
    sig.r,
    sig.s,
  );
  const receipt = await tx.wait(1);
  artifact.submitted = true;
  artifact.spentUsdg = formatUnits(terms.amount, 6);
  artifact.transaction = {
    hash: tx.hash,
    blockNumber: receipt.blockNumber,
    gasUsed: receipt.gasUsed.toString(),
    relayer: relayer.address,
  };

  // Step 3: one payment buys one call, so do not blindly retry this request.
  const proofHeader = terms.headerTemplate.replace("<payer address>", payerWallet.address);
  const paidCall = await fetchJson(endpoint, {
    headers: { "x-stoa-pay": proofHeader },
  });
  artifact.paidCall = { status: paidCall.status, body: paidCall.body };
  artifact.payer.balancesAfter = balanceView(
    await getBalances(provider, usdg, payerWallet.address),
  );

  const out = args.out ?? "artifacts/live-result.json";
  const absolute = await writeArtifact(out, artifact);
  console.log(JSON.stringify({ ...jsonSafe(artifact), artifact: absolute }, null, 2));
  if (!paidCall.ok) {
    throw new Error(`Paid service call returned HTTP ${paidCall.status}; payment tx ${tx.hash} was not retried`);
  }
  return artifact;
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  run().catch((error) => {
    console.error(`Error: ${error.message}`);
    process.exitCode = 1;
  });
}
