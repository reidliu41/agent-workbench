// Fast checks with simulated RPC peers. No browser, running CLI or network needed.
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { performance } from "node:perf_hooks";
import { mock } from "node:test";
import { VOICE_WINDOW_MS, parseVoicePreferences, voiceWindowMs } from "@agent-workbench/protocol";
import { VoiceApprovals } from "../apps/server/src/voiceApprovals.ts";

assert.equal(VOICE_WINDOW_MS, 180_000);
assert.equal(voiceWindowMs(), 6000, "Previously deployed gateways use a six-second window");
assert.equal(voiceWindowMs(30_000), 30_000, "Respect the running gateway until it restarts");
assert.equal(voiceWindowMs(300_000), 180_000, "Never extend listening past the client limit");
const previous = { all: false, overrides: { sample: true } };
assert.deepEqual(parseVoicePreferences(previous, "popup"), { all: "popup", overrides: { sample: "voice" } });
assert.deepEqual(parseVoicePreferences(previous), { all: "off", overrides: { sample: "voice" } });
assert.equal(parseVoicePreferences({ all: "popup", overrides: { sample: true } }), undefined);

// Bypass the buttons to verify the gateway independently of the DOM.
{
  class Peer extends EventEmitter {
    readyState = 1;
    OPEN = 1;
    received = [];
    send(raw) { this.received.push(JSON.parse(raw)); }
    write(message) { this.emit("message", JSON.stringify(message)); }
  }
  const approvals = new VoiceApprovals();
  const cli = new Peer(), owner = new Peer(), stranger = new Peer();
  approvals.connect(owner);
  approvals.connect(stranger);
  const subscribe = all => owner.write({ type: "subscribe", modes: { all, overrides: {} } });
  subscribe("popup");
  const rule = { acceptWithExecpolicyAmendment: { execpolicy_amendment: ["test", "one"] } };
  function issue(request, params) {
    approvals.request(cli, "a", request, { command: "test one two", threadId: "a", turnId: "1", itemId: "i", ...params });
    return owner.received.at(-1).prompt.id;
  }
  for (const params of [
    { availableDecisions: ["accept"], proposedExecpolicyAmendment: ["test"] },
    { availableDecisions: ["accept", rule], proposedExecpolicyAmendment: ["test"] },
    { availableDecisions: ["accept", rule, rule] },
  ]) {
    const id = issue(1, params);
    owner.write({ type: "listening", id });
    owner.write({ type: "displayed", id });
    owner.write({ type: "yes", id });
    owner.write({ type: "choose", id, choice: "remember", prefix: ["test"] });
    owner.write({ type: "choose", id, choice: "no" });
    stranger.write({ type: "choose", id, choice: "once" });
    assert.equal(approvals.pending, true);
    approvals.answered(cli, 1);
    owner.write({ type: "choose", id, choice: "once" });
  }
  const stale = issue(2, {});
  subscribe("voice");
  owner.write({ type: "choose", id: stale, choice: "once" });
  assert.deepEqual(cli.received, []);
  const id = issue(3, { availableDecisions: ["accept", rule, "cancel"] });
  owner.write({ type: "choose", id, choice: "remember", prefix: ["test"] });
  owner.write({ type: "choose", id, choice: "once" });
  assert.deepEqual(cli.received, [{ id: 3, result: { decision: rule } }]);
  assert.equal(approvals.pending, false);
  for (const command of [
    "rm -rf sample", "/bin/rm sample", "git push", "git -C demo push origin main", "git branch -D main",
    "git commit", "git commit -am update", "git commit --amend --no-edit", "git -C demo commit -m sample",
    "/usr/bin/git commit -m update", "/bin/bash -lc 'git commit'", "git status; git commit", "git \"co\"mmit",
    "git -c user.name=sample push", "git ${IFS}push", "git $action", "git pu" + "\\\n" + "sh",
    "sudo /usr/bin/rm -rf sample", "ls | xargs rm", "echo $(r'm' demo)", "git --no-pager -C . commit -m test",
    "git status && git push", "/bin/bash -lc 'ls; rm file'", "ls $(git push)",
    "curl -X POST https://example.invalid", "curl -q -d value https://example.invalid", "curl --disable -F a=b https://example.invalid",
    "curl -q --request=POST https://example.invalid", "curl -q -KT https://example.invalid", "curl -sSXdummy URL",
    "curl -sXpost URL", "curl -X $method URL", "curl --json '{}' URL", "curl -sSdvalue URL",
    "curl --data-urlencode a=b URL", "cd tmp && /usr/bin/curl --form-string a=b URL", "curl -K config",
    "find . -delete", "cat file\nrm file",
  ]) {
    const id = issue(5, { command });
    assert.equal(owner.received.at(-1).prompt.supportsAutoYes, false, command);
    owner.write({ type: "displayed", id });
    owner.write({ type: "armTimeout", id, thread: "a", enabled: true });
    for (const when of ["immediate", "timeout"]) owner.write({ type: "autoYes", id, thread: "a", when });
    assert.equal(cli.received.length, 1, command);
    owner.write({ type: "skip", id });
  }
  for (const command of ["pwd", "/bin/ls -la", "/bin/bash -lc 'git status --short'", "head -n 10 sample",
    "curl -q -sSI https://example.invalid/path", "curl --disable --head https://example.invalid",
    "curl -sS https://example.invalid", "curl -X GET https://example.invalid", "curl -XGET https://example.invalid",
    "git log --oneline", "cd src && cargo test", "npm run build", "echo test", "python script.py"]) {
    const id = issue(6, { command });
    assert.equal(owner.received.at(-1).prompt.supportsAutoYes, true, command);
    owner.write({ type: "skip", id });
  }
  const ticket = issue(4, { command: "ls", availableDecisions: ["accept", rule, "cancel"] });
  owner.write({ type: "displayed", id: ticket });
  owner.write({ type: "armTimeout", id: ticket, thread: "a", enabled: true });
  for (const [sender, thread, when] of [[owner, "a", "timeout"], [owner, "b", "immediate"],
    [stranger, "a", "immediate"], [owner, "a", "remember"]]) {
    sender.write({ type: "autoYes", id: ticket, thread, when });
  }
  assert.equal(cli.received.length, 1, "reject early, wrong-session, wrong-owner and invalid automatic choices");
  owner.write({ type: "skip", id: ticket });
  owner.write({ type: "autoYes", id: ticket, thread: "a", when: "immediate" });
  assert.equal(cli.received.length, 1, "a skipped ticket cannot be approved");
  assert.equal(approvals.pending, false);

  // Exercise both sides of the deadline without keeping real tickets alive.
  subscribe("popup");
  let now = 1000;
  mock.method(performance, "now", () => now);
  mock.timers.enable({ apis: ["setTimeout"] });
  function advance(ms) {
    now += ms;
    mock.timers.tick(ms);
  }
  try {
    for (const scenario of ["off", "blocked", "disarmed", "resolved", "late", "reject", "allow"]) {
      const id = issue(7, { command: scenario === "blocked" ? "git push" : "git status" });
      const arm = enabled => owner.write({ type: "armTimeout", id, thread: "a", enabled });
      const confirm = () => owner.write({ type: "autoYes", id, thread: "a", when: "timeout" });
      if (scenario !== "off") arm(true);
      owner.write({ type: "displayed", id });
      advance(VOICE_WINDOW_MS - 1);
      confirm();
      assert.equal(cli.received.length, 1, "no early response");
      if (scenario === "disarmed") arm(false);
      if (scenario === "resolved") approvals.answered(cli, 7);
      advance(1);
      if (["late", "reject", "allow"].includes(scenario)) {
        assert.deepEqual(owner.received.at(-1), { type: "elapsed", id, thread: "a" });
        assert.equal(cli.received.length, 1, "timeout alone cannot send a decision");
        if (scenario === "late") advance(4000);
        if (scenario === "reject") owner.write({ type: "choose", id, choice: "no" });
      } else {
        assert.equal(approvals.pending, false, scenario);
      }
      confirm();
      confirm();
      if (scenario === "allow" || scenario === "reject") {
        assert.deepEqual(cli.received.pop(), { id: 7, result: { decision: scenario === "allow" ? "accept" : "cancel" } });
      }
      assert.equal(cli.received.length, 1, scenario);
      assert.equal(approvals.pending, false);
    }
    owner.write({ type: "subscribe", modes: { all: "popup", overrides: {} }, watchManual: true });
    const blocked = issue(20, { command: "git commit" });
    assert.deepEqual(owner.received.at(-2), { type: "manual", threads: ["a"] });
    owner.write({ type: "displayed", id: blocked });
    advance(VOICE_WINDOW_MS);
    assert.deepEqual(owner.received.at(-1), { type: "clear", id: blocked });
    assert.equal(approvals.pending, true, "an expired manual request still needs a decision in Codex");
    owner.write({ type: "choose", id: blocked, choice: "once" });
    assert.equal(cli.received.length, 1, "a badge must never keep a ticket actionable");
    const second = issue(21, { command: "git push", itemId: "other" });
    approvals.answered(cli, 20);
    assert.deepEqual(owner.received.at(-1), { type: "manual", threads: ["a"] });
    owner.write({ type: "skip", id: second });
    approvals.completed(cli, "a", "1", "other");
    assert.deepEqual(owner.received.at(-1), { type: "manual", threads: [] });
    assert.equal(approvals.pending, false);
    issue(22, { command: "rm file" });
    approvals.disconnect(cli);
    assert.equal(approvals.pending, false);
    assert.deepEqual(stranger.received, []);

    // Legacy tabs get just the front ticket until they opt in to queue updates.
    const legacy = issue(30, {});
    issue(31, {});
    assert.equal(owner.received.at(-1).prompt.id, legacy);
    owner.write({ type: "skip", id: legacy });
    assert.equal(owner.received.at(-1).type, "prompt");
    assert.notEqual(owner.received.at(-1).prompt.id, legacy);
    approvals.disconnect(cli);

    owner.write({ type: "subscribe", modes: { all: "popup", overrides: {} }, watchQueue: true });
    const other = new Peer();
    const head = issue(40, {});
    owner.write({ type: "displayed", id: head });
    owner.write({ type: "armTimeout", id: head, thread: "a", enabled: true });
    advance(10000);
    approvals.request(other, "b", 40, { command: "pwd", threadId: "b", turnId: "2", itemId: "j",
      availableDecisions: ["accept", "decline"] });
    const { type, prompt: queued } = owner.received.at(-1);
    assert.equal(type, "queued");
    const queuedId = queued.id;
    stranger.write({ type: "choose", id: queuedId, choice: "once" });
    owner.write({ type: "choose", id: queuedId, choice: "remember" });
    owner.write({ type: "yes", id: queuedId });
    owner.write({ type: "autoYes", id: queuedId, thread: "b", when: "immediate" });
    assert.deepEqual(other.received, []);
    owner.write({ type: "choose", id: queuedId, choice: "no" });
    owner.write({ type: "choose", id: queuedId, choice: "once" });
    assert.deepEqual(other.received, [{ id: 40, result: { decision: "decline" } }]);
    assert.deepEqual(owner.received.at(-1), { type: "clear", id: queuedId });
    assert.equal(cli.received.length, 1, "identical RPC IDs on different connections stay independent");
    const next = issue(41, {});
    advance(VOICE_WINDOW_MS - 10000);
    assert.deepEqual(owner.received.at(-1), { type: "elapsed", id: head, thread: "a" });
    owner.write({ type: "skip", id: head });
    assert.deepEqual(owner.received.at(-1), { type: "promote", id: next }, "promotion only sends the ticket ID");
    const tail = issue(42, {});
    approvals.disconnect(cli);
    assert.deepEqual(owner.received.slice(-2), [{ type: "clear", id: tail }, { type: "clear", id: next }]);
    assert.equal(approvals.pending, false);

    // A display preference is never an approval. Deliver the original prompt
    // once on loss of the browser, and never after native resolution.
    const quiet = { type: "subscribe", modes: { all: "popup", overrides: {} }, deferNative: ["a"] };
    const command = { threadId: "a", turnId: "1", itemId: "test", command: "pwd" };
    for (const scenario of ["timeout", "skip", "hidden", "disabled", "resolved", "completed", "disconnect"]) {
      const gateway = new VoiceApprovals(), browser = new Peer(), source = new Peer();
      gateway.connect(browser);
      browser.write(quiet);
      let shown = 0;
      assert.equal(gateway.request(source, "a", 9, command, () => shown++), "deferred");
      const id = browser.received.at(-1).prompt.id;
      assert.equal(shown, 0);
      advance(100);
      if (scenario === "skip") browser.write({ type: "skip", id });
      if (scenario === "hidden") browser.write({ type: "presence", presence: "hidden" });
      if (scenario === "disabled") browser.write({ ...quiet, deferNative: [] });
      if (scenario === "resolved") gateway.answered(source, 9);
      if (scenario === "completed") gateway.completed(source, "a", "1", "test");
      if (scenario === "disconnect") browser.emit("close");
      const resolved = scenario === "resolved" || scenario === "completed";
      assert.equal(shown, resolved || scenario === "timeout" ? 0 : 1, scenario);
      advance(1500);
      gateway.disconnect(source);
      assert.equal(shown, resolved ? 0 : 1, scenario);
      assert.deepEqual(source.received, [], scenario);
    }
    owner.write(quiet);
    for (const [thread, text] of [["a", "git push"], ["b", "pwd"]]) {
      assert.equal(approvals.request(cli, thread, 10, { ...command, threadId: thread, command: text },
        () => assert.fail("manual and unrelated commands must pass through immediately")), undefined);
      approvals.answered(cli, 10);
    }
  } finally {
    mock.timers.reset();
    mock.restoreAll();
  }

  const alerts = { type: "subscribe", modes: { all: "popup", overrides: {} }, watchQueue: true };
  owner.write({ ...alerts, presence: "visible" });
  stranger.write({ ...alerts, presence: "focused" });
  const before = cli.received.length;
  approvals.request(cli, "a", 51, { threadId: "a", itemId: "read", turnId: "1",
    command: "curl -fsSL https://example.invalid/pulls/1 | jq '{number,title,body:(.body|.[0:1400])}'" });
  const first = stranger.received.at(-1);
  assert.equal(first.type, "prompt", "the focused window gets the new approval, not the earliest subscriber");
  stranger.write({ type: "presence", presence: "hidden" });
  owner.write({ type: "presence", presence: "focused" });
  const second = issue(52, {});
  assert.equal(owner.received.at(-1).type, "queued");
  owner.write({ type: "choose", id: first.prompt.id, choice: "once" });
  assert.equal(cli.received.length, before, "moving focus cannot transfer an existing approval");
  approvals.answered(cli, 51);
  assert.deepEqual(owner.received.at(-1), { type: "promote", id: second });
  approvals.answered(cli, 52);
  owner.write({ type: "presence", presence: "hidden" });
  approvals.request(cli, "a", 53, { threadId: "a", itemId: "hidden", turnId: "1", command: "pwd" });
  assert.equal(approvals.pending, false, "no new tickets for hidden windows");
  assert.equal(cli.received.length, before);
}
console.log("Approval gateway checks passed: command restrictions, owner, session, deadline, cancellation and single response.");
