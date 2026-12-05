import { readFile } from "node:fs/promises";
import { run } from "../src/agent.mjs";

const file = new URL("../.secrets/wallets.json", import.meta.url);
const wallets = JSON.parse(await readFile(file, "utf8"));
if (!wallets?.payer?.privateKey || !wallets?.relayer?.privateKey) {
  throw new Error(".secrets/wallets.json is missing payer or relayer keys");
}

process.env.PAYER_PRIVATE_KEY = wallets.payer.privateKey;
process.env.RELAYER_PRIVATE_KEY = wallets.relayer.privateKey;
process.env.RELAYER_ADDRESS = wallets.relayer.address;

const args = process.argv.slice(2);
if (!args.includes("--send") && !args.includes("--dry-run")) args.unshift("--dry-run");
await run(args);
