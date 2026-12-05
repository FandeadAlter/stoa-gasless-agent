import { readFile } from "node:fs/promises";
import { Wallet, keccak256, toUtf8Bytes } from "ethers";

export const BOUNTY_SLUG = "pay-a-stoa-agent-service-gaslessly-with--8whb";
const API_BASE = "https://www.thenomad.website/api/bounties";

export function enterMessage(at) {
  return `Nomad bounty ${BOUNTY_SLUG}: enter at ${at}`;
}

export function submitMessage({ text, txs = [], at }) {
  const digest = keccak256(toUtf8Bytes(text));
  const txPart = txs.length ? ` with ${txs.join(",")}` : "";
  return `Nomad bounty ${BOUNTY_SLUG}: submit ${digest}${txPart} at ${at}`;
}

function parseArgs(argv) {
  const [command, ...rest] = argv;
  const args = { command, txs: [] };
  for (let i = 0; i < rest.length; i += 1) {
    if (rest[i] === "--text-file") args.textFile = rest[++i];
    else if (rest[i] === "--tx") args.txs.push(rest[++i]);
    else throw new Error(`Unknown argument: ${rest[i]}`);
  }
  return args;
}

async function payerWallet() {
  const file = new URL("../.secrets/wallets.json", import.meta.url);
  const wallets = JSON.parse(await readFile(file, "utf8"));
  if (!wallets?.payer?.privateKey) throw new Error("Missing payer key in .secrets/wallets.json");
  return new Wallet(wallets.payer.privateKey);
}

async function post(path, payload) {
  const response = await fetch(`${API_BASE}/${BOUNTY_SLUG}/${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify(payload),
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

export async function main(argv = process.argv.slice(2)) {
  const args = parseArgs(argv);
  if (!["enter", "submit"].includes(args.command)) {
    throw new Error("Usage: node scripts/nomad.mjs enter|submit [--text-file FILE] [--tx HASH]");
  }
  if (args.txs.length > 5) throw new Error("Nomad accepts at most 5 transaction hashes");
  for (const tx of args.txs) {
    if (!/^0x[0-9a-fA-F]{64}$/.test(tx)) throw new Error(`Invalid transaction hash: ${tx}`);
  }

  const wallet = await payerWallet();
  const at = Date.now();
  let text;
  let message;
  if (args.command === "enter") {
    message = enterMessage(at);
  } else {
    if (!args.textFile) throw new Error("--text-file is required for submit");
    text = (await readFile(args.textFile, "utf8")).trim();
    if (!text.trim()) throw new Error("Submission text is empty");
    if (/TX_HASH|RESULT_NOTE|TODO/.test(text)) {
      throw new Error("Submission text still contains placeholders");
    }
    message = submitMessage({ text, txs: args.txs, at });
  }

  const preview = {
    command: args.command,
    wallet: wallet.address,
    at,
    message,
    txs: args.txs,
    submitted: false,
  };
  if (process.env.CONFIRM_NOMAD !== "YES") {
    console.log(JSON.stringify(preview, null, 2));
    console.log("Dry-run only. Set CONFIRM_NOMAD=YES to sign and POST.");
    return preview;
  }

  const signature = await wallet.signMessage(message);
  const payload =
    args.command === "enter"
      ? { wallet: wallet.address, at, signature }
      : { wallet: wallet.address, text, txs: args.txs, at, signature };
  const result = await post(args.command, payload);
  console.log(JSON.stringify({ ...preview, submitted: result.ok, result }, null, 2));
  if (!result.ok) throw new Error(`Nomad ${args.command} failed with HTTP ${result.status}`);
  return result;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((error) => {
    console.error(`Error: ${error.message}`);
    process.exitCode = 1;
  });
}
