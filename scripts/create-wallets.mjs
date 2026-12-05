import { chmod, mkdir, writeFile } from "node:fs/promises";
import { Wallet } from "ethers";

const directory = new URL("../.secrets/", import.meta.url);
const file = new URL("wallets.json", directory);
await mkdir(directory, { recursive: true, mode: 0o700 });

const payer = Wallet.createRandom();
const relayer = Wallet.createRandom();
const wallets = {
  createdAt: new Date().toISOString(),
  chainId: 4663,
  payer: { address: payer.address, privateKey: payer.privateKey },
  relayer: { address: relayer.address, privateKey: relayer.privateKey },
};

try {
  await writeFile(file, `${JSON.stringify(wallets, null, 2)}\n`, {
    encoding: "utf8",
    mode: 0o600,
    flag: "wx",
  });
} catch (error) {
  if (error.code === "EEXIST") {
    throw new Error(".secrets/wallets.json already exists; refusing to overwrite it");
  }
  throw error;
}
await chmod(file, 0o600);

console.log(JSON.stringify({
  payer: payer.address,
  relayer: relayer.address,
  secretFile: ".secrets/wallets.json",
}, null, 2));
