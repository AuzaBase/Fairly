// Campaign metadata (name, symbol, description, logo). Stored off-chain.
// Writes must be signed by the campaign creator (EIP-191 personal_sign), and the creator must match the
// on-chain creator of the sale. Anyone can read it. This is informational, not a trust anchor.
import { verifyMessage, sha256, toUtf8Bytes } from "ethers";

const MAX_LOGO_BYTES = 150 * 1024;
const LOGO_RE = /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/=]+)$/;

export class MetadataError extends Error {
  constructor(message) {
    super(message);
    this.name = "MetadataError";
  }
}

export function metadataMessage({ sale, creator, name, symbol, description, logoHash }) {
  return [
    "Fairly campaign metadata",
    `sale: ${sale.toLowerCase()}`,
    `creator: ${creator.toLowerCase()}`,
    `name: ${name}`,
    `symbol: ${symbol}`,
    `description: ${description}`,
    `logoSha256: ${logoHash}`,
  ].join("\n");
}

export function validateMetadata(input) {
  const name = String(input.name ?? "").trim();
  const symbol = String(input.symbol ?? "").trim();
  const description = String(input.description ?? "").trim();
  if (name.length < 2 || name.length > 40) throw new MetadataError("name must be 2 to 40 characters");
  if (!/^[A-Z0-9]{2,10}$/.test(symbol)) throw new MetadataError("symbol must be 2 to 10 uppercase letters or digits");
  if (description.length > 500) throw new MetadataError("description must be at most 500 characters");
  const logo = String(input.logoDataUrl ?? "");
  const m = LOGO_RE.exec(logo);
  if (!m) throw new MetadataError("logo must be a base64 png, jpeg or webp data URL");
  const bytes = Buffer.from(m[2], "base64");
  if (bytes.length === 0 || bytes.length > MAX_LOGO_BYTES) throw new MetadataError("logo must be between 1 byte and 150 KB");
  const logoHash = sha256(toUtf8Bytes(logo));
  return { name, symbol, description, logoDataUrl: logo, logoHash };
}

/** Returns the stored record after verifying the creator's signature and the on-chain creator. */
export function buildSignedMetadata({ sale, creator, body, onchainCreator, signature }) {
  if (!onchainCreator || onchainCreator.toLowerCase() !== String(creator).toLowerCase()) {
    throw new MetadataError("creator does not match the on-chain creator of this sale");
  }
  const clean = validateMetadata(body);
  const message = metadataMessage({ sale, creator, ...clean });
  const recovered = verifyMessage(message, signature);
  if (recovered.toLowerCase() !== String(creator).toLowerCase()) {
    throw new MetadataError("signature does not match the creator");
  }
  return { ...clean, sale: sale.toLowerCase(), creator: creator.toLowerCase(), signedAt: new Date().toISOString() };
}
