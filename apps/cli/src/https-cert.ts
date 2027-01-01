import { childEnvironment } from "@agent-workbench/core";
import { execFile } from "node:child_process";
import { createPrivateKey, randomBytes, X509Certificate } from "node:crypto";
import { lstat, mkdtemp, rename, rm, unlink, writeFile } from "node:fs/promises";
import { isIPv4 } from "node:net";
import { homedir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { readOwned } from "./service.js";

const exec = promisify(execFile);
export const directory = join(homedir(), ".local/state/aw-https");
const authority = join(directory, "authority");
const certificate = join(authority, "aw-root-ca.crt");
const key = join(authority, "aw-root-ca.key");
const day = 86_400_000;
const newKey = ["-config", "request.cnf", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:P-256", "-nodes", "-sha256"];
// OpenSSL 1.1.1 appends -addext to any system defaults. Duplicate CA
// constraints make the certificate unusable, so supply a complete profile.
const requestConfig = `[req]
distinguished_name=dn
[dn]
[root]
basicConstraints=critical,CA:TRUE,pathlen:0
keyUsage=critical,keyCertSign,cRLSign
extendedKeyUsage=serverAuth
subjectKeyIdentifier=hash
`;

export async function privateDirectory(path = directory) {
  const info = await lstat(path).catch(error => {
    if (error.code !== "ENOENT") throw error;
    return undefined;
  });
  if (!info) return false;
  if (!info.isDirectory() || info.uid !== process.getuid?.() || (info.mode & 0o077)) {
    throw new Error("Expected a private HTTPS directory owned by this user. Check " + path);
  }
  return true;
}

async function openssl(cwd: string, args: string[]) {
  try {
    return (await exec("openssl", args, { env: childEnvironment(), cwd, timeout: 15_000 })).stdout;
  } catch {
    throw new Error("Could not issue a local certificate. Check that OpenSSL 1.1.1 or newer is installed and the HTTPS state directory is writable.");
  }
}

function verifyRoot(pem: string) {
  const ca = new X509Certificate(pem);
  if (!ca.ca || !ca.verify(ca.publicKey) || pem.trim() !== ca.toString().trim()) throw new Error("Invalid Workbench LAN CA certificate.");
  return ca;
}

async function verifyKey(ca: X509Certificate, file: string) {
  const secret = await readOwned(file, true);
  if (!secret || !ca.checkPrivateKey(createPrivateKey(secret))) throw new Error("The saved HTTPS CA key is missing or does not match. Restore the original key.");
  if (Date.parse(ca.validTo) < Date.now() + 90 * day) throw new Error("The local HTTPS CA is near expiry. Set up a new CA before issuing certificates.");
}

// Publish the pair together. Never silently replace a root already trusted by a client.
export async function ensureAuthority() {
  if (!await privateDirectory(authority)) {
    const work = await mkdtemp(join(directory, "root-"));
    try {
      await writeFile(join(work, "request.cnf"), requestConfig);
      const pem = await openssl(work, ["req", "-x509", ...newKey, "-keyout", "aw-root-ca.key",
        "-days", "3650", "-subj", "/CN=Agent Workbench LAN CA", "-extensions", "root"]);
      await unlink(join(work, "request.cnf"));
      await verifyKey(verifyRoot(pem), join(work, "aw-root-ca.key"));
      await writeFile(join(work, "aw-root-ca.crt"), pem, { mode: 0o600 });
      await rename(work, authority);
    } finally {
      await rm(work, { recursive: true, force: true });
    }
  }
  const ca = await publicCA();
  await verifyKey(ca, key);
  return ca;
}

export async function publicCA() {
  if (!await privateDirectory() || !await privateDirectory(authority)) throw new Error("No local CA yet. Run aw https on first.");
  const pem = await readOwned(certificate, true);
  if (!pem) throw new Error("Missing public HTTPS CA certificate. Restore the original certificate.");
  return verifyRoot(pem);
}

export async function showCA(ca: X509Certificate, out?: string) {
  if (out) await writeFile(out, ca.toString(), { flag: "wx", mode: 0o600 });
  console.log("Public CA: " + (out || certificate));
  console.log("SHA-256: " + ca.fingerprint256);
  console.log("Once per client, transfer only the .crt securely, verify the fingerprint and trust it for SSL. Never share the .key file.");
}

// Each listener gets a short-lived IP certificate. Keep the leaf key only in
// memory after issuance. No public CA, network lookup or client-side renewal.
export async function issueCertificate(address: string, ca: X509Certificate) {
  if (!isIPv4(address)) throw new Error("Expected an IPv4 address.");
  await privateDirectory();
  await privateDirectory(authority);
  await verifyKey(ca, key);
  const work = await mkdtemp(join(directory, "leaf-"));
  try {
    await writeFile(join(work, "request.cnf"), requestConfig);
    await openssl(work, ["req", "-new", ...newKey, "-keyout", "server.key", "-out", "server.csr", "-subj", "/CN=Agent Workbench LAN"]);
    await writeFile(join(work, "extensions"), [
      "basicConstraints=critical,CA:FALSE", "keyUsage=critical,digitalSignature",
      "extendedKeyUsage=serverAuth", "subjectKeyIdentifier=hash", "authorityKeyIdentifier=keyid:always", "subjectAltName=IP:" + address, "",
    ].join("\n"));
    const cert = await openssl(work, ["x509", "-req", "-in", "server.csr", "-CA", certificate, "-CAkey", key,
      "-set_serial", "0x" + randomBytes(16).toString("hex"), "-sha256", "-days", "90", "-extfile", "extensions"]);
    const leaf = new X509Certificate(cert);
    if (!leaf.checkIP(address) || !leaf.verify(ca.publicKey)) throw new Error("The local HTTPS certificate could not be verified.");
    return { cert, key: await readOwned(join(work, "server.key"), true) };
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}
