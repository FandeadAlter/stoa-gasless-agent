import assert from "node:assert/strict";
import test from "node:test";
import { Wallet, parseUnits } from "ethers";
import {
  TRANSFER_TYPES,
  USDG,
  buildAuthorization,
  encodeTransferWithAuthorization,
  validateTerms,
} from "../src/agent.mjs";

const seller = "0x198c5C93259BEacd55862B8bEA0474a78441f995";
const nonce = `0x${"11".repeat(32)}`;

function fixture() {
  return {
    pay: { id: "payment123", block: 123456 },
    x402: {
      network: "eip155:4663",
      asset: USDG,
      payTo: seller,
      maxAmountRequired: "10000",
      nonce,
      sign: {
        domain: {
          name: "Global Dollar",
          version: "1",
          chainId: 4663,
          verifyingContract: USDG,
        },
        message: {
          from: "",
          to: seller,
          value: "10000",
          validAfter: "0",
          validBefore: "",
          nonce,
        },
      },
      header: { "X-Stoa-Pay": "stoa3009:service123:payment123:123456:<payer address>" },
    },
  };
}

test("validates Stoa x402 terms and enforces the spend cap", () => {
  const terms = validateTerms(fixture(), {
    serviceId: "service123",
    maxAmount: parseUnits("0.01", 6),
  });
  assert.equal(terms.amount, 10000n);
  assert.throws(
    () =>
      validateTerms(fixture(), {
        serviceId: "service123",
        maxAmount: parseUnits("0.001", 6),
      }),
    /exceeds MAX_USDG/,
  );
});

test("builds a short-lived authorization and encodes transferWithAuthorization", async () => {
  const payer = Wallet.createRandom();
  const terms = validateTerms(fixture(), {
    serviceId: "service123",
    maxAmount: parseUnits("0.01", 6),
  });
  const authorization = buildAuthorization({
    payer: payer.address,
    terms,
    nowSeconds: 1_800_000_000,
  });
  assert.equal(authorization.validBefore, 1_800_000_900n);

  const signature = await payer.signTypedData(
    terms.domain,
    TRANSFER_TYPES,
    authorization,
  );
  const calldata = encodeTransferWithAuthorization(authorization, signature);
  assert.match(calldata, /^0x[0-9a-f]+$/i);
  assert.equal((calldata.length - 2) / 2, 292);
});

test("accepts x402 terms embedded in a service 402 response", () => {
  const body = fixture();
  const embedded = {
    accepts: [{ scheme: "exact", ...body.x402 }],
  };
  const terms = validateTerms(embedded, {
    serviceId: "service123",
    maxAmount: parseUnits("0.01", 6),
  });
  assert.equal(terms.paymentId, "payment123");
  assert.equal(terms.paymentBlock, "123456");
});

test("rejects terms for another asset", () => {
  const body = fixture();
  body.x402.asset = seller;
  assert.throws(
    () =>
      validateTerms(body, {
        serviceId: "service123",
        maxAmount: parseUnits("0.01", 6),
      }),
    /Unexpected asset/,
  );
});
