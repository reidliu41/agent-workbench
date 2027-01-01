import { spawn } from "node:child_process";
import { closeSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import type { Browser, Page } from "playwright-core";
import type { Command } from "commander";
import { childEnvironment, CaptureStore, captureScope } from "@agent-workbench/core";
import type { CaptureKind, CaptureScope } from "@agent-workbench/protocol";

type Options = { selector?: string; wait: string; seconds?: string; click?: string; hover?: string };
function number(value: string, min: number, max: number) {
  if (!/^\d+$/.test(value) || +value < min || +value > max) throw new Error("Expected an integer between " + min + " and " + max + ".");
  return +value;
}
function local(value: string, socket = false) {
  if (!URL.canParse(value)) return false;
  const url = new URL(value);
  return (socket ? ["ws:", "wss:"] : ["http:", "https:"]).includes(url.protocol)
    && !url.username && !url.password && ["127.0.0.1", "[::1]", "localhost"].includes(url.hostname);
}

async function installBrowser() {
  const cli = join(dirname(fileURLToPath(import.meta.resolve("playwright-core/package.json"))), "cli.js");
  const env = childEnvironment();
  // The same portable Linux x64 archives work on Focal with its browser libraries.
  if (process.platform === "linux" && process.arch === "x64" && !env.PLAYWRIGHT_HOST_PLATFORM_OVERRIDE) {
    const release = readFileSync("/etc/os-release", "utf8");
    if (/^ID=ubuntu$/m.test(release) && /^VERSION_ID="20\.04"$/m.test(release)) env.PLAYWRIGHT_HOST_PLATFORM_OVERRIDE = "ubuntu22.04-x64";
  }
  await new Promise<void>((resolve, reject) => {
    const child = spawn(process.execPath, [cli, "install", "chromium", "--only-shell", "--no-remove", "--no-progress"],
      { env, stdio: ["ignore", process.stderr, process.stderr], timeout: 240_000 });
    child.once("error", reject);
    child.once("close", code => code === 0 ? resolve() : reject(new Error("Browser download failed. Retry aw capture install, or set AGENT_WORKBENCH_CHROME_PATH for screenshots.")));
  });
}

async function openBrowser() {
  const { chromium } = await import("playwright-core");
  const executablePath = process.env.AGENT_WORKBENCH_CHROME_PATH;
  const launch = () => chromium.launch({ executablePath, env: childEnvironment(), args: [
    "--no-proxy-server", "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1, EXCLUDE [::1], EXCLUDE ::1",
  ], timeout: 20_000 });
  try { return await launch(); }
  catch (error) {
    if (executablePath || !/Executable doesn't exist/i.test(String(error))) throw error;
    await installBrowser();
    return launch();
  }
}

// Generate PNGs and small previews in a clean page, never inside the target's JS context.
async function images(browser: Browser, sources: Buffer[], output: string | undefined, preview: string) {
  const page = await browser.newPage();
  const dimensions = await page.evaluate(async inputs => {
    const images = await Promise.all(inputs.map(async src => {
      const image = new Image();
      image.src = "data:image/png;base64," + src;
      await image.decode();
      return image;
    }));
    const canvas = document.createElement("canvas");
    const pair = images.length === 2, gutter = pair ? 4 : 0;
    canvas.width = images.reduce((width, image) => width + image.width, gutter);
    canvas.height = Math.max(...images.map(image => image.height));
    const context = canvas.getContext("2d")!;
    context.fillStyle = "#182123";
    context.fillRect(0, 0, canvas.width, canvas.height);
    let x = 0;
    for (const image of images) { context.drawImage(image, x, 0); x += image.width + gutter; }
    document.body.style.margin = "0";
    document.body.appendChild(canvas);
    return { width: canvas.width, height: canvas.height };
  }, sources.map(bytes => bytes.toString("base64")));
  const canvas = page.locator("canvas");
  if (output) await canvas.screenshot({ path: output });
  await canvas.evaluate(el => { el.style.width = "320px"; });
  await canvas.screenshot({ path: preview });
  return dimensions;
}

async function render(store: CaptureStore, scope: CaptureScope, kind: CaptureKind, inputs: string[], options: Options) {
  const settings = store.settings;
  if (!settings.enabled) throw new Error("Capture is disabled in Workbench Settings.");
  const record = kind === "recording";
  const seconds = options.seconds ? number(options.seconds, 1, 120) : settings.seconds;
  const wait = number(options.wait, 0, 30_000);
  if (kind !== "comparison" && !local(inputs[0]!)) throw new Error("Capture requires a local HTTP(S) page on localhost, 127.0.0.1 or [::1].");
  return store.create(scope, kind, async (output, preview) => {
    const originals = kind === "comparison" ? inputs.map(id => {
      const item = store.get(id, scope);
      if (item.kind !== "screenshot") throw new Error("Compare two screenshots from this session.");
      const { fd } = store.open(item);
      try { return readFileSync(fd); } finally { closeSync(fd); }
    }) : [];
    const browser = await openBrowser();
    try {
      if (originals.length) return await images(browser, originals, output, preview);
      const viewport = record ? { width: settings.videoHeight * 16 / 9, height: settings.videoHeight } : { width: 1440, height: 900 };
      const context = await browser.newContext({ viewport, deviceScaleFactor: record ? 1 : settings.scale,
        acceptDownloads: false, serviceWorkers: "block" });
      await context.route("**/*", route => local(route.request().url()) ? route.continue() : route.abort());
      await context.routeWebSocket("**/*", route => {
        if (local(route.url(), true)) route.connectToServer();
        else void route.close();
      });
      const page = await context.newPage();
      page.setDefaultTimeout(12_000);
      const result = await page.goto(inputs[0]!, { waitUntil: "load" }).catch(error => {
        // A navigation error can include a private query string in its call log.
        const reason = /net::(ERR_[A-Z_]+)/.exec(String(error))?.[1] ?? "check the local server and port";
        throw new Error("Unable to open the local preview (" + reason + ").");
      });
      if (!result?.ok() || !local(page.url())) throw new Error("The local preview did not load successfully.");
      if (options.selector) await page.locator(options.selector).waitFor({ state: "visible" });
      if (record) {
        const start = () => page.screencast.start({ path: output, size: viewport, fps: settings.fps, quality: 95 });
        try { await start(); } catch (error) {
          if (!/ffmpeg/i.test(String(error))) throw error;
          await installBrowser();
          await start();
        }
      }
      const started = Date.now();
      try {
        await interact(page, options);
        await page.waitForTimeout(record ? Math.max(0, seconds * 1000 - (Date.now() - started)) : wait);
      } finally { if (record) await page.screencast.stop(); }
      const target = options.selector ? page.locator(options.selector) : page;
      if (options.selector) {
        const box = await page.locator(options.selector).boundingBox();
        if (!box || box.width > 3840 || box.height > 4096 || box.width * box.height > 6_000_000) throw new Error("Select a smaller visible region.");
      }
      const png = await target.screenshot({ type: "png", path: record ? undefined : output });
      const dimensions = await images(browser, [png], undefined, preview);
      return record ? viewport : dimensions;
    } finally { await browser.close(); }
  });
}
async function interact(page: Page, options: Options) {
  if (options.click) await page.locator(options.click).click();
  if (options.hover) await page.locator(options.hover).hover();
}

export function registerCapture(program: Command) {
  const group = program.command("capture").description("Capture a local web preview in the current AW session.")
    .option("--backend <name>", "Agent outside AW (codex, claude, opencode, local)")
    .option("--session <id>", "Session outside AW");
  function scope() {
    const { backend, session } = group.opts();
    const env = process.env;
    // A shared Codex daemon spawns tools independently of the AW terminal.
    // Its thread ID still identifies the native session.
    const nativeThread = env.CODEX_THREAD_ID;
    const codex = nativeThread && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(nativeThread);
    const owner = env.AGENT_WORKBENCH_CAPTURE_BACKEND;
    if ((owner || codex) && (backend || session)) throw new Error("This terminal already belongs to an AW session.");
    if (!!backend !== !!session) throw new Error("Specify --backend and --session together.");
    if (!owner && codex) return captureScope("codex", nativeThread);
    return captureScope(owner || backend || "local", (owner ? env.AGENT_WORKBENCH_AGENT_SESSION_ID || env.AGENT_WORKBENCH_SESSION_ID : session || "manual") ?? "");
  }
  async function run(action: (store: CaptureStore) => unknown) {
    const store = new CaptureStore();
    try { console.log(JSON.stringify(await action(store), null, 2)); } finally { store.close(); }
  }
  group.command("install").description("Prepare the private browser and recorder on demand.").action(installBrowser);
  for (const kind of ["screenshot", "recording"] as const) {
    const cmd = group.command(kind === "recording" ? "record" : kind).argument("<url>").description(kind === "recording" ? "Record a local page to WebM." : "Save a lossless PNG.")
      .option("--click <selector>", "Click a visible element once")
      .option("--hover <selector>", "Hover over a visible element");
    if (kind === "recording") cmd.option("--seconds <seconds>", "Record 1–120 seconds");
    else cmd.option("--selector <selector>", "Capture only a visible region").option("--wait <ms>", "Wait after loading or interacting", "350");
    cmd.action((url, opts) => run(store => render(store, scope(), kind, [url], { wait: "0", ...opts })));
  }
  group.command("compare <before> <after>").description("Place two screenshot IDs side by side, before on the left.")
    .action((before, after) => run(store => render(store, scope(), "comparison", [before, after], { wait: "0" })));
  group.command("list").option("--offset <count>", "Skip the first N items", "0").description("List the current session's captures.")
    .action(opts => run(store => store.list(scope(), {}, number(opts.offset, 0, 1_000_000))));
  group.command("storage").description("Show the local storage limit and usage.").action(() => run(store => store.summary()));
  group.command("delete <id>").option("--yes", "Confirm deletion").description("Delete an unpinned capture in the current session.")
    .action((id, opts) => run(store => {
      if (!opts.yes) throw new Error("Review the ID and repeat with --yes.");
      store.delete(id, scope());
      return { deleted: id };
    }));
  group.command("clean").requiredOption("--older-than <age>", "Age in days, e.g. 30d").option("--dry-run", "Preview only")
    .option("--all", "Include every session outside AW").option("--yes", "Confirm deletion").description("Preview or remove old unpinned captures.")
    .action(opts => run(async store => {
      const owner = scope();
      if (opts.all && (process.env.AGENT_WORKBENCH_CAPTURE_BACKEND || process.env.CODEX_THREAD_ID)) throw new Error("Use Settings to clean all sessions.");
      const target = opts.all ? undefined : owner;
      const days = number(/^(\d+)d$/.exec(opts.olderThan)?.[1] ?? "", 1, 36500);
      const filter = { before: Date.now() - days * 86_400_000 };
      const plan = await store.cleanup(target, filter);
      const dryRun = !!opts.dryRun || !opts.yes;
      if (!dryRun) await store.cleanup(target, filter, plan.revision);
      return { ...plan, dryRun };
    }));
}
