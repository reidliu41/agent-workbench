#!/usr/bin/env node
import assert from "node:assert/strict";
import { appendFileSync, readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { setTimeout as wait } from "node:timers/promises";
const args = process.argv.slice(2);
const codex = process.argv[1].includes("fake-codex");
const config = JSON.parse(readFileSync(process.env.AW_MIX_TEST_CONTROL, "utf8"));
const log = record => appendFileSync(process.env.AW_MIX_TEST_LOG, JSON.stringify(record) + "\n");
const emit = record => console.log(JSON.stringify(record));
if (args.includes("--version")) { console.log("fixture"); process.exit(0); }
if (args.includes("status")) {
  log({ unexpected: "login check" });
  process.exit(1);
}
assert.ok(!args.some(arg => /ignore-user-config|setting-sources|model_provider|forced_login_method/.test(arg)));
const codexModel = codex && args.includes("--model") ? args[args.indexOf("--model") + 1] : undefined;
assert.ok(!args.includes("--settings"));
assert.equal(process.env.AGENT_WORKBENCH_TOKEN, undefined);
const proxied = !!process.env.https_proxy;
if (proxied) {
  assert.equal(process.env.https_proxy, "http://mix-fixture.invalid:8888");
  assert.equal(process.env.HTTPS_PROXY, process.env.https_proxy);
  assert.ok(process.env.no_proxy.split(",").includes("127.0.0.1"));
  assert.ok(process.env.NO_PROXY.split(",").includes("test.invalid"));
} else assert.equal(Object.keys(process.env).some(key => /^(http|https|all|no)_proxy$/i.test(key)), false);
const resume = codex ? args.includes("resume") : args.includes("--resume");
if (codex) {
  assert.equal(args[0], "exec");
  assert.equal(args[args.indexOf("--sandbox") + 1], "read-only");
  assert.equal(process.env.OPENAI_BASE_URL, "https://custom.invalid");
  assert.equal(args.at(-1), "-");
  assert.ok(args.includes("--json"));
} else {
  assert.equal(args[args.indexOf("--permission-mode") + 1], "plan");
  assert.equal(args[args.indexOf("--tools") + 1], "Read,Glob,Grep");
  assert.ok(!args.includes("--model"));
  assert.equal(process.env.ANTHROPIC_AUTH_TOKEN, "fixture-only");
  assert.ok(args.includes("--print") && args.includes("stream-json"));
}
const session = codex ? resume ? args.at(-2) : randomUUID() : args[args.indexOf(resume ? "--resume" : "--session-id") + 1];
const prompt = readFileSync(0, "utf8");
log({ pid: process.pid, cli: codex ? "codex" : "claude", prompt, resume, session, cwd: process.cwd(), proxied, codexModel });
assert.ok(prompt.includes("Respond to:"));
console.error("FAKE_DIAGNOSTIC_DO_NOT_DISPLAY");
if (config.fail) process.exit(1);
if (codex) {
  emit({ type: "thread.started", thread_id: session });
  emit({ type: "turn.started" });
  emit({ type: "error", message: "Reconnecting... FAKE_DIAGNOSTIC" });
  emit({ type: "item.completed", item: { type: "command_execution", text: "NOT_A_CHAT_MESSAGE @Claude" } });
  emit({ type: "item.updated", item: { type: "agent_message", text: "Looking at the change…" } });
} else {
  emit({ type: "system", subtype: "init" });
  if (config.unauthorized) {
    emit({ type: "system", subtype: "api_retry", error_status: 401, error: "FAKE_DIAGNOSTIC" });
    await wait(10000);
  }
  emit({ type: "stream_event", event: { delta: { type: "text_delta", text: "Checking the details…" } } });
}
await wait((codex ? config.codexDelay : undefined) ?? config.delay ?? 150);
const text = codex ? config.codex ?? "I would cover the empty input first. **One edge case** is a string of spaces." :
  config.claude ?? "I agree. We can also test mixed case and leading spaces.";
if (codex) {
  emit({ type: "item.completed", item: { type: "agent_message", text } });
  if (!config.incomplete) emit({ type: "turn.completed" });
} else if (!config.incomplete) {
  emit({ type: "assistant", message: { model: "native-claude" } });
  emit({ type: "result", subtype: "success", result: text, session_id: session });
}
