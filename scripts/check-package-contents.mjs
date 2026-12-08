import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const manifest = JSON.parse(await readFile(resolve(root, "package.json"), "utf8"));
const approved = new Set(["package.json", ...manifest.files.filter((path) => !path.includes("*"))]);
const npm = process.env.npm_execpath;
if (!npm) throw new Error("Run this check with npm run check:package.");

// npm always includes README/LICENSE variants, even when files is an allowlist.
// Inspect its actual result so a private variant cannot bypass that allowlist.
// --ignore-scripts prevents this prepack check from recursively invoking itself.
const { stdout } = await promisify(execFile)(process.execPath, [npm, "pack", "--dry-run", "--json", "--ignore-scripts"], {
  cwd: root,
  maxBuffer: 1024 * 1024,
});
if (!stdout.trim()) throw new Error("npm pack did not return a file manifest. Packaging was stopped.");
const [pack] = JSON.parse(stdout);
const generatedAsset = /^apps\/web\/dist\/assets\/[A-Za-z][A-Za-z0-9_-]*-[A-Za-z0-9_-]{8}\.(?:js|css)$/;
const unexpected = pack.files.filter(({ path }) => !approved.has(path) && !generatedAsset.test(path));
const missing = [...approved].filter((path) => !pack.files.some((file) => file.path === path));
if (unexpected.length || missing.length) {
  throw new Error([
    "Package contents differ from the approved public file list. No package was published.",
    ...unexpected.map(({ path }) => `Unexpected file: ${path}`),
    ...missing.map((path) => `Missing release file: ${path}`),
  ].join("\n"));
}
console.log(`Package contents verified: ${pack.files.length} public files.`);
