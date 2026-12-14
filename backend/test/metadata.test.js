import { test } from "node:test";
import assert from "node:assert/strict";
import { Wallet, sha256, toUtf8Bytes } from "ethers";
import { validateMetadata, buildSignedMetadata, metadataMessage, MetadataError } from "../src/metadata.js";

const LOGO = "data:image/png;base64,iVBORw0KGgo=";
const good = { name: "Fair Coin", symbol: "FAIR", description: "A test", logoDataUrl: LOGO };

test("validation rejects bad symbol, bad name, oversize description and non-image logo", () => {
  assert.throws(() => validateMetadata({ ...good, symbol: "fair" }), MetadataError);
  assert.throws(() => validateMetadata({ ...good, name: "A" }), MetadataError);
  assert.throws(() => validateMetadata({ ...good, description: "x".repeat(501) }), MetadataError);
  assert.throws(() => validateMetadata({ ...good, logoDataUrl: "data:text/html;base64,PGgxPg==" }), MetadataError);
});

test("signed metadata is accepted only from the on-chain creator", async () => {
  const wallet = Wallet.createRandom();
  const sale = "0x1111111111111111111111111111111111111111";
  const clean = validateMetadata(good);
  const msg = metadataMessage({ sale, creator: wallet.address, ...clean });
  const signature = await wallet.signMessage(msg);
  const rec = buildSignedMetadata({ sale, creator: wallet.address, body: good, onchainCreator: wallet.address, signature });
  assert.equal(rec.symbol, "FAIR");
  assert.equal(rec.logoHash, sha256(toUtf8Bytes(LOGO)));

  const other = Wallet.createRandom();
  assert.throws(
    () => buildSignedMetadata({ sale, creator: other.address, body: good, onchainCreator: wallet.address, signature }),
    /on-chain creator/
  );
  assert.throws(
    () => buildSignedMetadata({ sale, creator: wallet.address, body: { ...good, name: "Evil Coin" }, onchainCreator: wallet.address, signature }),
    /signature does not match/
  );
});
