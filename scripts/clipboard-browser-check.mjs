// Run with AGENT_WORKBENCH_BROWSER_CHECK via native-smoke.mjs (isolated sessions).
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { WebSocket } from "ws";
const { default: puppeteer } = await import(process.env.AGENT_WORKBENCH_PUPPETEER_MODULE || "puppeteer-core");
const { base, token, statePath } = JSON.parse(process.argv[2]);
const httpOrigin = new URL(base); httpOrigin.hostname = "workbench.test";
const sessionId = "00000000-0000-4000-8000-000000000002";
const browser = await puppeteer.launch({ executablePath: process.env.AGENT_WORKBENCH_CHROME_PATH, headless: true,
  defaultViewport: { width: 1680, height: 1050 }, args: ["--no-sandbox", "--disable-dev-shm-usage", "--no-proxy-server",
    "--host-resolver-rules=MAP workbench.test 127.0.0.1", "--disable-background-timer-throttling", "--disable-renderer-backgrounding"] });
const page = await browser.newPage(); page.setDefaultTimeout(10000);
const errors = [];
page.on("pageerror", (error) => errors.push(error.message));
const socket = new WebSocket(`${base.replace("http", "ws")}/ws?token=${token}`);
await new Promise((resolve, reject) => { socket.once("open", resolve); socket.once("error", reject); });
const response = await fetch(`${base}/api/tasks?token=${token}`);
const task = (await response.json()).find((task) => task.agentSessionId === sessionId);
assert.ok(task);
const events = async () => (await readFile(`${statePath}.log`, "utf8")).trim().split("\n").filter(Boolean).map(JSON.parse);
const startsBefore = (await events()).filter((event) => event.kind === "tty.start").length;
const nativeBefore = await readFile(statePath, "utf8");
let phase = "open terminal";
const send = (data, channel = "terminal") => socket.send(JSON.stringify({ type: `${channel}.input`, taskId: task.id, data }));
async function nativeCopy(text, st = false) {
  send(`AW_CLIPBOARD${st ? "_ST" : ""} c;${Buffer.from(text).toString("base64")}\r`);
}
async function textToPaste(expected) {
  // Read through a real paste event rather than trusting the success message.
  await page.evaluate(() => {
    const input = document.createElement("textarea"); input.id = "clipboard-test-paste";
    Object.assign(input.style, { position: "fixed", top: "5px", left: "5px", zIndex: "99999" });
    document.body.append(input); input.focus();
  });
  await page.keyboard.down("Control"); await page.keyboard.press("KeyV"); await page.keyboard.up("Control");
  await page.waitForFunction((text) => document.querySelector("#clipboard-test-paste")?.value === text, {}, expected);
  await page.evaluate(() => document.querySelector("#clipboard-test-paste").remove());
}
async function dismiss() {
  const button = await page.$('[aria-label="Dismiss clipboard notice"]'); if (button) await button.click();
}
async function waitForCopy(text, scope = "") {
  const selector = `${scope} .terminal-copy-notice`.trim();
  await page.waitForFunction((text) => window.__lastCopied === text || document.querySelector('.terminal-copy-notice textarea'), {}, text);
  if (await page.$(`${selector} textarea`)) await page.click(`${selector}-actions button`);
  await page.waitForFunction((text) => window.__lastCopied === text, {}, text);
  await page.waitForSelector(selector, { hidden: true });
}
try {
  await page.evaluateOnNewDocument(() => {
    window.__copyOriginal = document.execCommand.bind(document);
    window.__copies = [];
    window.__copyTracked = (command, ...args) => {
      if (command === "copy") window.__copies.push(document.activeElement?.value);
      const result = window.__copyOriginal(command, ...args);
      if (command === "copy" && result) window.__lastCopied = document.activeElement?.value;
      return result;
    };
    document.execCommand = window.__copyTracked;
    if (navigator.clipboard?.writeText) {
      const writeText = navigator.clipboard.writeText.bind(navigator.clipboard);
      navigator.clipboard.writeText = async (text) => { await writeText(text); window.__lastCopied = text; };
    }
  });
  // A normal HTTP hostname, locally resolved, has the same clipboard restrictions
  // as the user's LAN IP. Loopback URLs would incorrectly count as secure.
  await page.goto(`${httpOrigin}?token=${token}&backend=codex&session=${sessionId}`, { waitUntil: "networkidle0" });
  assert.equal(await page.evaluate(() => isSecureContext), false);
  assert.equal(await page.evaluate(() => navigator.clipboard), undefined);
  await page.waitForFunction((id) => document.querySelector(".native-session-heading code")?.textContent === id, {}, sessionId);
  await page.waitForFunction((id) => document.querySelector(".native-session-output .xterm-rows")?.textContent.includes(`SESSION ${id}`), {}, sessionId);
  phase = "keyboard copy of an xterm selection";
  const line = await page.$(".native-session-output .xterm-rows > div:first-child");
  const lineBounds = await line.boundingBox();
  await page.mouse.click(lineBounds.x + 12, lineBounds.y + lineBounds.height / 2, { clickCount: 2 });
  await waitForCopy("SESSION");
  await textToPaste("SESSION");
  await page.focus('.native-session-output .xterm-helper-textarea');
  await page.keyboard.down("Control"); await page.keyboard.down("Shift"); await page.keyboard.press("KeyC");
  await page.keyboard.up("Shift"); await page.keyboard.up("Control");
  await waitForCopy("SESSION");
  await textToPaste("SESSION"); await dismiss();
  assert.equal((await events()).some((event) => event.kind === "tty.input" && event.data.includes("\x03")), false, "copying a selection must not interrupt the CLI");
  await page.click(".native-session-output .xterm-screen");
  phase = "native host copy must reach the browser clipboard";
  const nativeText = "New native selection — sample text copied in the browser, not the server desktop.";
  send(`AW_NATIVE_COPY c;${Buffer.from(nativeText).toString("base64")}\r`);
  await waitForCopy(nativeText);
  await textToPaste(nativeText); await dismiss();
  assert.equal((await events()).filter((event) => event.kind === "native.copy").at(-1).forwarded, true);

  phase = "OSC 52 streaming, Unicode and actual paste";
  const first = "\n  Clipboard test 中文 🧪\nSecond line with spaces.  \n";
  await nativeCopy(first);
  await waitForCopy(first);
  assert.equal((await page.evaluate(() => window.__copies)).at(-1), first);
  await textToPaste(first); await dismiss();

  phase = "second copy replaces the old clipboard, ST terminator";
  const second = "New clipboard content, not the previous answer.";
  await page.click(".native-session-output .xterm-screen"); await nativeCopy(second, true);
  await waitForCopy(second);
  await textToPaste(second); await dismiss();

  phase = "blocked copy must not report success; click retries the exact text";
  await page.evaluate(() => { document.execCommand = () => false; });
  await page.click(".native-session-output .xterm-screen"); await nativeCopy(first);
  await page.waitForSelector('.terminal-copy-notice textarea');
  assert.ok((await page.$eval('.terminal-copy-notice [role="status"]', (el) => el.textContent)).includes("blocked"));
  assert.equal(await page.$eval('[aria-label="Text to copy"]', (el) => el.value), first);
  await page.evaluate(() => { document.execCommand = window.__copyTracked; });
  await page.click('.terminal-copy-notice-actions button');
  await waitForCopy(first);
  await textToPaste(first); await dismiss();

  phase = "unsupported clipboard reads and malformed payloads";
  const attempts = await page.evaluate(() => window.__copies.length);
  for (const payload of ["c;?", "c;!bad-base64!", "c;/w==", "bad;YWJj"]) {
    send(`AW_CLIPBOARD ${payload}\r`);
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  await new Promise((resolve) => setTimeout(resolve, 200));
  assert.equal(await page.$('.terminal-copy-notice'), null);
  assert.equal(await page.evaluate(() => window.__copies.length), attempts);
  assert.equal((await events()).some((event) => event.kind === "tty.input" && /^\x1b\]52;/.test(event.data)), false, "never send local clipboard data to a process");

  phase = "secure-context Clipboard API and real paste";
  await browser.defaultBrowserContext().overridePermissions(base, ["clipboard-read", "clipboard-write", "clipboard-sanitized-write"]);
  await page.goto(`${base}/?token=${token}&backend=codex&session=${sessionId}`, { waitUntil: "networkidle0" });
  assert.equal(await page.evaluate(() => isSecureContext), true);
  await page.waitForSelector(".native-session-output .xterm-screen");
  await page.click(".native-session-output .xterm-screen"); await nativeCopy(first);
  await waitForCopy(first);
  assert.equal(await page.evaluate(() => window.__copies.length), 0, "the Clipboard API should bypass the legacy fallback");
  await textToPaste(first); await dismiss();

  phase = "background mirrored tab cannot replace clipboard";
  const foreground = await browser.newPage(); await foreground.goto("about:blank"); await foreground.bringToFront();
  assert.equal(await page.evaluate(() => document.hasFocus()), false);
  await nativeCopy(second);
  await page.waitForFunction(() => document.querySelector('.terminal-copy-notice [role="status"]')?.textContent === "Text is ready to copy.", { polling: 100 });
  await page.bringToFront(); await textToPaste(first); await dismiss(); await foreground.close();

  phase = "reload does not replay an old clipboard write";
  await page.reload({ waitUntil: "networkidle0" });
  await page.waitForFunction((id) => document.querySelector(".native-session-output .xterm-rows")?.textContent.includes(`SESSION ${id}`), {}, sessionId);
  assert.equal(await page.$('.terminal-copy-notice'), null);

  phase = "Shell OSC 52 uses the same clipboard bridge";
  await page.click('[aria-label="Toggle shell"]');
  await page.waitForFunction(() => document.querySelector('.native-shell-controls .terminal-status')?.textContent === "running");
  await page.click(".native-project-shell .xterm-screen");
  send(`printf '\\033]52;c;${Buffer.from(second).toString("base64")}\\007'\r`, "shell");
  await waitForCopy(second, ".native-project-shell");
  await textToPaste(second);
  assert.equal((await events()).filter((event) => event.kind === "tty.start").length, startsBefore);
  assert.equal(await readFile(statePath, "utf8"), nativeBefore);
  assert.deepEqual(errors, []);
  console.log("Terminal clipboard regression passed: native host-copy forwarding, streamed OSC 52, BEL/ST, UTF-8, exact real paste, silent success, new copies replace old text, HTTP fallback, blocked-copy retry, background mirrors, no clipboard reads, no replay on reload, Shell support and preserved sessions.");
} catch (error) {
  console.error(`Clipboard check failed during: ${phase}`);
  console.error(error);
  await page.bringToFront();
  await page.screenshot({ path: "/tmp/aw-clipboard-failure.png", fullPage: true });
  throw error;
} finally { socket.close(); await browser.close(); }
