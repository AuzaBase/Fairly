// Small JSON file store with atomic writes. Holds launch records and campaign metadata only.
// Not a source of truth for funds: every success state is re-verified on-chain before use.
import fs from "node:fs";
import path from "node:path";

export class JsonStore {
  constructor(file) {
    this.file = file;
    this.data = { launches: {}, metadata: {} };
    if (fs.existsSync(file)) {
      this.data = { launches: {}, metadata: {}, ...JSON.parse(fs.readFileSync(file, "utf8")) };
    }
  }

  #flush() {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2));
    fs.renameSync(tmp, this.file);
  }

  getLaunch(key) {
    return this.data.launches[key] ?? null;
  }

  setLaunch(key, record) {
    this.data.launches[key] = { ...record, updatedAt: new Date().toISOString() };
    this.#flush();
  }

  getMetadata(saleAddress) {
    return this.data.metadata[saleAddress.toLowerCase()] ?? null;
  }

  setMetadata(saleAddress, meta) {
    this.data.metadata[saleAddress.toLowerCase()] = meta;
    this.#flush();
  }
}
