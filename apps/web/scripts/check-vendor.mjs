import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const vendorDir = path.resolve(import.meta.dirname, "../vendor");
const manifestPath = path.join(vendorDir, "MANIFEST.json");
const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));

const present = new Set(fs.readdirSync(vendorDir).filter((file) => file.endsWith(".tgz")));
let verified = 0;

for (const entry of manifest.packages) {
  if (!present.has(entry.filename)) continue;
  const fullPath = path.join(vendorDir, entry.filename);
  const bytes = fs.readFileSync(fullPath);
  const sha256 = crypto.createHash("sha256").update(bytes).digest("hex");
  if (sha256 !== entry.sha256) {
    console.error(
      `SHA-256 mismatch for ${entry.filename}: got ${sha256}, expected ${entry.sha256}`,
    );
    process.exit(1);
  }
  present.delete(entry.filename);
  verified += 1;
}

if (present.size > 0) {
  console.error(`Unlisted vendor tarballs: ${[...present].join(", ")}`);
  process.exit(1);
}

if (verified < 13) {
  console.error(`Expected at least 13 verified @madronis vendor tarballs, got ${verified}`);
  process.exit(1);
}

console.log(`check:vendor OK (${verified} @madronis tarballs verified against MANIFEST.json)`);
