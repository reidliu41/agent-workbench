import assert from "node:assert/strict";
import headless from "@xterm/headless";
import { agentCommands, matchesComposer } from "../apps/web/src/terminalShortcuts.ts";
import { createMenuController, readAgentMenu } from "../apps/web/src/terminalMenus.ts";

const terminal = new headless.Terminal({ cols: 80, rows: 16, allowProposedApi: true });
const write = text => new Promise(resolve => terminal.write(text, resolve));
const at = (row, col = 1) => "\x1b[" + row + ";" + col + "H";
const reset = "\x1b[?2004h\x1b[2J";
const dim = "\x1b[2mAsk Codex to do anything\x1b[0m";
const prompts = {
  codex: { prefix: "› ", border: "", hint: dim, model: "/model" },
  claude: { prefix: "❯\u00a0", border: "─".repeat(80), hint: "", model: "/model" },
  opencode: { prefix: " ┃  ", border: " ┃", hint: "\x1b[90mAsk anything…\x1b[0m", model: "/models" },
};

try {
  assert.deepEqual(agentCommands("unsupported"), []);
  for (const [backend, { prefix, border, hint, model }] of Object.entries(prompts)) {
    const frame = reset + at(9) + border + at(11) + border +
      (backend === "opencode" ? at(12) + " ┃  Build" + at(13) + " ╹▀▀▀" : "");
    const cursor = at(10, 1 + prefix.length);
    const idle = at(10) + prefix + hint + cursor;
    const matches = command => matchesComposer(terminal, backend, command);
    assert.deepEqual(agentCommands(backend), ["/status", model]);
    await write(frame + idle);
    assert.ok(matches(), backend + " idle prompt");
    if (backend === "codex") {
      await write(frame + at(9) + " ⠈  ⡀" + at(11) + "    ⢀" + at(10) + "›⠁" + dim + "   ⠂" + cursor);
      assert.ok(matches(), "animated empty prompt");
      await write(frame + at(10) + "› ⠁" + cursor);
      assert.ok(!matches(), "user-entered Braille is a draft");
    }
    if (backend === "opencode") {
      await write(frame + at(12) + " ┃  Shell" + at(10) + prefix);
      assert.ok(!matches(), "OpenCode shell mode");
    }
    await write("\x1b[?2004l");
    assert.ok(!matches(), "reject a plain shell");
    await write(frame + at(10) + prefix + "未发送的草稿" + cursor);
    assert.ok(!matches(), "draft with cursor at start");
    await write(frame + idle + at(11) + "second line" + cursor);
    assert.ok(!matches(), "multiline draft");
    for (const warning of ["Working (esc to interrupt)", "Do you want to proceed?", "Back to bottom"]) {
      await write(frame + at(6) + warning + idle);
      assert.ok(!matches(), warning);
    }
    for (const command of agentCommands(backend)) {
      const input = at(10) + prefix + command;
      const selected = at(7) + (backend === "claude" ? "  " : "") + prefix.trim() + " " + command + "  Open menu";
      await write(frame + input);
      assert.ok(!matches(command), "echo without a menu");
      await write(frame + at(7) + command + "  quoted in output" + input);
      assert.ok(!matches(command), "previous output must not confirm a command");
      if (backend === "claude") {
        await write(frame + at(7) + "❯ " + command + input);
        assert.ok(!matches(command), "a previous Claude turn is not a suggestion");
        await write(frame + at(12) + "  ❯ " + command + "  Open menu" + input);
        assert.ok(matches(command), "scrolling Claude offers " + command + " below the composer");
      }
      await write(frame + selected + input + "x");
      assert.ok(!matches(command), "typing cancels a shortcut");
      await write(frame + selected + input);
      assert.ok(matches(command), backend + " confirms " + command);
      assert.ok(!matches(), "no double dispatch while editing the command");
    }
  }
  const sent = [];
  let menu, working = false;
  const controller = createMenuController(terminal, "codex", {
    input: data => sent.push(data), blocked: allowWorking => working && !allowWorking, onChange: next => { menu = next; },
  });
  const frame = async screen => {
    await write(reset + screen);
    controller.parsed();
    await Promise.resolve();
  };
  const prompt = at(10) + "› " + dim + at(10, 3);
  const status = at(8) + "  >_ Session status" + at(15) + "  ←/→ tabs · esc close";
  const choices = highlighted => at(6) + "  Select Model and Effort" +
    at(9) + (highlighted === 0 ? "›" : " ") + " 1. First model (current)   Example" +
    at(10) + (highlighted === 1 ? "›" : " ") + " 2. Second model           Example" +
    at(15) + "  enter select · esc back";
  const levels = at(6) + "  Select Reasoning Level for Second model" + at(9) +
    "› 1. Low (default)" + at(10) + "  2. Medium" + at(15) + "  enter default · s session · esc back";
  await frame(prompt);
  const open = controller.run("/status");
  await frame(at(7) + "› /status  Show status" + at(10) + "› /status");
  await frame(status);
  assert.equal(await open, undefined);
  assert.equal(menu.kind, "status");
  const close = controller.run("/status");
  await frame(prompt);
  assert.equal(await close, undefined);
  assert.equal(menu, undefined);
  assert.deepEqual(sent.splice(0), ["/status", "\r", "\x1b"]);

  // Codex leaves the composer in place while scrolling. Its history
  // banner disappears during command completion, but the footer remains.
  const history = at(8) + "    ↓ Back to bottom · esc " + at(16) + "  enter/esc latest · ? shortcuts";
  await frame("\x1b[?1049h" + history + prompt);
  const fromHistory = controller.run("/status");
  assert.deepEqual(sent, ["/status"], "open in place without jumping to the latest message");
  await frame(at(16) + "  esc latest" + at(10) + "› /status");
  assert.deepEqual(sent, ["/status"], "still require a live command suggestion");
  await frame(at(16) + "  esc latest" + at(7) + "› /status  Show status" + at(10) + "› /status");
  await frame(status);
  assert.equal(await fromHistory, undefined);
  assert.equal(menu.kind, "status");
  const toHistory = controller.run("/status");
  await frame(history + prompt);
  assert.equal(await toHistory, undefined);
  assert.equal(menu, undefined);
  assert.deepEqual(sent.splice(0), ["/status", "\r", "\x1b"]);
  // On phones the history hint can change when the wrapped slash menu opens.
  const earlier = at(16) + "  Earlier messages available. esc latest";
  const wrapped = at(4) + "› /status      show current session" +
    at(5) + "               configuration and token" + at(6) + "               usage" +
    at(7) + "  /statusline  configure which items appear" + at(8) + "               in the status line";
  const echo = at(10) + "› /status";
  const mobileStatus = controller.run("/status");
  await frame(earlier + at(7) + "› /statusline  configure" + echo);
  assert.deepEqual(sent, ["/status"], "never confirm the similarly named command");
  await frame(earlier + wrapped + echo);
  assert.deepEqual(sent, ["/status", "\r"], "confirm the exact wrapped suggestion with the mobile history footer");
  await frame(status);
  assert.equal(await mobileStatus, undefined);
  const closeMobileStatus = controller.run("/status");
  await frame(earlier + prompt);
  assert.equal(await closeMobileStatus, undefined);
  assert.deepEqual(sent.splice(0), ["/status", "\r", "\x1b"]);
  assert.ok(matchesComposer(terminal, "codex", "", "/status"));
  await frame(earlier + wrapped + at(10) + "› /status extra" + at(10, 10));
  assert.ok(!matchesComposer(terminal, "codex", "/status"), "never submit extra draft text");
  await frame(at(16) + "  unknown prompt. esc latest" + wrapped + echo);
  assert.ok(!matchesComposer(terminal, "codex", "/status"), "only accept a known history hint");
  await frame(history + at(16) + "  Find · ctrl+p older · ctrl+n newer · esc latest" + prompt);
  const fromFind = controller.run("/status");
  assert.deepEqual(sent, ["\x1b[1;5F"], "exit accepted Find results before requesting suggestions");
  await frame(prompt);
  await frame(at(7) + "› /status  Show status" + at(10) + "› /status");
  await frame(status);
  assert.equal(await fromFind, undefined);
  assert.deepEqual(sent.splice(0), ["\x1b[1;5F", "/status", "\r"]);
  await frame(prompt);
  const updated = at(8) + "  New activity · ↓ Back to bottom · esc " + at(16) + "  New activity · enter/esc latest · ? shortcuts";
  const progress = at(6) + "• Working (1s • esc to interrupt)";
  const styled = at(10) + "\x1b[48;5;236m› " + dim;
  const rules = at(9) + "─".repeat(80) + at(11) + "─".repeat(80);
  // With history visible the cursor may point at the transcript, while
  // the live empty prompt and completion list still work in place.
  const modelEcho = at(16) + "  esc latest" + at(10) + "› /model";
  const modelSuggestion = at(7) + "› /model  Choose model and reasoning effort";
  const sessionLevels = levels.replace("enter default · s session", "enter session");
  for (const action of ["/model", "preview-models"]) {
    await frame(at(3) + "Back to bottom in earlier output" + updated + styled + at(1, 4));
    const fromHistory = controller.run(action);
    assert.deepEqual(sent, ["/model"], "keep the reading position on a verified empty prompt");
    await frame(at(4) + "› /model" + modelEcho);
    assert.deepEqual(sent, ["/model"], "a previous question is not a live suggestion");
    await frame(modelSuggestion + modelEcho);
    await frame(choices(1));
    assert.equal(await fromHistory, undefined);
    assert.deepEqual(sent.splice(0), ["/model", "\r"]);
    const chooseModel = controller.run({ menu, index: 1 });
    await frame(sessionLevels);
    assert.equal(await chooseModel, undefined);
    assert.equal(menu.kind, "effort");
    assert.equal(menu.sessionKey, "\r");
    assert.equal(controller.enterKey(), "\r");
    assert.deepEqual(sent.splice(0), ["\r"], "still wait for an explicit level");
    const apply = controller.run({ menu, index: 0 });
    await frame(prompt);
    assert.equal(await apply, undefined);
    assert.deepEqual(sent.splice(0), ["\r"], "use Enter only when Codex binds it to this session");
  }
  await frame(levels.replace(" · s session", ""));
  assert.equal(readAgentMenu(terminal, "codex"), undefined, "never apply a default-only binding");
  await frame(at(8) + "overlay    ↓ Back to bottom · esc" + styled + at(1, 4));
  await controller.run("preview-models");
  assert.deepEqual(sent, [], "hover cannot move an obscured history view");
  const revealModel = controller.run("/model");
  assert.deepEqual(sent, ["\x1b[1;5F"]);
  await frame(prompt);
  await frame(modelSuggestion + at(10) + "› /model");
  await frame(choices(1));
  assert.equal(await revealModel, undefined);
  assert.deepEqual(sent.splice(0), ["\x1b[1;5F", "/model", "\r"]);
  await frame(prompt);
  await frame(history + styled + at(1, 4));
  let ready = false;
  const lesson = controller.prepareLesson().then(() => { ready = true; });
  assert.deepEqual(sent.splice(0), ["\x1b[1;5F"]);
  await frame(at(1) + "Redrawing transcript…");
  assert.equal(ready, false, "the redraw must reveal an empty composer before Learn can send");
  await frame(prompt);
  await lesson;
  assert.equal(ready, true);
  for (const view of [progress + prompt, at(10) + "› draft" + at(10, 3), at(7) + "Would you like to run" + prompt]) {
    await frame(view);
    await assert.rejects(controller.prepareLesson());
  }
  await frame(history + styled + at(1, 4));
  const cancelled = assert.rejects(controller.prepareLesson());
  controller.cancel();
  await cancelled;
  assert.deepEqual(sent.splice(0), ["\x1b[1;5F"], "cancelled Learn must never send a prompt or Enter");
  await frame(updated + rules + prompt);
  const ruled = controller.run("/status");
  assert.deepEqual(sent, ["/status"]);
  await frame(rules + at(7) + "› /status   Inspect session" + at(10) + "› /status");
  await frame(status);
  assert.equal(await ruled, undefined);
  assert.deepEqual(sent.splice(0), ["/status", "\r"]);
  await frame(at(8) + "overlay    ↓ Back to bottom · esc" + styled + at(1, 4));
  const restore = controller.run("/status");
  assert.deepEqual(sent, ["\x1b[1;5F"]);
  await frame(at(10) + "› unfinished");
  assert.match(await restore, /empty Codex/);
  assert.deepEqual(sent.splice(0), ["\x1b[1;5F"], "restoring history must not submit an unseen draft");
  await frame(at(8) + "overlay    ↓ Back to bottom · esc" + styled + at(1, 4));
  const restored = controller.run("/status");
  await frame(prompt);
  await frame(at(7) + "› /status  Show status" + at(10) + "› /status");
  await frame(status);
  assert.equal(await restored, undefined);
  assert.deepEqual(sent.splice(0), ["\x1b[1;5F", "/status", "\r"]);
  await frame(at(3) + "Back to bottom in earlier output" + history + at(16) + "← for agents · enter/esc latest · ? shortcuts" + styled + at(1, 4));
  const previous = controller.run("/status");
  await frame(at(3) + "Back to bottom in earlier output" + at(7) + "› /status  Show status" + at(10) + "› /status");
  await frame(status);
  assert.equal(await previous, undefined);
  assert.deepEqual(sent.splice(0), ["/status", "\r"], "older transcript text cannot block the live prompt");
  await frame(history + styled + at(1, 4));
  assert.ok(matchesComposer(terminal, "codex", "", "/status"), "a hidden cursor left in history can use the anchored empty prompt");
  await frame(at(2) + "› older message" + at(6) + "  + const n = 1" + history + prompt + at(2, 3));
  assert.ok(matchesComposer(terminal, "codex", "", "/status"), "a stale cursor on an older turn and a default-background prompt still use the live history footer");
  await frame(history + at(10) + "\x1b[48;5;236m› draft\x1b[0m" + at(1, 4));
  assert.match(await controller.run("/status"), /empty Codex/);
  assert.deepEqual(sent, [], "Status must not move the caret or submit a scrolled draft");
  await frame(history + styled + at(2) + "Find: sample");
  assert.ok(!matchesComposer(terminal, "codex", "", "/status"), "never type into live Find");
  await frame(history + at(10) + "\x1b[48;5;236m› draft\x1b[0m" + at(1, 4));
  assert.ok(!matchesComposer(terminal, "codex", "", "/status"), "a stale cursor cannot bypass a draft");
  for (const banner of ["", history, updated]) {
    working = true;
    await frame(at(2) + "  >_ Session status" + banner + progress + prompt);
    assert.match(await controller.run("/model"), /idle CLI/);
    await controller.run("preview-models");
    assert.deepEqual(sent, [], "model actions must stay disabled during a turn");
    const inspect = controller.run("/status");
    assert.deepEqual(sent, ["/status"]);
    await frame(progress + at(3) + "› /status" + at(10) + "› /status");
    assert.deepEqual(sent, ["/status"], "a previous user message is not a command suggestion");
    await frame(progress + at(7) + "› /status      show current session configuration" + at(8) + "  /statusline  configure" +
      at(16) + (banner ? "  New activity · esc latest" : "  tab to queue") + at(10) + "› /status");
    await frame(status);
    assert.equal(await inspect, undefined);
    assert.equal(menu.kind, "status");
    const dismiss = controller.run("/status");
    await frame(banner + progress + prompt);
    assert.equal(await dismiss, undefined);
    assert.deepEqual(sent.splice(0), ["/status", "\r", "\x1b"], "close only a confirmed dialog, even while working");
  }
  const unsafeScreens = [at(10) + "› draft", at(6) + "Esc to cancel" + prompt,
    at(6) + "Do you want to proceed?" + prompt, at(10) + "Find: history"];
  for (const screen of unsafeScreens) {
    await frame(history + screen);
    assert.match(await controller.run("/status"), /empty Codex prompt/);
    assert.deepEqual(sent, [], "reading history never bypasses the composer guards");
  }
  working = false;
  for (const screen of unsafeScreens) {
    await frame(history + screen);
    await controller.run("preview-models");
    assert.match(await controller.run("/model"), /idle CLI/);
    assert.deepEqual(sent, [], "Model must not touch drafts, dialogs or live Find in history");
  }

  await frame("\x1b[?1049l" + at(16) + "\r\n".repeat(20) + prompt);
  terminal.scrollToTop();
  assert.ok(terminal.buffer.active.viewportY < terminal.buffer.active.baseY);
  await controller.run("preview-models");
  assert.equal(terminal.buffer.active.viewportY, 0, "hover leaves local scrollback alone");
  assert.deepEqual(sent, []);
  const local = controller.run("/status");
  assert.equal(terminal.buffer.active.viewportY, terminal.buffer.active.baseY);
  await frame(at(7) + "› /status  Show status" + at(10) + "› /status");
  await frame(status);
  assert.equal(await local, undefined);
  await frame(prompt);
  assert.deepEqual(sent.splice(0), ["/status", "\r"]);

  await frame(choices(0));
  assert.equal(controller.enterKey(), "\r", "native keyboard control before opening the picker");
  await controller.run("preview-models");
  await controller.run("dismiss-models");
  assert.deepEqual(sent, [], "hover leaves manually opened CLI menus alone");
  await controller.run("/model"); // Adopt a menu restored from the existing PTY.
  assert.equal(menu.options[0].current, true);
  assert.equal(controller.enterKey(), "\r", "Enter opens effort selection");
  const click = controller.run({ menu, index: 1 });
  assert.equal(controller.enterKey(), undefined, "ignore duplicate Enter during mouse navigation");
  assert.deepEqual(sent, ["\x1b[B"], "do not send Enter before the native highlight moves");
  await frame(choices(1));
  await frame(levels.replace("enter default · s session", "enter select"));
  assert.deepEqual(sent, ["\x1b[B", "\r"], "wait for the reasoning footer on a split redraw");
  await frame(levels);
  assert.equal(await click, undefined);
  assert.equal(menu.kind, "effort");
  assert.deepEqual(sent.splice(0), ["\x1b[B", "\r"], "wait for an explicit effort choice");
  assert.equal(controller.enterKey(), "s", "Enter applies effort to this session only");
  await frame(choices(1).replace("enter select", "enter default · s session"));
  assert.equal(controller.enterKey(), undefined, "ignore Enter during a partial redraw");
  await frame(choices(1));
  assert.equal(menu.kind, "model", "keyboard Esc returns to the picker across split redraws");
  await frame(levels.replace("enter default · s session", "enter select"));
  await frame(levels);
  assert.equal(menu.kind, "effort", "keyboard Enter also waits for the effort prompt");
  const apply = controller.run({ menu, index: 1 });
  await frame(levels.replace("› 1.", "  1.").replace("  2.", "› 2."));
  await frame(prompt);
  assert.equal(await apply, undefined);
  assert.deepEqual(sent.splice(0), ["\x1b[B", "s"], "apply the clicked level to this session only");
  assert.equal(menu, undefined);

  // Replay a Codex redraw split across transport messages. Even a full
  // set of rows isn't actionable until the synchronized frame is complete.
  await frame(choices(1));
  await controller.run("/model");
  const transition = controller.run({ menu, index: 1 });
  await frame("\x1b[?2026h" + levels);
  assert.equal(menu.kind, "model");
  assert.equal(readAgentMenu(terminal, "codex"), undefined);
  await write("\x1b[?2026l");
  controller.parsed();
  assert.equal(await transition, undefined);
  assert.equal(menu.kind, "effort");
  assert.deepEqual(sent.splice(0), ["\r"]);

  // A keyboard transition can also span two complete terminal frames.
  // Hide stale choices, then restore the live dialog on the next write.
  await frame(choices(1));
  assert.equal(controller.enterKey(), "\r");
  await frame(levels.replace("enter default · s session", "enter select"));
  await new Promise(resolve => setTimeout(resolve, 300));
  assert.equal(menu, undefined);
  await frame(levels);
  assert.equal(menu.kind, "effort");
  assert.equal(controller.enterKey(), "s");
  assert.deepEqual(sent, [], "recovering a delayed menu must not select anything");
  await frame(prompt);
  await frame(levels);
  assert.equal(menu, undefined, "an unrelated native picker remains under CLI control");

  await frame(choices(1));
  await controller.run("/model");
  const delayed = controller.run({ menu, index: 1 });
  await frame("\x1b[?2026h" + at(6) + "  Select Reasoning Level for");
  assert.match(await delayed, /No confirmation/);
  await frame(levels + "\x1b[?2026l");
  assert.equal(menu.kind, "effort");
  assert.deepEqual(sent.splice(0), ["\r"], "a late reply never replays the model click");
  const more = levels.replace("› 1.", "  1.").replace("  2. Medium", "› 2. More reasoning…")
    .replace("enter default · s session", "enter select");
  await frame(more);
  const advanced = controller.run({ menu, index: 1 });
  await frame(levels.replace("Select Reasoning Level for Second model", "Advanced Reasoning").replace("Low", "Max"));
  assert.equal(await advanced, undefined);
  assert.equal(menu.kind, "advanced");
  assert.equal(controller.enterKey(), "s");
  assert.deepEqual(sent.splice(0), ["\r"], "More reasoning only opens the next menu");
  await frame(prompt);

  await frame(choices(1));
  await controller.run("/model");
  const current = controller.run({ menu, index: 1 });
  await frame(levels);
  await current;
  const back = controller.run("/model");
  await frame(choices(1));
  await back;
  assert.equal(menu.kind, "model");
  assert.deepEqual(sent.splice(0), ["\r", "\x1b"], "return from effort without applying it");
  const stale = menu;
  const manual = controller.run({ menu, index: 1 });
  await frame(levels);
  await manual;
  assert.equal(menu.kind, "effort");
  assert.deepEqual(sent.splice(0), ["\r"], "manual effort stops on the second menu");
  await controller.run({ menu: stale, index: 0 });
  assert.deepEqual(sent, [], "never confirm a stale selection");
  const interrupted = controller.run({ menu, index: 1 });
  controller.cancel();
  await frame(prompt);
  await interrupted;
  assert.deepEqual(sent.splice(0), ["\x1b[B"], "manual input can interrupt navigation without submitting");
  assert.equal(menu, undefined);

  await frame(at(10) + "› My draft");
  await controller.run("preview-models");
  await controller.run("dismiss-models");
  assert.deepEqual(sent, [], "hover cannot overwrite a draft or open the picker on leave");
  await frame(prompt);
  const hover = controller.run("preview-models");
  await frame(at(7) + "› /model  Show models" + at(10) + "› /model");
  await frame(choices(1));
  assert.equal(await hover, undefined);
  assert.deepEqual(sent.splice(0), ["/model", "\r"]);
  await frame(levels);
  const leave = controller.run("dismiss-models");
  await frame(choices(1).replace("enter select", "enter default · s session"));
  assert.deepEqual(sent, ["\x1b"], "wait for the parent menu before dismissing it");
  await frame(choices(1));
  await frame(prompt);
  assert.equal(await leave, undefined);
  assert.deepEqual(sent.splice(0), ["\x1b", "\x1b"], "leaving effort never applies a choice");
  assert.equal(menu, undefined);

  await frame(at(5) + "▔▔▔▔▔" + at(6) + "  Select model" + at(8) + "  ❯ 1. Example ✔  Description" +
    at(9) + "    2. Local     Other" + at(14) + "  s to use this session only · Enter to save · Esc to cancel");
  const claude = readAgentMenu(terminal, "claude");
  assert.equal(claude.sessionKey, "s");
  assert.deepEqual(claude.options.map(item => item.name), ["Example", "Local"]);

  const claudeMenus = createMenuController(terminal, "claude", {
    input: data => sent.push(data), blocked: () => false, onChange: next => { menu = next; },
  });
  const claudeFrame = async screen => {
    await write(reset + screen);
    claudeMenus.parsed();
    await Promise.resolve();
  };
  const claudePrompt = at(9) + "─".repeat(80) + at(11) + "─".repeat(80) + at(10) + "❯\u00a0";
  const claudeList = (highlight, effort) => at(2) + "▔▔▔▔▔" + at(3) + "  Select model" +
    at(4) + "  Your pick is the default for new sessions." +
    at(6) + (highlight === 0 ? "  ❯" : "   ") + " 1. Local ✔   First alias" +
    at(7) + (highlight === 1 ? "  ❯" : "   ") + " 2. Local     Second alias" +
    at(8) + "                 wrapped description" +
    (effort ? at(11) + "  ◐ " + effort + " effort (default) ←/→ to adjust" : "") +
    at(14) + "  s to use this session only · Enter to save · Esc to cancel";
  const scrollingList = claudeList(0, "Medium").replace("▔▔▔▔▔", "─────");
  await claudeFrame(scrollingList + at(16));
  assert.equal(readAgentMenu(terminal, "claude"), undefined, "do not adopt an old scrolling menu");
  await claudeFrame(scrollingList.replace(at(14) + "  s to use this session only · ", at(12)) + at(6, 3));
  assert.equal(readAgentMenu(terminal, "claude").sessionKey, undefined, "read the actual bindings above trailing blank lines");
  await claudeFrame(scrollingList + at(16) + "\r\n".repeat(3) + at(3, 3));
  assert.equal(readAgentMenu(terminal, "claude").options[0].shortcut, "1", "recover a clipped Claude title");
  await claudeFrame(at(1) + "─────" + at(2) + "  Settings  Status   Config   Usage" +
    at(15) + "  ←/→ to switch · Esc to close" + at(16) + "\r\n".repeat(2) + at(1, 13));
  assert.equal(readAgentMenu(terminal, "claude").kind, "status", "clipped Claude settings");
  await claudeFrame(claudePrompt);
  const preview = claudeMenus.run("preview-models");
  await claudeFrame(at(12) + "  ❯ /model   Switch model" + claudePrompt + "/model");
  await claudeFrame(scrollingList + at(6, 3));
  assert.equal(await preview, undefined);
  assert.deepEqual(sent.splice(0), ["/model", "\r"]);
  assert.equal(menu.options[1].detail, "Second alias wrapped description");
  const alias = claudeMenus.run({ menu, index: 1 });
  await claudeFrame(claudeList(0, "Medium"));
  assert.equal(menu.kind, "model", "matching a name alone cannot confirm a duplicate alias");
  await claudeFrame(claudeList(1, "Medium"));
  assert.equal(await alias, undefined);
  assert.equal(menu.kind, "effort");
  assert.equal(menu.options[menu.selected].shortcut, "2");
  assert.deepEqual(sent.splice(0), ["\x1b[B"], "Claude model selection waits for explicit effort confirmation");
  await claudeMenus.run({ menu, adjust: 1 });
  assert.equal(menu.inlineEffort, "Medium", "never guess a level before Claude confirms it");
  await claudeFrame(claudeList(1, "High"));
  assert.equal(menu.inlineEffort, "High");
  assert.equal(claudeMenus.navigationKey("\x1b[A"), "\x1b[D");
  assert.equal(claudeMenus.navigationKey("\x1b"), undefined);
  assert.equal(menu.kind, "model");
  assert.equal(claudeMenus.enterKey(), undefined);
  assert.equal(menu.kind, "effort");
  assert.equal(claudeMenus.enterKey(), "s");
  const dismiss = claudeMenus.run("dismiss-models");
  await claudeFrame(claudePrompt);
  assert.equal(await dismiss, undefined);
  assert.deepEqual(sent.splice(0), ["\x1b[C", "\x1b"], "one Escape closes Claude's single native menu");
  assert.equal(menu, undefined);
  await claudeFrame(claudeList(0).replace("▔▔▔▔▔", "─────") + at(6, 3));
  assert.equal(claudeMenus.enterKey(), "\r", "native /model retains its bindings");
  await claudeMenus.run("/model");
  assert.equal(menu.kind, "model");
  assert.deepEqual(sent, [], "clicking Model adopts a restored Claude menu without repeating /model");
  const oneStep = claudeMenus.run({ menu, index: 0 });
  await claudeFrame(claudePrompt);
  assert.equal(await oneStep, undefined);
  assert.deepEqual(sent.splice(0), ["s"], "no invented effort step when the CLI offers none");

  await frame(at(5) + "\x1b[48;5;16m    Search models             esc    " +
    at(7) + "    \x1b[1mProvider\x1b[22m" + at(8) + "┃ ▪ Model A" + at(9) + "    Model B\x1b[0m");
  const oc = readAgentMenu(terminal, "opencode");
  assert.equal(oc.options[oc.selected].name, "Model A");
  assert.equal(oc.options[1].detail, "Provider");
  console.log("CLI shortcuts passed: prompt guards, status toggle, live model choices, navigation, effort, stale input and cancellation");
} finally {
  terminal.dispose();
}
