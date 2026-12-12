// Run with the native or Claude smoke harness. No microphone or real session data is used.
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
const { default: puppeteer } = await import(process.env.AGENT_WORKBENCH_PUPPETEER_MODULE || "puppeteer-core");
const { base, token, statePath, logPath } = JSON.parse(process.argv[2]);
const backend = statePath ? "codex" : "claude", baseline = process.env.AGENT_WORKBENCH_IME_BASELINE === "1";
const sessionId = backend === "codex" ? "00000000-0000-4000-8000-000000000002" : "10000000-0000-4000-8000-000000000002";
const events = async () => (await readFile(statePath ? `${statePath}.log` : logPath, "utf8")).trim().split("\n").filter(Boolean).map(JSON.parse);
const nativeBefore = statePath ? await readFile(statePath, "utf8") : undefined;
const browser = await puppeteer.launch({ executablePath: process.env.AGENT_WORKBENCH_CHROME_PATH, headless: true,
  defaultViewport: { width: 1500, height: 950 }, args: ["--no-sandbox", "--disable-dev-shm-usage"] });
const page = await browser.newPage(); page.setDefaultTimeout(10000);
const errors = [], results = [];
page.on("pageerror", (error) => errors.push(error.message));
await page.evaluateOnNewDocument(() => {
  Object.defineProperty(navigator, 'platform', { get: () => 'MacIntel' });
  const Original = window.WebSocket; window.__compositionInputs = []; window.__compositionShellInputs = [];
  window.WebSocket = class extends Original {
    send(data) {
      try { const message = JSON.parse(data); if (message.type === "terminal.input") window.__compositionInputs.push(message.data); if (message.type === "shell.input") window.__compositionShellInputs.push(message.data); } catch {}
      return super.send(data);
    }
  };
});
const textarea = '.native-session-output .xterm-helper-textarea';
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let nativeOffset = 0;
async function reset() { await page.evaluate(() => { window.__compositionInputs = []; }); nativeOffset = (await events()).length; }
async function sent() { await delay(80); return page.evaluate(() => window.__compositionInputs); }
async function compose(text, modifier, code = 0) {
  await page.$eval(textarea, async (element, { text, modifier, code }) => {
    element.focus();
    const prefix = element.value;
    element.setSelectionRange(prefix.length, prefix.length);
    element.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true, composed: true, data: '' }));
    for (const value of [text.slice(0, 2), text]) {
      element.value = prefix + value; element.setSelectionRange(element.value.length, element.value.length);
      element.dispatchEvent(new CompositionEvent('compositionupdate', { bubbles: true, composed: true, data: value }));
      element.dispatchEvent(new InputEvent('input', { bubbles: true, composed: true, inputType: 'insertCompositionText', isComposing: true, data: value }));
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    if (modifier) element.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true,
      key: modifier, code: modifier === 'Meta' ? code === 93 ? 'MetaRight' : 'MetaLeft' : modifier,
      keyCode: code, which: code, metaKey: modifier === 'Meta', isComposing: true }));
    element.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, composed: true, data: text }));
    if (modifier) element.dispatchEvent(new KeyboardEvent('keyup', { bubbles: true, key: modifier, keyCode: code, which: code }));
    await new Promise((resolve) => setTimeout(resolve, 20));
  }, { text, modifier, code });
}
async function check(label, expected) {
  const packets = await sent(), text = packets.join("");
  const nativeText = (await events()).slice(nativeOffset).filter((event) => event.kind === (statePath ? 'tty.input' : 'input') && event.id === sessionId).map((event) => event.data).join('');
  results.push({ label, packets: packets.length, characters: text.length, expectedCharacters: expected.length, matches: text === expected, nativeMatches: nativeText === expected });
  if (!baseline) {
    assert.equal(text, expected, `${label}: composition text must be sent exactly once`);
    assert.equal(nativeText, expected, `${label}: the native process must receive that exact text once`);
  }
}
async function optionDictation(text, side) {
  await page.$eval(textarea, async (element, { text, side }) => {
    element.focus(); const prefix = element.value, code = side === 'left' ? 'AltLeft' : 'AltRight';
    const key = (type) => element.dispatchEvent(new KeyboardEvent(type, { bubbles: true, cancelable: true,
      key: 'Alt', code, keyCode: 18, which: 18, location: side === 'left' ? 1 : 2, altKey: type === 'keydown' }));
    if (side === 'left') for (let i = 0; i < 2; i++) { key('keydown'); key('keyup'); }
    else key('keydown');
    element.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true, composed: true }));
    element.value = prefix + text; element.setSelectionRange(element.value.length, element.value.length);
    element.dispatchEvent(new CompositionEvent('compositionupdate', { bubbles: true, composed: true, data: text }));
    element.dispatchEvent(new InputEvent('input', { bubbles: true, composed: true, inputType: 'insertCompositionText', isComposing: true, data: text }));
    await new Promise((resolve) => setTimeout(resolve, 0));
    if (side === 'left') for (let i = 0; i < 2; i++) { key('keydown'); key('keyup'); }
    else key('keyup');
    element.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, composed: true, data: text }));
    element.dispatchEvent(new InputEvent('beforeinput', { bubbles: true, composed: true, cancelable: true, inputType: 'insertText', data: text }));
    element.dispatchEvent(new InputEvent('input', { bubbles: true, composed: true, inputType: 'insertText', data: text }));
    await new Promise((resolve) => setTimeout(resolve, 20));
  }, { text, side });
}
async function clickTerminal() {
  const point = await page.$eval('.native-session-output .xterm-screen', (element) => {
    const bounds = element.getBoundingClientRect(); return { x: bounds.left + 10, y: bounds.bottom - 10 };
  });
  await page.mouse.click(point.x, point.y);
}
async function dragVisibleText(text, reverse = false) {
  const bounds = await page.$eval('.native-session-output .xterm-rows', (rows, text) => {
    for (const row of [...rows.children].reverse()) {
      const content = row.textContent.replace(/\u00a0/g, ' '), index = content.lastIndexOf(text);
      if (index < 0) continue;
      const walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT); let offset = 0, first, last;
      while (walker.nextNode()) {
        const node = walker.currentNode, end = offset + node.textContent.length;
        if (!first && index >= offset && index < end) first = { node, offset: index - offset };
        if (index + text.length > offset && index + text.length <= end) last = { node, offset: index + text.length - offset };
        offset = end;
      }
      if (first && last) {
        const range = document.createRange(); range.setStart(first.node, first.offset); range.setEnd(last.node, last.offset);
        const rect = range.getBoundingClientRect();
        if (rect.width > 0 && rect.height > 0) return { x: rect.left, right: rect.right, y: rect.top + rect.height / 2 };
      }
    }
    throw new Error('Visible selection fixture was not found');
  }, text);
  await page.mouse.move(reverse ? bounds.right - 1 : bounds.x + 1, bounds.y);
  await page.mouse.down();
  await page.mouse.move(reverse ? bounds.x + 1 : bounds.right - 1, bounds.y, { steps: 12 });
  await page.mouse.up(); await delay(100);
}
let phase = "open existing session";
try {
  await page.goto(`${base}/?token=${token}&backend=${backend}&session=${sessionId}`, { waitUntil: "networkidle0" });
  await page.waitForFunction(() => document.querySelector('.native-agent-controls .terminal-status')?.textContent === 'running');
  await page.waitForSelector(textarea); await page.focus(textarea); await delay(200);
  const starts = (await events()).filter((event) => event.kind === (statePath ? "tty.start" : "start")).length;
  phase = "ordinary typing"; await reset(); await page.keyboard.type('Voice-Test 42!'); await check(phase, 'Voice-Test 42!');
  for (const text of ['Fictional dictated sentence.', 'Hello', '中文语音输入。']) {
    phase = 'accessibility dictation carries a full text payload in keyboard events'; await reset();
    await page.$eval(textarea, (element, text) => {
      const keyCode = text[0].toUpperCase().charCodeAt(0);
      element.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: text, keyCode, which: keyCode }));
      element.dispatchEvent(new KeyboardEvent('keypress', { bubbles: true, cancelable: true, key: text, keyCode, which: keyCode, charCode: keyCode }));
      element.value = text;
      element.dispatchEvent(new InputEvent('beforeinput', { bubbles: true, cancelable: true, composed: true, inputType: 'insertText', data: text }));
      element.dispatchEvent(new InputEvent('input', { bubbles: true, composed: true, inputType: 'insertText', data: text }));
      element.dispatchEvent(new KeyboardEvent('keyup', { bubbles: true, key: text, keyCode, which: keyCode }));
    }, text);
    await check(phase, text);
  }
  phase = 'a printable keydown before composition must not inject its Roman letter'; await reset();
  const delayedStartCdp = await page.createCDPSession();
  await delayedStartCdp.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'n', code: 'KeyN', windowsVirtualKeyCode: 78 });
  await delayedStartCdp.send('Input.imeSetComposition', { text: 'nihao', selectionStart: 5, selectionEnd: 5 });
  await delayedStartCdp.send('Input.insertText', { text: '你好' });
  await delayedStartCdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'n', code: 'KeyN', windowsVirtualKeyCode: 78 });
  await delayedStartCdp.detach(); await check(phase, '你好');
  phase = 'returning from a native window rebinds an input that DOM still considers focused';
  const rebound = await page.$eval(textarea, (element) => {
    element.focus(); let blurred = 0, focused = 0;
    const blur = () => blurred++, focus = () => focused++;
    element.addEventListener('blur', blur); element.addEventListener('focus', focus);
    window.dispatchEvent(new Event('blur')); window.dispatchEvent(new Event('focus'));
    element.removeEventListener('blur', blur); element.removeEventListener('focus', focus);
    return blurred === 1 && focused === 1 && document.activeElement === element;
  });
  results.push({ label: phase, matches: rebound }); if (!baseline) assert.equal(rebound, true, phase);
  phase = 'repeated real browser-tab focus changes keep Chinese input usable'; await reset();
  const otherTab = await browser.newPage();
  await otherTab.goto('about:blank'); await page.bringToFront();
  const tabCdp = await page.createCDPSession();
  for (let index = 0; index < 6; index++) {
    await otherTab.bringToFront(); await page.bringToFront();
    await tabCdp.send('Input.imeSetComposition', { text: 'ceshi', selectionStart: 5, selectionEnd: 5 });
    await tabCdp.send('Input.insertText', { text: '切换后中文。' }); await delay(30);
  }
  await tabCdp.detach(); await otherTab.close(); await check(phase, '切换后中文。'.repeat(6));
  for (const [key, expected] of [['ArrowLeft', '\x1b[D'], ['x', 'x']]) {
    phase = `a lost compositionend across native-window focus does not lock ${key}`; await reset();
    await page.$eval(textarea, (element) => {
      element.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
      element.value = 'unfinished';
      element.dispatchEvent(new CompositionEvent('compositionupdate', { bubbles: true, data: 'unfinished' }));
      window.dispatchEvent(new Event('blur')); window.dispatchEvent(new Event('focus'));
    });
    await page.keyboard.press(key); await check(phase, expected);
  }
  // End any browser preedit before the remaining cases, without reloading.
  await page.focus('[aria-label="Search sessions"]'); await page.focus(textarea);
  for (const [modifier, code, label] of [[undefined, 0, "ordinary IME"], ["Meta", 91, "dictation stopped with left Meta"],
    ["Meta", 93, "dictation stopped with right Meta"], ["Fn", 0, "dictation stopped with Fn"]]) {
    phase = label; await reset(); await compose("这是一次模拟语音输入，整句话只能出现一次。 🧪", modifier, code); await check(phase, "这是一次模拟语音输入，整句话只能出现一次。 🧪");
  }
  for (const side of ['left', 'right']) {
    phase = side === 'left' ? 'double left Option dictation commit' : 'held right Option dictation commit';
    await reset(); await optionDictation('松开语音快捷键后只提交一次。', side); await check(phase, '松开语音快捷键后只提交一次。');
  }
  const replayText = '语音结束后点击鼠标，不应重新输入整句话。';
  phase = 'delayed compositionend after a mouse click'; await reset();
  await optionDictation(replayText, 'left'); await delay(250); await clickTerminal();
  await page.$eval(textarea, (element, text) => element.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, composed: true, data: text })), replayText);
  await check(phase, replayText);
  phase = 'delayed final input event after a mouse click'; await reset();
  await optionDictation(replayText, 'right'); await delay(250); await clickTerminal();
  await page.$eval(textarea, (element, text) => element.dispatchEvent(new InputEvent('input', { bubbles: true, composed: true, inputType: 'insertText', data: text })), replayText);
  await check(phase, replayText);
  phase = 'direct voice insertion followed by a click and orphan compositionend'; await reset();
  await page.$eval(textarea, (element, text) => {
    element.focus(); element.value = text;
    element.dispatchEvent(new InputEvent('input', { bubbles: true, composed: true, inputType: 'insertText', data: text }));
  }, replayText);
  await delay(250); await clickTerminal();
  await page.$eval(textarea, (element, text) => element.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, composed: true, data: text })), replayText);
  await check(phase, replayText);
  phase = 'two equal direct dictation edits are both preserved'; await reset();
  for (let index = 0; index < 2; index++) {
    await page.$eval(textarea, (element) => {
      element.focus(); element.value = '独立的一句话。';
      element.dispatchEvent(new InputEvent('input', { bubbles: true, composed: true, inputType: 'insertText', data: '独立的一句话。' }));
    });
    await delay(80); await clickTerminal();
  }
  await check(phase, '独立的一句话。独立的一句话。');
  phase = 'real Chromium IME commit and a later physical click'; await reset(); await page.focus(textarea);
  const cdp = await page.createCDPSession();
  await cdp.send('Input.imeSetComposition', { text: replayText, selectionStart: replayText.length, selectionEnd: replayText.length });
  await cdp.send('Input.insertText', { text: replayText }); await delay(250); await clickTerminal(); await cdp.detach();
  await check(phase, replayText);
  phase = 'native Chromium preedit is visible at a usable input target'; await reset();
  const visibleCdp = await page.createCDPSession();
  await visibleCdp.send('Input.imeSetComposition', { text: 'zhongwen', selectionStart: 8, selectionEnd: 8 });
  await page.waitForFunction(() => document.querySelector('.native-session-output .composition-view.active')?.textContent === 'zhongwen');
  const inputBounds = await page.$eval(textarea, (element) => { const r = element.getBoundingClientRect(); return { width: r.width, height: r.height }; });
  assert.ok(inputBounds.width >= 1 && inputBounds.height >= 1, 'desktop IMEs need a nonzero input rectangle');
  await page.screenshot({ path: `/tmp/aw-ime-active-${backend}.png` });
  await visibleCdp.send('Input.imeSetComposition', { text: '中文', selectionStart: 2, selectionEnd: 2 });
  await visibleCdp.send('Input.insertText', { text: '中文' }); await visibleCdp.detach(); await check(phase, '中文');
  phase = 'a completed voice commit survives an immediate focus change'; await reset();
  await page.$eval(textarea, (element) => {
    element.focus();
    element.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
    element.value = '语音结束立即点击也不能丢失。';
    element.dispatchEvent(new CompositionEvent('compositionupdate', { bubbles: true, data: element.value }));
    element.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: element.value }));
    element.blur(); element.focus();
  });
  await check(phase, '语音结束立即点击也不能丢失。');
  phase = 'blur preserves the final commit when DOM replacement follows compositionend'; await reset();
  await page.$eval(textarea, (element) => {
    element.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
    element.value = 'nihao';
    element.dispatchEvent(new CompositionEvent('compositionupdate', { bubbles: true, data: 'nihao' }));
    element.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '你好' }));
    element.blur(); element.focus();
  });
  await check(phase, '你好');
  phase = 'two committed phrases in the same turn are both delivered before blur'; await reset();
  await page.$eval(textarea, (element) => {
    for (const text of ['第一句。', '第二句。']) {
      element.setSelectionRange(element.value.length, element.value.length);
      element.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
      element.value += text;
      element.dispatchEvent(new CompositionEvent('compositionupdate', { bubbles: true, data: text }));
      element.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: text }));
    }
    element.blur(); element.focus();
  });
  await check(phase, '第一句。第二句。');
  phase = 'cancelled composition sends no preedit letters'; await reset();
  const cancelledCdp = await page.createCDPSession();
  await cancelledCdp.send('Input.imeSetComposition', { text: 'nihao', selectionStart: 5, selectionEnd: 5 });
  await cancelledCdp.send('Input.imeSetComposition', { text: '', selectionStart: 0, selectionEnd: 0 });
  await cancelledCdp.detach(); await check(phase, '');
  phase = 'whole-field replacement after a previous commit keeps all new characters'; await reset();
  await page.$eval(textarea, (element) => {
    element.value = 'previous'; element.setSelectionRange(element.value.length, element.value.length);
    element.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
    element.value = '新的完整提交';
    element.dispatchEvent(new CompositionEvent('compositionupdate', { bubbles: true, data: element.value }));
    element.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: element.value }));
  });
  await check(phase, '新的完整提交');
  for (const [initial, final, expected] of [['left-tail', 'left-中文tail', '中文'], ['left-tail', '新的tail', '新的tail']]) {
    phase = expected === '中文' ? 'composition preserves surrounding textarea context' : 'whole-field replacement keeps a coincidental suffix'; await reset();
    await page.$eval(textarea, (element, { initial, final, expected }) => {
      element.value = initial; element.setSelectionRange(5, 5);
      element.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
      element.value = final;
      element.dispatchEvent(new CompositionEvent('compositionupdate', { bubbles: true, data: expected }));
      element.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: expected }));
    }, { initial, final, expected });
    await check(phase, expected);
  }
  phase = 'composition keystrokes with ordinary key codes stay with the IME'; await reset();
  await page.$eval(textarea, async (element) => {
    element.focus();
    element.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
    element.value = 'ni';
    element.dispatchEvent(new CompositionEvent('compositionupdate', { bubbles: true, data: 'ni' }));
    await new Promise((resolve) => setTimeout(resolve, 10));
    element.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'h', code: 'KeyH', keyCode: 72, which: 72, isComposing: true }));
    element.value = '你好';
    element.dispatchEvent(new CompositionEvent('compositionupdate', { bubbles: true, data: '你好' }));
    element.dispatchEvent(new InputEvent('input', { bubbles: true, composed: true, inputType: 'insertCompositionText', isComposing: true, data: '你好' }));
    await new Promise((resolve) => setTimeout(resolve, 10));
    element.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '你好' }));
    element.dispatchEvent(new KeyboardEvent('keyup', { bubbles: true, key: 'h', code: 'KeyH', keyCode: 72, which: 72 }));
  });
  await check(phase, '你好');
  phase = 'IME punctuation after a system input-source shortcut without keyup'; await reset();
  await page.$eval(textarea, (element) => element.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'Control', code: 'ControlLeft', keyCode: 17, which: 17, ctrlKey: true })));
  const shortcutCdp = await page.createCDPSession();
  await shortcutCdp.send('Input.insertText', { text: '，。' }); await shortcutCdp.detach();
  await check(phase, '，。');
  await page.$eval(textarea, (element) => element.dispatchEvent(new KeyboardEvent('keyup', { bubbles: true, key: 'Control', code: 'ControlLeft', keyCode: 17, which: 17 })));
  phase = 'an interrupted composition can recover after leaving and returning to the input'; await reset();
  await page.$eval(textarea, (element) => {
    element.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
    element.value = 'unfinished';
    element.dispatchEvent(new CompositionEvent('compositionupdate', { bubbles: true, data: 'unfinished' }));
  });
  await page.focus('[aria-label="Search sessions"]'); await delay(30); await clickTerminal();
  const recoveredCdp = await page.createCDPSession();
  await recoveredCdp.send('Input.insertText', { text: '恢复中文。' }); await recoveredCdp.detach();
  await check(phase, '恢复中文。');
  phase = 'candidate confirmation does not submit an Enter to the CLI'; await reset();
  await page.$eval(textarea, async (element) => {
    element.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
    element.value = '测试';
    element.dispatchEvent(new CompositionEvent('compositionupdate', { bubbles: true, data: '测试' }));
    await new Promise((resolve) => setTimeout(resolve, 10));
    element.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'Enter', code: 'Enter', keyCode: 13, which: 13, isComposing: true }));
    element.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '测试' }));
    element.dispatchEvent(new KeyboardEvent('keyup', { bubbles: true, key: 'Enter', code: 'Enter', keyCode: 13, which: 13 }));
  });
  await check(phase, '测试');
  phase = 'repeated Chromium IME, English and punctuation edits without refreshing'; await reset();
  const repeatedCdp = await page.createCDPSession();
  for (let index = 0; index < 12; index++) {
    await repeatedCdp.send('Input.imeSetComposition', { text: 'nihao', selectionStart: 5, selectionEnd: 5 });
    await repeatedCdp.send('Input.imeSetComposition', { text: '你好', selectionStart: 2, selectionEnd: 2 });
    await repeatedCdp.send('Input.insertText', { text: '你好' });
    await delay(20); await page.keyboard.type('A ');
    await repeatedCdp.send('Input.insertText', { text: '，' }); await delay(20);
  }
  await repeatedCdp.detach(); await check(phase, '你好A ，'.repeat(12));
  // Use the browser's focused element for the next IME edit. Do not refocus
  // the intended textarea in between: that would conceal the reported failure.
  for (const [key, reverse] of [['Backspace', false], ['Delete', true]]) {
    // Put each visible selection fixture on its own line, including after the
    // repeated IME stress case; a marker split across a soft wrap is not one row.
    await page.keyboard.press('Enter'); await delay(60);
    phase = `mouse drag selection, ${key}, then another IME edit without refocusing`;
    const marker = `SelectionFixture${key}`;
    const editCdp = await page.createCDPSession();
    await editCdp.send('Input.insertText', { text: marker });
    await page.waitForFunction((marker) => document.querySelector('.native-session-output .xterm-rows')?.textContent.includes(marker), {}, marker);
    await dragVisibleText(marker, reverse);
    const selected = await page.$eval('.native-session-output .xterm-selection', (element) => element.childElementCount > 0);
    assert.equal(selected, true, `${phase}: the real mouse drag must form a terminal selection`);
    const beforeDelete = await page.$eval(textarea, (element) => document.activeElement === element);
    await reset(); await page.keyboard.press(key);
    const afterDelete = await page.$eval(textarea, (element) => document.activeElement === element);
    results.push({ label: `${phase}: focus`, matches: beforeDelete && afterDelete });
    if (!baseline) assert.equal(beforeDelete && afterDelete, true, phase);
    const nextText = 'Next dictated edit.';
    await editCdp.send('Input.imeSetComposition', { text: nextText, selectionStart: nextText.length, selectionEnd: nextText.length });
    await editCdp.send('Input.insertText', { text: nextText }); await editCdp.detach();
    await check(phase, (key === 'Backspace' ? '\x7f' : '\x1b[3~') + nextText);
  }
  phase = "two intentionally identical utterances"; await reset();
  await optionDictation("继续检查。", "left"); await optionDictation("继续检查。", "right"); await check(phase, "继续检查。继续检查。");
  phase = "typing immediately after dictation"; await reset(); await compose("语音结束。", "Meta", 93); await page.keyboard.type('next'); await check(phase, "语音结束。next");
  phase = "duplicate IME key notifications"; await reset();
  await page.$eval(textarea, async (element) => {
    const prefix = element.value;
    for (let index = 0; index < 2; index++) element.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'Process', keyCode: 229, which: 229 }));
    element.value = prefix + '语音提交。';
    element.dispatchEvent(new InputEvent('input', { bubbles: true, composed: true, inputType: 'insertText', data: '语音提交。' }));
    element.dispatchEvent(new KeyboardEvent('keyup', { bubbles: true, key: 'Process', keyCode: 229, which: 229 }));
    await new Promise((resolve) => setTimeout(resolve, 20));
  });
  await check(phase, "语音提交。");
  phase = 'IME key notification plus a non-composed text event'; await reset();
  await page.$eval(textarea, async (element) => {
    element.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'Process', keyCode: 229, which: 229 }));
    element.value += 'Mixed event commit.';
    element.dispatchEvent(new InputEvent('input', { bubbles: true, composed: false, inputType: 'insertText', data: 'Mixed event commit.' }));
    await new Promise((resolve) => setTimeout(resolve, 20));
    element.dispatchEvent(new KeyboardEvent('keyup', { bubbles: true, key: 'Process', keyCode: 229, which: 229 }));
  });
  await check(phase, 'Mixed event commit.');
  phase = 'legacy keypress during a composition commit'; await reset();
  await page.$eval(textarea, async (element) => {
    element.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
    element.value += 'Legacy commit.';
    element.dispatchEvent(new CompositionEvent('compositionupdate', { bubbles: true, data: 'Legacy commit.' }));
    await new Promise((resolve) => setTimeout(resolve, 0));
    element.dispatchEvent(new KeyboardEvent('keypress', { bubbles: true, key: 'L', keyCode: 0, charCode: 76, which: 76, isComposing: true }));
    element.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: 'Legacy commit.' }));
    await new Promise((resolve) => setTimeout(resolve, 20));
  });
  await check(phase, 'Legacy commit.');
  phase = "Shift+Enter stays a newline"; await reset(); await page.focus(textarea);
  await page.keyboard.down('Shift'); await page.keyboard.press('Enter'); await page.keyboard.up('Shift');
  await check(phase, backend === 'codex' ? '\x1b[13;2u' : '\n');
  for (const [modifier, code] of [['Meta', 91], ['Fn', 0], ['Alt', 18]]) {
    phase = `${modifier} key release restores terminal focus`;
    const focused = await page.$eval(textarea, (element, { modifier, code }) => {
      element.focus(); element.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: modifier, keyCode: code, which: code }));
      element.blur(); element.dispatchEvent(new KeyboardEvent('keyup', { bubbles: true, key: modifier, keyCode: code, which: code }));
      return document.activeElement === element;
    }, { modifier, code });
    results.push({ label: phase, matches: focused }); if (!baseline) assert.equal(focused, true, phase);
  }
  phase = 'Option restores a previously focused terminal after OS dictation';
  const optionFocus = await page.$eval(textarea, (element) => {
    element.focus(); element.blur();
    document.body.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'Alt', code: 'AltLeft', keyCode: 18, which: 18 }));
    return document.activeElement === element;
  });
  results.push({ label: phase, matches: optionFocus }); if (!baseline) assert.equal(optionFocus, true);
  phase = 'window focus returns to the previously active terminal';
  const windowFocus = await page.$eval(textarea, (element) => {
    element.focus(); element.blur(); window.dispatchEvent(new Event('focus'));
    return document.activeElement === element;
  });
  results.push({ label: phase, matches: windowFocus }); if (!baseline) assert.equal(windowFocus, true, phase);
  phase = 'Option never steals focus from a text field'; await page.focus('[aria-label="Search sessions"]');
  await page.$eval('[aria-label="Search sessions"]', (element) => {
    element.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'Alt', keyCode: 18, which: 18 }));
    element.dispatchEvent(new KeyboardEvent('keyup', { bubbles: true, key: 'Alt', keyCode: 18, which: 18 }));
  });
  assert.equal(await page.$eval('[aria-label="Search sessions"]', (element) => document.activeElement === element), true);
  phase = 'window focus must not steal search focus';
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  assert.equal(await page.$eval('[aria-label="Search sessions"]', (element) => document.activeElement === element), true);
  phase = 'double clicking the terminal focuses its input';
  const point = await page.$eval('.native-session-output .xterm-screen', (element) => {
    const bounds = element.getBoundingClientRect(); return { x: bounds.left + 10, y: bounds.bottom - 10 };
  });
  await page.mouse.click(point.x, point.y, { clickCount: 2 });
  assert.equal(await page.$eval(textarea, (element) => document.activeElement === element), true);
  if (!baseline) {
    phase = 'Option keeps focus with the last used Shell pane';
    await page.click('[aria-label="Toggle shell"]');
    await page.waitForFunction(() => document.querySelector('.native-shell-controls .terminal-status')?.textContent === 'running');
    const shellTextarea = '.native-project-shell .xterm-helper-textarea';
    assert.equal(await page.$eval(shellTextarea, (element) => {
      element.focus(); element.blur();
      document.body.dispatchEvent(new KeyboardEvent('keyup', { bubbles: true, key: 'Alt', code: 'AltRight', keyCode: 18, which: 18 }));
      return document.activeElement === element;
    }), true);
    assert.equal(await page.$eval(textarea, (element) => document.activeElement === element), false);
    phase = 'Chinese IME edits in Shell stay in Shell';
    await page.evaluate(() => { window.__compositionInputs = []; window.__compositionShellInputs = []; });
    const shellCdp = await page.createCDPSession();
    await shellCdp.send('Input.imeSetComposition', { text: 'zhongwen', selectionStart: 8, selectionEnd: 8 });
    await shellCdp.send('Input.insertText', { text: '中文草稿' }); await shellCdp.detach();
    await page.waitForFunction(() => document.querySelector('.native-project-shell .xterm-rows')?.textContent.includes('中文草稿'));
    assert.deepEqual(await page.evaluate(() => window.__compositionShellInputs), ['中文草稿']);
    assert.deepEqual(await page.evaluate(() => window.__compositionInputs), []);
    await page.keyboard.down('Control'); await page.keyboard.press('KeyU'); await page.keyboard.up('Control');
    await page.click('[aria-label="Toggle shell"]');
    phase = 'Option returns to Agent CLI after explicitly focusing it';
    assert.equal(await page.$eval(textarea, (element) => {
      element.focus(); element.blur();
      document.body.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'Alt', code: 'AltLeft', keyCode: 18, which: 18 }));
      return document.activeElement === element;
    }), true);
    phase = 'input trace is absent unless explicitly enabled';
    assert.equal(await page.$('button::-p-text(Input trace)'), null);
    await page.goto(`${base}/?token=${token}&backend=${backend}&session=${sessionId}&inputDebug=1`, { waitUntil: 'networkidle0' });
    await page.waitForFunction(() => document.querySelector('.native-agent-controls .terminal-status')?.textContent === 'running');
    phase = 'opt-in input trace contains only bounded metadata';
    const privateFixture = 'Fictional private sentence for a metadata-only check.';
    await page.focus(textarea); await reset(); await compose(privateFixture); await check(phase, privateFixture);
    await page.$eval(textarea, (element) => {
      for (let index = 0; index < 400; index++) element.dispatchEvent(new KeyboardEvent('keyup', { bubbles: true, key: 'Control', code: 'ControlLeft', keyCode: 17 }));
    });
    await page.click('button::-p-text(Input trace)');
    const raw = await page.$eval('[aria-label="Input trace report"]', (element) => element.value);
    assert.equal(raw.includes(privateFixture), false);
    assert.equal(raw.includes(sessionId), false);
    assert.equal(raw.includes(token), false);
    assert.equal(raw.includes(base), false);
    const report = JSON.parse(raw);
    assert.equal(report.format, 'terminal-input-v3'); assert.equal(report.channel, 'terminal');
    assert.equal(report.events.length, 320);
    const allowed = new Set(['ms', 'type', 'focus', 'pageFocused', 'visible', 'valueLength', 'selectionLength', 'target', 'trusted', 'key', 'side', 'imeKey', 'isComposing', 'alt', 'meta', 'ctrl', 'dataLength', 'matchesLastSend', 'inputType', 'composed', 'kind']);
    for (const event of report.events) for (const name of Object.keys(event)) assert.ok(allowed.has(name), `Unexpected trace field ${name}`);
    assert.equal(await page.$eval('[aria-label="Input trace report"]', (element) => element.readOnly), true);
    await page.click('.terminal-input-trace button::-p-text(Close)');
    assert.equal(await page.$('[aria-label="Input trace report"]'), null);
  }
  assert.equal((await events()).filter((event) => event.kind === (statePath ? "tty.start" : "start")).length, starts);
  if (nativeBefore) assert.equal(await readFile(statePath, "utf8"), nativeBefore);
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ backend, baseline, results }));
  if (baseline) assert.ok(results.some((item) => !item.matches), "baseline should reproduce the reported duplicate input");
} catch (error) {
  await page.screenshot({ path: `/tmp/aw-composition-failure-${backend}.png` }).catch(() => undefined);
  throw new Error(`Composition browser phase: ${backend} ${phase}`, { cause: error });
} finally {
  await writeFile(`/tmp/aw-composition-${baseline ? "baseline" : "result"}-${backend}.json`, JSON.stringify({ backend, baseline, phase, results }, null, 2));
  await browser.close();
}
