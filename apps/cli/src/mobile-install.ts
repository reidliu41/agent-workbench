import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { chmod, copyFile, link, mkdir, mkdtemp, readFile, rm, unlink, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { userSystemctl } from "./service.js";

const exec = promisify(execFile);

// Pin the official https://go.dev/dl/ archives to the version in the gateway's go.mod.
const checksums: Record<string, string> = {
  "go1.27.5.linux-amd64.tar.gz": "174b28eaedab04ef98bf14ee72d24122d14f66fcde618c76028b61d9f88fff91",
  "go1.27.5.linux-arm64.tar.gz": "6646f0fca41f88090aef3ebbfc2b93a80b33c329f16f8a140302809eea0ebbdb",
};

async function compiler(dir: string, env: NodeJS.ProcessEnv, manifest: string) {
  const minimum = manifest.match(/^go (\d+\.\d+\.\d+)$/m)?.[1];
  if (!minimum) throw new Error("Missing Go version in the mobile gateway manifest.");
  const version = (go: string) => exec(go, ["env", "GOVERSION"], { cwd: dir, env, timeout: 10000 })
    .then(r => r.stdout.trim(), () => "");
  const actual = (await version("go")).match(/^go(\d+\.\d+\.\d+)$/)?.[1];
  if (actual && actual.localeCompare(minimum, "en", { numeric: true }) >= 0) return "go";

  const arch = process.arch === "x64" ? "amd64" : process.arch;
  const archive = `go${minimum}.linux-${arch}.tar.gz`;
  const expected = checksums[archive];
  const manual = `Install Go ${minimum} or newer from https://go.dev/doc/install, then retry. Workbench can run without Go.`;
  if (!expected) throw new Error(`Automatic Go setup is unavailable for this platform. ${manual}`);

  // Keep the compiler inside the private build directory. Never change the system Go or PATH.
  console.error(`Downloading Go ${minimum} for this build and verifying SHA-256...`);
  const options = { cwd: dir, env, timeout: 180000 };
  let step = "download Go with curl";
  try {
    await exec("curl", ["-q", "-fsSL", "--proto", "=https", "--proto-redir", "=https", "--retry", "2",
      "--max-time", "150", "-o", archive, `https://go.dev/dl/${archive}`], options);
    step = "verify the Go archive";
    const hash = createHash("sha256");
    for await (const chunk of createReadStream(join(dir, archive))) hash.update(chunk);
    if (hash.digest("hex") !== expected) throw new Error("SHA-256 mismatch");
    step = "extract Go with tar";
    await exec("tar", ["-xzf", archive], options);
    step = "run the temporary Go compiler";
    const go = join(dir, "go/bin/go");
    if (await version(go) !== `go${minimum}`) throw new Error("Unexpected compiler version");
    return go;
  } catch {
    throw new Error(`Could not ${step}. ${manual}`);
  }
}

async function build(dir: string) {
  const here = dirname(fileURLToPath(import.meta.url));
  const source = join(here, basename(here) === "src" ? "../mobile" : "../../apps/cli/mobile");
  for (const name of ["go.mod", "go.sum", "main.go"]) await copyFile(join(source, name), join(dir, name));
  const env: NodeJS.ProcessEnv = {
    PATH: process.env.PATH, HOME: dir, GOPATH: join(dir, "gopath"), GOCACHE: join(dir, "cache"),
    GOENV: "off", GOWORK: "off", GOTOOLCHAIN: "local", CGO_ENABLED: "0", GOMAXPROCS: "4",
    GOFLAGS: "-modcacherw -mod=readonly -buildvcs=false -trimpath -tags=ts_omit_logtail,ts_omit_webclient",
    GOPROXY: "https://proxy.golang.org", GOSUMDB: "sum.golang.org", GOTELEMETRY: "off",
  };
  for (const [key, value] of Object.entries(process.env)) {
    if (/^(https?|no)_proxy$/i.test(key)) env[key] = value;
  }
  const manifest = await readFile(join(dir, "go.mod"), "utf8");
  const go = await compiler(dir, env, manifest);
  const options = { cwd: dir, env, timeout: 600000 };
  console.error("Building the private gateway for this user. First setup may take a few minutes...");
  const version = manifest.match(/^require tailscale\.com v([\d.]+)$/m)?.[1];
  if (!version) throw new Error("Missing mobile gateway dependency version.");
  try {
    // Build downloads only selected dependencies, checked against the packaged go.sum.
    const flags = `-s -w -X tailscale.com/version.longStamp=${version}-tsnet -X tailscale.com/version.shortStamp=${version}`;
    await exec(go, ["build", "-ldflags=" + flags, "-o", "aw-tailscale", "."], options);
    await exec(go, ["mod", "verify"], options);
  } catch {
    throw new Error("Mobile gateway build failed. Check access to proxy.golang.org, Go and free disk space, then retry.");
  }
  await chmod(join(dir, "aw-tailscale"), 0o700);
}

// Publish only the executable and unit after a complete build. Never overwrite an existing installation.
export async function installGateway(binary: string, unit: string, content: string) {
  await mkdir(dirname(binary), { recursive: true, mode: 0o700 });
  const staging = await mkdtemp(join(dirname(binary), ".install-"));
  try {
    await build(staging);
    await mkdir(dirname(unit), { recursive: true, mode: 0o700 });
    await link(join(staging, "aw-tailscale"), binary);
    try {
      await writeFile(unit, content, { flag: "wx", mode: 0o600 });
      try {
        await userSystemctl(["daemon-reload"]);
      } catch (error) {
        await unlink(unit);
        throw error;
      }
    } catch (error) {
      await unlink(binary);
      throw error;
    }
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}
