// Run through native-smoke.mjs with isolated CLI fixtures, project and store.
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { dirname, join, sep } from "node:path";
const { default: puppeteer } = await import(process.env.AGENT_WORKBENCH_PUPPETEER_MODULE || "puppeteer-core");
const { base, token, project } = JSON.parse(process.argv[2]);
const session = "00000000-0000-4000-8000-000000000004";
const link = base + "/?backend=codex&token=" + encodeURIComponent(token);
const browser = await puppeteer.launch({ executablePath: process.env.AGENT_WORKBENCH_CHROME_PATH,
  headless: true, args: ["--no-sandbox", "--disable-dev-shm-usage"] });
const errors = [];
async function newPage() {
  const page = await browser.newPage();
  page.setDefaultTimeout(7000);
  page.on("pageerror", e => errors.push(e.message));
  // Check actual PTY dimensions reported by the gateway, not just painted CSS.
  const client = await page.createCDPSession();
  await client.send("Network.enable");
  const sizes = [];
  client.on("Network.webSocketFrameReceived", ({ response }) => {
    const { type, terminal } = JSON.parse(response.payloadData);
    if (terminal) sizes.push([type, terminal.cols, terminal.rows, !!terminal.mirror]);
  });
  return { page, client, sizes };
}
const { page: phone, client, sizes } = await newPage();
const { page: desktop, sizes: desktopSizes } = await newPage();
const keys = [];
client.on("Network.webSocketFrameSent", ({ response }) => {
  const { type, data } = JSON.parse(response.payloadData);
  if (type === "terminal.input" || type === "shell.input") keys.push([type, data]);
});
async function waitForKeys(count) {
  for (let i = 0; i < 60 && keys.length < count; i++) await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(keys.length, count);
}
const viewport = (width, height) => phone.setViewport({ width, height, isMobile: true, hasTouch: true, deviceScaleFactor: 1 });
const visible = (page, selector) => page.waitForSelector(selector, { visible: true });
const running = ".native-session-controls .terminal-status.running";
const shellRunning = ".native-shell-controls .terminal-status.running";
const shellButton = '[aria-label="Toggle shell"]';
const row = '[data-session-id="' + session + '"] .native-session-row-open';
const shot = async name => {
  if (process.env.AW_MOBILE_SCREENSHOTS) await phone.screenshot({ path: join(process.env.AW_MOBILE_SCREENSHOTS, "aw-phone-" + name + ".png") });
};
async function checkImages() {
  const button = ".native-session-output .mobile-attach";
  const paths = [join(project, "screen.png"), join(project, "photo.jpg")];
  await phone.screenshot({ path: paths[0] });
  await phone.screenshot({ path: paths[1], type: "jpeg" });
  const uploads = [];
  function uploaded(response) {
    if (response.url().endsWith("/uploads/images")) uploads.push(response.json());
  }
  phone.on("response", uploaded);
  async function choose(files, camera = false) {
    if (camera) await phone.tap(".mobile-tools");
    const [picker] = await Promise.all([phone.waitForFileChooser(),
      phone.tap(camera ? ".mobile-photo" : button)]);
    assert.equal(picker.isMultiple(), !camera);
    await picker.accept(files);
  }
  keys.length = 0;
  const empty = join(project, "empty.png");
  await writeFile(empty, "");
  await phone.$eval('input[type="file"][multiple][accept="image/*"]', input => {
    const transfer = new DataTransfer();
    transfer.items.add(new File([new Uint8Array(12 * 1024 * 1024 + 1)], "large.png", { type: "image/png" }));
    input.files = transfer.files;
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await visible(phone, ".mobile-attach-notice [role=alert]");
  assert.match(await phone.$eval(".mobile-attach-notice", el => el.textContent), /12 MB/);
  await phone.tap('[aria-label="Dismiss upload error"]');
  await choose([paths[0], empty]);
  await visible(phone, ".mobile-attach-notice [role=alert]");
  assert.equal(uploads.length, 0, "validate the entire selection before uploading");
  await phone.tap('[aria-label="Dismiss upload error"]');
  await choose(paths);
  await waitForKeys(1);
  await choose([paths[1]], true);
  await waitForKeys(2);
  await choose(paths);
  await waitForKeys(3);
  phone.off("response", uploaded);
  const files = await Promise.all(uploads);
  assert.equal(files.length, 5, "the same screenshot can be selected again");
  const expected = [...paths, paths[1], ...paths];
  for (const [i, file] of files.entries()) {
    assert(file.path.startsWith(join(dirname(project), ".agent-workbench", "uploads") + sep));
    assert.deepEqual(await readFile(file.path), await readFile(expected[i]));
  }
  const refs = files.map(file => file.reference);
  assert.deepEqual(keys.map(([type, data]) => [type, data.replace(/^\x1b\[200~|\x1b\[201~$/g, "")]), [
    ["terminal.input", refs[0] + " " + refs[1] + " "],
    ["terminal.input", refs[2] + " "],
    ["terminal.input", refs[3] + " " + refs[4] + " "],
  ], "insert references in order, without Enter");

  // Fail the second image, then hold the retries until cancellation or a session switch.
  await phone.evaluate(() => {
    const fetch = window.fetch;
    let attempt = 0;
    window.fetch = (url, options) => {
      if (!String(url).endsWith("/uploads/images")) return fetch(url, options);
      if (++attempt === 1) return fetch(url, options);
      if (attempt === 2) return Promise.resolve(Response.json({ message: "Upload interrupted" }, { status: 503 }));
      window.pendingUpload = options.signal;
      return new Promise(resolve => { window.finishUpload = () => resolve(Response.json({ reference: "@/late.png" })); });
    };
  });
  keys.length = 0;
  await choose(paths);
  await visible(phone, ".mobile-attach-notice [role=alert]");
  assert.deepEqual(keys, [], "a failed batch must not insert partial references");
  for (const action of ['[aria-label="Cancel upload"]', ".mobile-back button"]) {
    await choose(paths);
    await phone.waitForFunction(() => window.pendingUpload && !window.pendingUpload.aborted);
    await fits(".mobile-attach-notice");
    await phone.tap(action);
    await phone.waitForFunction(() => window.pendingUpload.aborted);
    if (action === ".mobile-back button") {
      const next = '[data-session-id="00000000-0000-4000-8000-000000000005"] .native-session-row-open';
      await visible(phone, next);
      await phone.tap(next);
      await visible(phone, running);
    }
    await phone.evaluate(() => window.finishUpload());
  }
  await phone.tap(".mobile-back button");
  await visible(phone, row);
  assert.deepEqual(keys, [], "a late upload must not type in a terminal");
}
async function fits(selector) {
  await visible(phone, selector);
  const [width, left, right, bottom, height] = await phone.$eval(selector, element => {
    const rect = element.getBoundingClientRect();
    return [document.documentElement.clientWidth, rect.left, rect.right, rect.bottom, innerHeight];
  });
  assert(left >= -1 && right <= width + 1 && bottom <= height + 1, selector + " outside " + width + "×" + height);
}
async function checkScrollbar(selector) {
  const { gap, mirror, outerBar } = await phone.$eval(selector, pane => {
    const screen = pane.querySelector(".xterm-screen").getBoundingClientRect();
    const track = pane.querySelector(".scrollbar.vertical").getBoundingClientRect();
    return { gap: track.left - screen.right, mirror: pane.classList.contains("terminal-mirror"),
      outerBar: getComputedStyle(pane).scrollbarWidth };
  });
  assert(gap >= 0, selector + " scrollbar overlaps the last column");
  if (mirror) assert.equal(outerBar, "none", "Shared terminals should not paint a second scrollbar");
}
// Model an iOS keyboard opening without resizing the layout viewport, including
// the document pan and the separate resize when the candidate bar opens.
async function keyboard(height, top = 0) {
  await phone.evaluate(({ height, top }) => {
    for (const [key, value] of Object.entries({ height, offsetTop: top })) {
      if (height) Object.defineProperty(visualViewport, key, { configurable: true, value });
      else delete visualViewport[key];
    }
    visualViewport.dispatchEvent(new Event("resize"));
    visualViewport.dispatchEvent(new Event("scroll"));
  }, { height, top });
  await phone.waitForFunction(() => {
    const bounds = document.querySelector(".app-shell").getBoundingClientRect();
    return Math.abs(bounds.top - visualViewport.offsetTop) < 1 && Math.abs(bounds.height - visualViewport.height) < 1;
  });
}
async function visibleInput() {
  await phone.waitForFunction(() => {
    const input = document.activeElement;
    const pane = input?.closest(".native-terminal-surface");
    if (!pane) return false;
    const bounds = pane.getBoundingClientRect(), cursor = input.getBoundingClientRect();
    const keys = document.querySelector(".native-session-output .mobile-terminal-keys").getBoundingClientRect();
    return bounds.height > 76 && cursor.top >= bounds.top - 1 && cursor.bottom <= bounds.bottom + 1 &&
      cursor.left >= bounds.left - 1 && cursor.right <= bounds.right + 1 && bounds.bottom <= keys.top + 1 &&
      keys.bottom <= visualViewport.offsetTop + visualViewport.height;
  });
}
async function folderSpace(rows) {
  const room = await phone.evaluate(() => {
    const dialog = document.querySelector(".new-native-session-dialog");
    const list = dialog.querySelector(".new-session-folder-list");
    const top = visualViewport.offsetTop, bottom = top + visualViewport.height;
    const visible = [".new-session-path input", ".new-session-folder-list", "footer"].every(selector => {
      const rect = dialog.querySelector(selector).getBoundingClientRect();
      return rect.top >= top && rect.bottom <= bottom && rect.height > 0;
    });
    const path = dialog.querySelector("footer small").getBoundingClientRect();
    const options = dialog.querySelector(".new-session-targets").getBoundingClientRect();
    const cancel = dialog.querySelector("footer button").getBoundingClientRect();
    const fits = path.right <= options.left && (options.bottom <= cancel.top || options.right <= cancel.left);
    return { visible, fits, height: list.clientHeight, row: list.querySelector("button")?.offsetHeight || 44 };
  });
  assert(room.fits, "The folder path, tab option and buttons must not overlap");
  assert(room.visible && room.height >= room.row * rows, "Folder picker should fit " + rows + " rows: " + JSON.stringify(room));
}
async function swipe(x, y, dx, dy) {
  const touch = await phone.touchscreen.touchStart(x, y);
  for (let i = 1; i <= 8; i++) await touch.move(x + dx * i / 8, y + dy * i / 8);
  await touch.end();
}
async function checkFineDrag(fullscreen) {
  // Track a visible line across DOM row reuse, including a direction change
  // smaller than a cell. A whole-row jump must not count as smooth motion.
  const positions = () => phone.$eval(".native-terminal-cli .xterm-rows", el => {
    const rows = el.children;
    const line = rows[Math.floor(rows.length / 2)];
    const id = Number(line.textContent.match(/(?:History |LONG_HISTORY_)(\d+)/)?.[1]);
    const { top, height } = line.getBoundingClientRect();
    return [top - id * height, rows[0].getBoundingClientRect().top, rows[rows.length - 2].getBoundingClientRect().top];
  });
  const [start, header, prompt] = await positions();
  const drag = await phone.touchscreen.touchStart(120, 340);
  for (const dy of [6, 9, 12, 9, 6]) {
    await drag.move(120, 340 + dy);
    await phone.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    const [current, first, composer] = await positions();
    assert(Math.abs(current - start - dy) <= 1, `dragged ${dy}px, text moved ${current - start}px`);
    if (fullscreen) assert.deepEqual([first, composer], [header, prompt]);
  }
  await drag.end();
  await phone.waitForFunction(() => !document.querySelector(".aw-touch-scrolling, .aw-touch-fixed, .xterm-rows[style*='transform:']"));
}
async function checkDelayedScroll() {
  const rowPosition = () => phone.$eval(".native-terminal-cli .xterm-rows", el => {
    const rows = el.children;
    const line = rows[5], rect = line.getBoundingClientRect();
    const id = row => Number(row.textContent.match(/History (\d+)/)?.[1]);
    const preview = Array.from(el.parentElement.querySelectorAll(".aw-touch-edge > div > div"));
    return { y: rect.top, height: rect.height, first: id(line), top: id(rows[1]), bottom: id(rows[rows.length - 5]),
      header: rows[0].getBoundingClientRect().bottom, end: rows[rows.length - 4].getBoundingClientRect().top,
      edge: preview.map(line => [id(line), line.getBoundingClientRect().top]),
      prompt: rows[rows.length - 2].getBoundingClientRect().top };
  });
  // No previously rendered rows exist in this direction. A fast pull
  // must not open a multi-line hole before any reply has arrived.
  await fixtureInput("AW_SCROLL_HOLD\r");
  await phone.waitForFunction(() => document.querySelector(".xterm-rows").textContent.includes("Waiting for repaint"));
  const cold = await rowPosition();
  const pull = await phone.touchscreen.touchStart(120, 300);
  await pull.move(120, 300 + 5 * cold.height);
  await new Promise(resolve => setTimeout(resolve, 100));
  const held = await rowPosition();
  assert.equal(held.first, cold.first);
  assert(held.y > cold.y && held.y - cold.y <= Math.ceil(cold.height / 2));
  assert.equal(held.edge.length, 0);
  await fixtureInput("AW_SCROLL_RENDER\r");
  await phone.waitForFunction(first => Number(document.querySelector(".xterm-rows").children[5].textContent.match(/History (\d+)/)?.[1]) < first, {}, cold.first);
  await pull.end();
  await phone.waitForSelector(".aw-touch-scrolling", { hidden: true });
  const initial = await rowPosition();
  // Let live output push six rows above the heading before the first drag.
  for (let i = 2; i <= 6; i += 2) {
    await fixtureInput("AW_SCROLL_OUTPUT\r");
    await phone.waitForFunction(first => document.querySelector(".xterm-rows").children[5].textContent.includes(String(first)), {}, initial.first + i);
  }
  // Freeze the PTY, then revisit four rows at each edge. Each half-row drag
  // must reveal exactly the previous content and never an empty strip.
  for (const direction of [-1, 1, -1]) {
    await fixtureInput("AW_SCROLL_HOLD\r");
    await phone.waitForFunction(() => document.querySelector(".xterm-rows").textContent.includes("Waiting for repaint"));
    const before = await rowPosition();
    const start = direction > 0 ? before.prompt : 300;
    const drag = await phone.touchscreen.touchStart(120, start);
    for (let i = 1; i <= 8; i++) {
      const pixels = Math.round(i * before.height / 2);
      await new Promise(resolve => setTimeout(resolve, 40));
      await drag.move(120, start - direction * pixels);
      await phone.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      const current = await rowPosition();
      assert.equal(current.first, before.first);
      assert.equal(current.prompt, before.prompt);
      assert(Math.abs(current.y - before.y + direction * pixels) <= 1, "drag must track the finger while the CLI is delayed");
      const count = Math.ceil(pixels / before.height);
      assert.equal(current.edge.length, count);
      for (let n = 0; n < count; n++) {
        const [id, top] = current.edge[n];
        assert.equal(id, direction > 0 ? before.bottom + 1 + n : before.top - count + n);
        const expected = direction > 0 ? before.end - pixels : before.header + pixels - count * before.height;
        assert(Math.abs(top - expected - n * before.height) <= 1, "cached rows must meet the live transcript without gaps");
      }
    }
    await fixtureInput("AW_SCROLL_RENDER\r");
    await phone.waitForFunction(first => document.querySelector(".xterm-rows").children[5].textContent.includes(String(first)), {}, before.first + 4 * direction);
    await phone.waitForFunction(() => document.querySelector(".xterm-rows").getBoundingClientRect().top ===
      document.querySelector(".xterm-screen").getBoundingClientRect().top);
    await drag.end();
    await phone.waitForSelector(".aw-touch-scrolling", { hidden: true });
    assert.equal(await phone.$(".aw-touch-edge"), null);
  }
}
async function dragBoardCards() {
  const list = '[data-column="todo"] .session-board-card';
  const order = () => phone.$$eval(list, cards => cards.map(card => card.dataset.sessionId));
  const center = selector => phone.$eval(selector, el => {
    const rect = el.getBoundingClientRect();
    return [rect.x + rect.width / 2, rect.y + rect.height / 2];
  });
  const ready = () => phone.waitForFunction(() => document.querySelector(".session-board select")?.disabled === false);
  async function drop(touch) {
    const saved = phone.waitForResponse(response => response.url().includes("/api/session-board") && response.request().method() === "PATCH");
    await touch.end();
    assert.equal((await saved).status(), 200);
    await ready();
    assert.equal(await phone.$(".board-drag-preview, .session-actions-menu"), null);
  }
  await ready();
  const [first, second, ...rest] = await order();
  const card = '.session-board-card[data-session-id="' + first + '"]';
  step = "reorder using the grip without waiting for a long press";
  const grip = await center(card + " .board-grip");
  const reorder = await phone.touchscreen.touchStart(...grip);
  const gap = await phone.$$eval(list, cards => (cards[1].getBoundingClientRect().bottom + cards[2].getBoundingClientRect().top) / 2);
  await reorder.move(grip[0], gap);
  await visible(phone, list + ".drop-before");
  await drop(reorder);
  assert.deepEqual(await order(), [second, first, ...rest]);

  step = "long press and release in place without opening a session";
  const hold = await phone.touchscreen.touchStart(...await center(card + " .session-board-card-open"));
  await visible(phone, ".board-drag-preview");
  await hold.end();
  await phone.waitForSelector(".board-drag-preview", { hidden: true });
  assert.deepEqual(await order(), [second, first, ...rest]);

  step = "hold a card to drag across columns and persist the drop";
  const across = await phone.touchscreen.touchStart(...await center(card + " .session-board-card-open"));
  await visible(phone, ".board-drag-preview");
  await across.move(370, 302);
  await phone.waitForFunction(() => document.querySelector(".session-board-columns").scrollLeft > 200);
  await across.move(184, 302);
  await visible(phone, '[data-column="doing"].drop-active');
  await drop(across);
  await phone.reload();
  await ready();
  await visible(phone, '[data-column="doing"] ' + card);
  assert.deepEqual(await order(), [second, ...rest]);

  step = "drag the grip back to the previous column";
  const back = await phone.touchscreen.touchStart(...await center(card + " .board-grip"));
  await back.move(14, 232);
  await phone.waitForFunction(() => document.querySelector(".session-board-columns").scrollLeft < 60);
  await back.move(186, 153);
  await visible(phone, '[data-column="todo"].drop-active');
  await drop(back);
  assert.deepEqual(await order(), [first, second, ...rest]);

  step = "reach the last column on a single grip move, then cancel with a second finger";
  const far = await phone.touchscreen.touchStart(...await center(card + " .board-grip"));
  await far.move(374, 312);
  await phone.waitForFunction(() => {
    const board = document.querySelector(".session-board-columns");
    return board.scrollLeft + board.clientWidth >= board.scrollWidth - 1;
  });
  await visible(phone, '[data-column="done"].drop-active');
  const cancel = await phone.touchscreen.touchStart(128, 280);
  await phone.waitForSelector(".board-drag-preview", { hidden: true });
  await cancel.end();
  await far.end();
  assert.deepEqual(await order(), [first, second, ...rest]);
  await phone.$eval(".session-board-columns", el => el.scrollLeft = 0);
}
async function fixtureInput(data) {
  await phone.evaluate(async ({ token, session, data }) => {
    const tasks = await (await fetch("/api/tasks?token=" + token)).json();
    const taskId = tasks.find(task => task.agentSessionId === session).id;
    const socket = new WebSocket("ws://" + location.host + "/ws?token=" + token);
    await new Promise(resolve => socket.addEventListener("open", resolve));
    socket.send(JSON.stringify({ type: "terminal.input", taskId, data }));
    socket.close();
  }, { token, session, data });
}
let step = "app launch";
try {
  await phone.bringToFront();
  await viewport(390, 760);
  await phone.goto(base + "/mobile/");
  await visible(phone, ".mobile-login");
  await shot("login");
  await phone.type(".mobile-login input", "wrong");
  await phone.tap(".mobile-login button");
  await visible(phone, ".mobile-login [role=alert]");
  await phone.goto(base + "/mobile/?token=invalid");
  await visible(phone, ".mobile-login");
  await phone.type(".mobile-login input", link);
  await phone.tap(".mobile-login button");
  await visible(phone, row);
  assert.equal(new URL(phone.url()).searchParams.has("token"), false);
  assert.equal(await phone.evaluate(() => localStorage.getItem("agent-workbench-token")), null);
  step = "manifest and service worker";
  await phone.waitForFunction(async () => !!(await navigator.serviceWorker.getRegistration())?.active);
  const registration = await phone.evaluate(async () => (await navigator.serviceWorker.ready).scope);
  assert.equal(registration, base + "/mobile/");
  await phone.reload();
  await visible(phone, row);
  const manifest = await phone.evaluate(async () => {
    const url = document.querySelector('link[rel="manifest"]').href;
    const response = await fetch(url);
    const data = await response.json();
    const icons = await Promise.all(data.icons.map(async icon => {
      const image = new Image();
      image.src = new URL(icon.src, url);
      await image.decode();
      return [image.naturalWidth, image.naturalHeight];
    }));
    return [response.headers.get("content-type").split(";")[0], data.start_url, data.scope, data.display, icons];
  });
  assert.deepEqual(manifest, ["application/manifest+json", "/mobile/", "/mobile/", "standalone", [[192,192],[512,512]]]);
  await client.send("Page.enable");
  assert.deepEqual((await client.send("Page.getInstallabilityErrors")).installabilityErrors, []);
  step = "mobile home";
  await phone.goto(link);
  await visible(phone, row);
  assert.equal(new URL(phone.url()).pathname, "/mobile/");
  assert.equal(new URL(phone.url()).searchParams.has("token"), false);
  for (const [width, height] of [[320,568],[430,932],[844,390],[390,760]]) {
    await viewport(width, height);
    await phone.waitForFunction(() => Math.abs(document.querySelector(".app-shell").clientHeight - visualViewport.height) < 2);
    await fits(".native-session-list");
    await fits(".mobile-nav");
    await shot("sessions-" + width);
    assert(await phone.$eval(".native-session-list", el => el.clientHeight > 100 && el.clientWidth > innerWidth * 0.85));
    if (width === 320) {
      const { scrolled, gap, offset } = await phone.$eval(".native-session-list", list => {
        list.scrollTop = list.scrollHeight;
        const right = list.querySelector(".native-session-row:last-child").getBoundingClientRect().right;
        const scrolled = list.scrollTop > 0;
        list.scrollTop = 0;
        return { scrolled, gap: list.getBoundingClientRect().right - right,
          offset: document.querySelector(".session-search").getBoundingClientRect().right - right };
      });
      assert(scrolled && gap >= 8, "Scrolling must leave room beside the session card border");
      assert(Math.abs(offset) <= 1, "Session cards should stay aligned with search on phones");
    }
  }
  await phone.tap(".agent-select");
  await fits(".agent-selector-options");
  await phone.tap('[data-backend-id="codex"]');
  step = "sidebar menu handles touch scrolling within its own bounds";
  await viewport(320, 568);
  await phone.tap(".native-session-row .session-actions-button");
  const menu = '.session-actions-menu[data-surface="sidebar"]';
  await fits(menu);
  await phone.tap(menu + ' [aria-expanded="false"]');
  await fits(menu + ' [role="menuitemradio"][aria-checked="true"]');
  const top = await phone.$eval(".native-session-list", el => el.scrollTop);
  const box = await (await phone.$(menu)).boundingBox();
  await swipe(box.x + 60, box.y + box.height - 36, 0, -154);
  await phone.waitForFunction(selector => document.querySelector(selector)?.scrollTop > 0, {}, menu);
  assert.equal(await phone.$eval(".native-session-list", el => el.scrollTop), top);
  await phone.keyboard.press("Escape");
  await phone.waitForSelector(menu, { hidden: true });
  step = "mobile folder picker and connection settings";
  await viewport(375, 640);
  await phone.tap('[aria-label="New session"]');
  await fits(".new-native-session-dialog");
  const launchToggle = ".new-session-connection", folder = '[aria-label="Folder path"]';
  await visible(phone, launchToggle + '[aria-expanded="false"]');
  await visible(phone, '.new-session-board[aria-expanded="false"]');
  await phone.tap(".new-session-board");
  await phone.tap('[aria-label="Board column"] button:nth-child(2)');
  await phone.tap(".new-session-board");
  assert.equal(await phone.$eval(".new-session-board span", el => el.textContent), "Doing");
  await visible(phone, '.new-session-folder-list[aria-busy="false"]');
  assert.deepEqual(await phone.$$eval(".new-session-targets label", labels => labels.map(el => el.textContent.trim())), ["Open in new tab"]);
  assert.equal(await phone.$eval(folder, input => document.activeElement === input), false);
  await folderSpace(5);
  await shot("new");
  await phone.tap(launchToggle);
  await fits('.session-launch [aria-label="Codex model"]');
  await phone.tap(".session-network .network-buttons button:last-child");
  // native-smoke may have already saved a model for new sessions.
  await phone.$eval('[aria-label="Codex model"]', input => input.select());
  await phone.keyboard.sendCharacter("example-mini");
  await phone.tap(launchToggle);
  assert.match(await phone.$eval(launchToggle, button => button.textContent), /direct · example-mini/i);
  await phone.tap(launchToggle);
  assert.equal(await phone.$eval('[aria-label="Codex model"]', input => input.value), "example-mini");
  await phone.tap(launchToggle);
  await phone.tap('[aria-label="Add current folder to favorites"]');
  await visible(phone, ".new-session-favorite-open");
  await folderSpace(4);
  step = "type a folder path and tap a result with the phone keyboard open";
  await phone.tap(folder);
  await keyboard(285, 105);
  await folderSpace(3);
  await keyboard(338, 85);
  await folderSpace(4);
  await shot("folder-keyboard");
  await phone.$eval(folder, input => input.select());
  await phone.keyboard.sendCharacter(join(project, "new mobile folder"));
  await phone.waitForFunction(() => document.querySelector('.new-session-folder-list [role="status"]')?.textContent.includes("will be created"));
  assert.equal(await phone.$eval(".new-native-session-dialog footer button:last-child", button => button.disabled), false);
  await folderSpace(4);
  await phone.$eval(folder, input => input.select());
  await phone.keyboard.sendCharacter(project.slice(0, -2));
  await phone.waitForFunction(path => document.querySelector(".new-session-folder")?.title === path, {}, project);
  await phone.tap(".new-session-folder");
  await phone.waitForFunction(path => document.querySelector(".new-session-path input").value === path, {}, project);
  await keyboard(0);
  await phone.tap('[aria-label="Add current folder to favorites"]');
  await phone.tap(".new-session-favorite-open");
  await phone.waitForSelector(".new-session-favorite-check:checked");
  await folderSpace(4);
  for (const [width, height] of [[320, 568], [844, 390]]) {
    await viewport(width, height);
    await phone.waitForFunction(() => Math.abs(document.querySelector(".app-shell").clientHeight - visualViewport.height) < 2);
    await folderSpace(3);
  }
  await phone.tap('.new-native-session-dialog [aria-label="Close"]');
  await phone.waitForSelector(".new-native-session-dialog", { hidden: true });
  step = "remember the tab option without showing the desktop split option";
  await phone.tap('[aria-label="New session"]');
  await phone.tap(".new-session-targets input");
  await phone.tap('.new-native-session-dialog [aria-label="Close"]');
  await phone.tap('[aria-label="New session"]');
  assert.deepEqual(await phone.$$eval(".new-session-targets input", items => items.map(el => el.checked)), [true]);
  await phone.tap(".new-session-targets input");
  await phone.tap('.new-native-session-dialog [aria-label="Close"]');
  await viewport(390, 760);
  for (const [index, name] of [[2,"session-board"],[3,"note-board"],[4,"session-graph"],[5,"pr-workspace"],[6,"settings-workspace"]]) {
    step = name;
    await phone.tap(".mobile-nav button:nth-child(" + index + ")");
    await fits("." + name);
    if (index === 2) {
      await visible(phone, ".session-board-card");
      assert(await phone.$eval(".session-board-columns", el => el.scrollWidth > el.clientWidth * 2));
      await dragBoardCards();
      step = "quick swipe scrolls the board without dragging";
      await swipe(280, 286, -203, 0);
      await phone.waitForFunction(() => document.querySelector(".session-board-columns").scrollLeft > 100);
      assert.equal(await phone.$(".board-drag-preview"), null);
    }
    await shot(name);
  }
  await phone.tap(".mobile-nav button:first-child");
  await visible(phone, row);
  assert.equal(sizes.length, 0);
  step = "desktop login and shared session";
  await desktop.bringToFront();
  await desktop.setViewport({ width: 1440, height: 900 });
  await desktop.goto(link + "&session=" + session);
  await visible(desktop, running);
  assert.equal(await desktop.$(".mobile-terminal-keys"), null);
  assert.deepEqual(await desktop.evaluate(() => [location.pathname, !!navigator.serviceWorker.controller,
    !!document.querySelector(".mobile-nav,link[rel=manifest]"), localStorage.getItem("agent-workbench-token")]), ["/",false,false,token]);
  const original = desktopSizes.at(-1);
  assert(original[1] > 75 && !original[3]);
  const checkpoint = desktopSizes.length;
  await phone.bringToFront();
  await phone.tap(row);
  await visible(phone, running);
  await visible(phone, ".native-terminal-cli .terminal-mirror");
  await fits(shellButton);
  await checkScrollbar(".native-terminal-cli .terminal-mirror");
  await shot("shared");
  assert(await phone.$eval(".terminal-mirror", el => el.scrollWidth > el.clientWidth));
  await phone.$eval(".terminal-mirror", el => el.addEventListener("scrollend", () => el.dataset.stopped = "yes", { once: true }));
  await swipe(270, 355, -160, 0);
  await phone.waitForFunction(() => document.querySelector(".terminal-mirror").scrollLeft > 60);
  await phone.waitForSelector('.terminal-mirror[data-stopped="yes"]');
  await phone.tap(".mobile-tools");
  await fits('[aria-label="Zoom in"]');
  assert(await phone.evaluate(() => document.querySelector(".terminal-question-actions").getBoundingClientRect().bottom <=
    document.querySelector(".native-terminal-cli .xterm-screen").getBoundingClientRect().top));
  await shot("tools");
  await phone.tap('[aria-label="Zoom in"]');
  await phone.tap(".mobile-tools");
  await viewport(412, 825);
  await phone.waitForFunction(() => document.querySelector('.app-shell').clientWidth === 412);
  assert.deepEqual(sizes.at(-1), [...original.slice(0,3), true]);
  assert(desktopSizes.slice(checkpoint).every(size => size[1] === original[1] && size[2] === original[2]));
  step = "phone keyboard follows the shared desktop cursor";
  await fixtureInput("AW_HISTORY\r");
  await phone.waitForFunction(() => document.querySelector(".xterm-rows").textContent.includes("HISTORY_299"));
  await phone.tap(".native-session-controls > .selected");
  await keyboard(355, 96);
  await visibleInput();
  await phone.keyboard.sendCharacter("shared-draft-" + "x".repeat(58));
  await phone.waitForFunction(() => document.querySelector(".xterm-rows").textContent.includes("shared-draft-"));
  await visibleInput();
  await checkScrollbar(".native-terminal-cli .terminal-mirror");
  await shot("keyboard-mirror");
  assert(await phone.$eval(".terminal-mirror", el => el.scrollTop > 0 && el.scrollLeft > 0));
  assert(desktopSizes.slice(checkpoint).every(size => size[1] === original[1] && size[2] === original[2]));
  const mirror = ".native-terminal-cli .terminal-mirror";
  step = "pan within the shared screen before scrolling history";
  await phone.emulateMediaFeatures([{ name: "prefers-reduced-motion", value: "reduce" }]);
  const [startY, beforePan] = await phone.$eval(mirror, el => [el.getBoundingClientRect().top + 16, el.scrollTop]);
  keys.length = 0;
  await swipe(120, startY, 0, 48);
  await phone.waitForFunction((selector, top) => document.querySelector(selector).scrollTop < top, {}, mirror, beforePan);
  assert(await phone.$eval(".xterm-rows", el => el.textContent.includes("HISTORY_299")));
  assert.deepEqual(keys, []);
  step = "keep every visible row while scrolling a tall shared terminal";
  await phone.$eval(mirror, el => { el.scrollTop = 0; });
  const historyDrag = await phone.touchscreen.touchStart(120, startY);
  await historyDrag.move(120, startY + 60);
  await phone.waitForFunction(() => document.querySelector(".terminal-mirror .aw-offscreen") !== null);
  assert(await phone.$eval(mirror, el => {
    const bounds = el.getBoundingClientRect();
    return [...el.querySelectorAll(".aw-offscreen")].every(row => row.getBoundingClientRect().top >= bounds.bottom);
  }), "visible terminal rows must never be deferred");
  await historyDrag.move(120, startY + 16);
  await phone.waitForFunction(selector => document.querySelector(selector).scrollTop > 0, {}, mirror);
  assert.equal(await phone.$(".terminal-mirror .aw-offscreen"), null, "reversing the drag restores rows before panning");
  await historyDrag.end();
  await phone.tap('.native-session-output .mobile-terminal-keys [aria-label="Escape"]');
  await phone.waitForFunction(() => document.querySelector(".xterm-rows").textContent.includes("HISTORY_299"));
  assert.deepEqual(keys, []);
  await phone.evaluate(() => document.activeElement.blur());
  await keyboard(0);
  step = "drag past the top of a shared terminal into local history";
  await phone.$eval(mirror, el => { el.scrollLeft = 0; el.scrollTop = 40; });
  keys.length = 0;
  await swipe(120, 290, 0, 200);
  await phone.waitForFunction(() => !document.querySelector(".xterm-rows").textContent.includes("HISTORY_299"), { timeout: 1500 });
  assert.equal(await phone.$(".terminal-mirror .aw-offscreen"), null, "lifting with reduced motion restores all rows");
  await phone.tap('.native-session-output .mobile-terminal-keys [aria-label="Escape"]');
  await phone.waitForFunction(() => document.querySelector(".xterm-rows").textContent.includes("HISTORY_299"));
  assert.deepEqual(keys, [], "local history must not generate CLI input");
  assert(await desktop.$eval(".xterm-rows", el => el.textContent.includes("HISTORY_299")));
  step = "scroll a shared fullscreen transcript by touch";
  await fixtureInput("AW_SCROLL_BENCH\r");
  await phone.waitForFunction(() => document.querySelector(".xterm-rows").textContent.includes("SCROLL_OFFSET=6000"));
  await phone.$eval(mirror, el => { el.scrollTop = 0; });
  keys.length = 0;
  await swipe(120, 290, 0, 200);
  await phone.waitForFunction(() => document.querySelector(".xterm-rows").textContent.includes("SCROLL_OFFSET=59"), { timeout: 1500 });
  assert(keys.length && keys.every(([type, data]) => type === "terminal.input" && /^(?:\x1b\[<64;\d+;\d+M){1,24}$/.test(data)));
  await phone.$eval(mirror, el => { el.scrollTop = el.scrollHeight; });
  keys.length = 0;
  await swipe(120, 490, 0, -200);
  assert(keys.length && keys.every(([type, data]) => type === "terminal.input" && /^(?:\x1b\[<65;\d+;\d+M){1,24}$/.test(data)));
  assert(desktopSizes.slice(checkpoint).every(size => size[1] === original[1] && size[2] === original[2]));
  await phone.emulateMediaFeatures([]);
  await fixtureInput("AW_SCROLL_OFF\r");
  await phone.waitForFunction(() => document.querySelector(".xterm-rows").textContent.includes("SCROLL_BENCH_ENDED"));
  step = "shared shell";
  await desktop.bringToFront();
  await desktop.click(shellButton);
  await visible(desktop, shellRunning);
  const shell = desktopSizes.findLast(([type]) => type === "shell.status");
  await phone.bringToFront();
  await phone.tap(shellButton);
  await visible(phone, shellRunning);
  await visible(phone, ".native-project-terminal .terminal-mirror");
  await checkScrollbar(".native-project-terminal .terminal-mirror");
  await fits(".native-project-terminal .mobile-terminal-keys");
  assert.equal(await phone.$(".native-project-terminal .mobile-attach"), null);
  keys.length = 0;
  await phone.tap('.native-project-terminal [aria-label="ArrowLeft"]');
  await waitForKeys(1);
  assert.equal(keys[0][0], "shell.input");
  assert.match(keys[0][1], /^\x1b[O\[]D$/);
  assert.deepEqual(sizes.findLast(([type]) => type === "shell.status"), [...shell.slice(0,3), true]);
  await shot("shell");
  await desktop.close();
  await phone.waitForSelector(".terminal-mirror", { hidden: true });
  await phone.tap(".mobile-close-shell");
  await visible(phone, running);
  await phone.waitForFunction(() => document.querySelector(".native-terminal-cli .xterm-screen").clientWidth < innerWidth);
  await shot("solo");
  assert(sizes.at(-1)[1] < original[1] && !sizes.at(-1)[3]);
  step = "mobile CLI shortcuts stay in one row and reject an unrecognized prompt";
  for (const width of [320, 375, 412]) {
    await viewport(width, 825);
    await phone.waitForFunction(w => document.querySelector(".app-shell").clientWidth === w, {}, width);
    const buttons = await phone.$$eval(".native-session-controls button", els => els.filter(el => el.offsetWidth)
      .map(el => [el.textContent.trim(), el.getBoundingClientRect().top]));
    assert.deepEqual(buttons.map(([label]) => label), ["Agent CLI", "Status", "Model", "Shell", "Tools ▾"]);
    assert.equal(new Set(buttons.map(([, top]) => top)).size, 1);
    await fits(".mobile-tools");
    const bar = await phone.$$eval(".native-session-output .mobile-terminal-keys > button", els =>
      els.map(el => [el.offsetTop, el.offsetWidth]));
    assert.equal(bar.length, 7);
    assert(bar.every(([top, width]) => top === bar[0][0] && width >= 32));
  }
  keys.length = 0;
  await phone.tap(".agent-shortcuts .view-trigger");
  await fits(".session-control-menu");
  await phone.tap(".approve-toggle");
  await fits(".session-approvals");
  assert.deepEqual(keys, [], "opening the menu must not type in the terminal");
  await phone.tap(".session-control-menu > button:first-child");
  await visible(phone, ".agent-shortcut-notice");
  assert(await phone.$eval(".agent-shortcut-notice", el => {
    const notice = el.getBoundingClientRect();
    const status = document.querySelector(".agent-shortcuts button").getBoundingClientRect();
    const output = document.querySelector(".native-terminal-output").getBoundingClientRect();
    return status.bottom <= notice.top && notice.bottom <= output.top;
  }), "Shortcut notices must fit between the controls and the terminal");
  assert(!await phone.evaluate(() => document.activeElement?.classList.contains("xterm-helper-textarea")));
  assert.deepEqual(keys, []);
  step = "mobile terminal keys without a focused keyboard";
  await fits(".native-session-output .mobile-terminal-keys");
  keys.length = 0;
  for (const label of ["ArrowDown", "ArrowUp", "ArrowLeft", "ArrowRight", "Escape", "Enter"]) {
    await phone.tap('.mobile-terminal-keys [aria-label="' + label + '"]');
  }
  await waitForKeys(6);
  assert.deepEqual(keys, ["\x1b[B", "\x1b[A", "\x1b[D", "\x1b[C", "\x1b", "\r"].map(key => ["terminal.input", key]));
  step = "touch input and keyboard resize";
  await phone.tap(".session-summary-toggle");
  await phone.waitForSelector(".session-summary.expanded");
  await phone.touchscreen.tap(96, 330);
  await phone.waitForFunction(() => document.activeElement?.classList.contains("xterm-helper-textarea"));
  await keyboard(390, 84);
  await visibleInput();
  await phone.waitForSelector(".session-summary", { hidden: true });
  await keyboard(285, 117);
  await phone.keyboard.sendCharacter("phone-draft");
  await phone.waitForFunction(() => document.querySelector(".xterm-rows").textContent.includes("phone-draft"));
  await visibleInput();
  await shot("keyboard-compact");
  await keyboard(0);
  await visible(phone, ".session-summary.expanded");
  await phone.tap(".session-summary-toggle");
  await phone.tap(".native-session-controls > .selected");
  await viewport(412, 430);
  await phone.keyboard.sendCharacter("mobile-test");
  await phone.waitForFunction(() => document.querySelector(".xterm-rows").textContent.includes("mobile-test"));
  await fits(".native-terminal-cli .xterm-screen");
  await fits(".mobile-terminal-keys");
  await shot("keyboard");
  step = "mixed keyboard completes English words once and preserves intentional repeats";
  keys.length = 0;
  await phone.$eval(".native-session-output .xterm-helper-textarea", async el => {
    const tick = () => new Promise(resolve => setTimeout(resolve, 20));
    function input(data, type = "insertText", replace = false) {
      if (replace) el.select();
      el.dispatchEvent(new InputEvent("beforeinput", { bubbles: true, inputType: type, data }));
      el.setRangeText(data, el.selectionStart, el.selectionEnd, "end");
      el.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: type, data }));
    }
    function compose(data) {
      el.select();
      el.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true, data: el.value }));
      el.value = data;
      el.dispatchEvent(new CompositionEvent("compositionupdate", { bubbles: true, data }));
      el.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true, data }));
    }
    el.focus();
    input("中文"); await tick();
    for (const letter of "hig") { input(letter); await tick(); }
    input("high", "insertReplacementText", true);
    input(" "); await tick();
    for (const letter of "hig") input(letter);
    // A mixed keyboard can erase only 'ig' before inserting 'high'.
    for (const value of ["hi","h"]) {
      el.value = value;
      el.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "deleteContentBackward" }));
    }
    input("high"); input(" "); await tick();
    input("he"); await tick();
    compose("hello"); await tick();
    input(" "); await tick();
    input("h"); input("high"); input(" "); await tick();
    for (const letter of "book") input(letter);
    input(" "); await tick();
    input("h"); await tick();
    compose("好"); await tick();
  });
  await waitForKeys(26);
  const draft = keys.reduce((text, [,data]) => {
    for (const ch of data) text = ch === "\x7f" ? text.slice(0, -1) : text + ch;
    return text;
  }, "");
  assert.equal(draft, "中文high high hello hhigh book 好");
  await viewport(412, 825);
  await phone.reload();
  await visible(phone, running);
  assert.equal(new URL(phone.url()).searchParams.get("session"), session);
  step = "scroll native transcript by touch";
  await fixtureInput("AW_SCROLL_BENCH\r");
  await phone.waitForFunction(() => document.querySelector(".xterm-rows").textContent.includes("History 060"));
  step = "continue dragging from the composer during a delayed fullscreen repaint";
  await checkDelayedScroll();
  step = "scroll native transcript by touch";
  await checkFineDrag(true);
  const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
  const offset = () => phone.$eval(".xterm-rows", rows => Number(rows.textContent.match(/History (\d+)/)?.[1]));
  const input = [];
  const capture = ({ response }) => {
    const message = JSON.parse(response.payloadData);
    if (message.type === "terminal.input") input.push(message.data);
  };
  client.on("Network.webSocketFrameSent", capture);
  const initial = await offset();
  const steps = () => input.join("").match(/\x1b/g)?.length ?? 0;
  await swipe(120, 290, 0, 200);
  // PTY repaint and touchend can arrive on different frames. Count actual
  // wheel events at release and check the rendered position after coasting.
  const releaseSteps = steps();
  await pause(500);
  assert(releaseSteps > 0 && steps() > releaseSteps, "quick swipe should move and coast");
  await phone.waitForFunction(expected => Number(document.querySelector(".xterm-rows").textContent.match(/History (\d+)/)?.[1]) === expected,
    { timeout: 1500 }, initial - steps());
  const settled = await offset();
  assert(input.length && input.every(batch => /^(?:\x1b\[<64;\d+;\d+M){1,24}$/.test(batch)));
  assert.equal(steps(), initial - settled);
  assert.equal(await phone.$('.native-session-output [aria-label="Back to bottom"]'), null);
  step = "reverse direction and brake with another touch";
  await swipe(120, 490, 0, -200);
  const brake = await phone.touchscreen.touchStart(120, 330);
  await pause(100);
  const stopped = await offset();
  assert(stopped > settled);
  await pause(400);
  assert.equal(await offset(), stopped);
  await brake.end();
  step = "horizontal movement and reduced motion";
  await swipe(80, 340, 150, 8);
  assert.equal(await offset(), stopped);
  await phone.emulateMediaFeatures([{ name: "prefers-reduced-motion", value: "reduce" }]);
  await swipe(120, 290, 0, 200);
  await pause(100);
  const reduced = await offset();
  assert(reduced < stopped);
  await pause(400);
  assert.equal(await offset(), reduced);
  await phone.emulateMediaFeatures([]);
  await fixtureInput("AW_SCROLL_OFF\r");
  await phone.waitForFunction(() => document.querySelector(".xterm-rows").textContent.includes("SCROLL_BENCH_ENDED"));
  step = "scroll long local history without sending keys";
  await fixtureInput("AW_LONG_HISTORY\r");
  await phone.waitForFunction(() => document.querySelector(".xterm-rows").textContent.includes("LONG_HISTORY_9999"));
  input.length = 0;
  await checkFineDrag(false);
  await swipe(120, 290, 0, 200);
  await phone.waitForFunction(() => !document.querySelector(".xterm-rows").textContent.includes("LONG_HISTORY_9999"));
  await checkScrollbar(".native-terminal-cli .native-terminal-surface");
  assert.equal(await phone.$('.native-session-output [aria-label="Back to bottom"]'), null);
  await phone.tap('.native-session-output .mobile-terminal-keys [aria-label="Escape"]');
  await pause(500);
  assert(await phone.$eval(".xterm-rows", rows => rows.textContent.includes("LONG_HISTORY_9999")));
  assert.deepEqual(input, []);
  client.off("Network.webSocketFrameSent", capture);
  step = "desktop takes over from phone";
  const other = await newPage();
  await other.page.setViewport({ width: 1440, height: 900 });
  await other.page.goto(link + "&session=" + session);
  await visible(other.page, running);
  await phone.bringToFront();
  await visible(phone, ".native-terminal-cli .terminal-mirror");
  assert.deepEqual(other.sizes.at(-1), original);
  await phone.waitForFunction(() => document.visibilityState === "visible" && document.hasFocus());
  await phone.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  step = "mobile image picker, camera, batch upload and cancellation";
  await checkImages();
  await visible(phone, row);
  await other.page.bringToFront();
  await other.page.reload();
  await visible(other.page, running);
  await phone.bringToFront();
  assert.deepEqual(other.sizes.at(-1), original);
  step = "entry script fails and can be retried";
  await client.send("Network.setBlockedURLs", { urls: ["*/assets/*.js"] });
  await phone.reload();
  await visible(phone, ".mobile-loading a");
  await client.send("Network.setBlockedURLs", { urls: [] });
  await phone.tap(".mobile-loading a");
  await visible(phone, row);
  step = "offline and retry";
  const worker = await browser.waitForTarget(t => t.type() === "service_worker" && t.url() === base + "/mobile/sw.js");
  const connection = await worker.createCDPSession();
  await connection.send("Network.enable");
  const offline = offline => connection.send("Network.emulateNetworkConditions", {
    offline, latency: 0, downloadThroughput: -1, uploadThroughput: -1,
  });
  await offline(true);
  await phone.setOfflineMode(true);
  await phone.reload();
  await phone.waitForFunction(() => document.querySelector("h1")?.textContent === "Connection lost");
  await offline(false);
  await phone.setOfflineMode(false);
  await phone.tap("a");
  await visible(phone, row);
  assert.deepEqual(await phone.evaluate(() => caches.keys()), []);
  assert.deepEqual(errors, []);
} catch (error) {
  await shot("failure").catch(() => {});
  console.error(step, "phone PTYs", sizes.slice(-6), "desktop PTYs", desktopSizes.slice(-6));
  throw error;
} finally { await browser.close(); }
