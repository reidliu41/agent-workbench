import assert from "node:assert/strict";
import { appendFile, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { prepareGateway } from "@agent-workbench/server";
import headless from "@xterm/headless";
import { answerSourceKey } from "@agent-workbench/protocol";
import { answerSamples, cachedAnswer, indexAnswer, matchAnswerRows, questionLookup, visibleAnswers } from "../apps/web/src/answerLines.ts";

const index = lines => indexAnswer(lines.map(answerSourceKey));
const answers = index(["First line", "", "第二行。", "one very long line", "repeat", "repeat", "End"]);
const rows = text => text.map((text, row) => ({ text, row, wrapped: false }));
const sample = rows(["• First line", "", "  第二行。", "  one very", "  long line", "  repeat", "  repeat", "  End"]);
const labels = () => sample.map((_, i) => matchAnswerRows(sample, answers).get(i));
assert.deepEqual(labels(), [1, 2, 3, 4, undefined, 5, 6, 7]);
sample[4].wrapped = true;
assert.deepEqual(labels(), [1, 2, 3, 4, undefined, 5, 6, 7]);
assert.equal(matchAnswerRows(rows(["repeat"]), answers).size, 0);
assert.equal(matchAnswerRows(rows(["nothing here", ""]), answers).size, 0);
assert.equal(matchAnswerRows(rows(["  • First line"]), index(["- **First** line"])).get(0), 1);
const lookup = questionLookup(["Same", "Same", "Example ABC", "Example DEF", "Other", "Pending"].map((text, i) =>
  ({ text, id: String(i), replySize: i === 5 ? undefined : { lines: 1, cells: 1 } })));
assert.equal(lookup("Same"), undefined);
assert.equal(lookup("Example…"), undefined);
assert.equal(lookup("Example D…"), "3");
assert.equal(lookup("Pending"), null);
assert.equal(lookup("Other"), "4");

const term = new headless.Terminal({ allowProposedApi: true, cols: 60, rows: 16 });
const write = s => new Promise(resolve => term.write(s, resolve));
const prompt = text => "\x1b[48;2;43;47;48m› " + text + "\x1b[K\x1b[0m";
const read = () => visibleAnswers(term.buffer.active, term.rows);
await write(prompt("Other") + "\r\n  First line\r\n" + prompt("Pending") + "\r\n  First line\r\n" + prompt("Other"));
assert.deepEqual(read().map(b => b.heading), ["Other", "Pending"]);
await write("\x1b[?1049h");
const keys = index(Array.from({ length: 180 }, (_, i) => "示例 " + (i + 1)));
for (const at of [1, 91, 142, 18, 1]) {
  await write("\x1b[2J\x1b[H" + prompt("Example D…") + "\r\n  示例 " + at +
    "\x1b[10;1H↓ Back to bottom · esc\r\n─────\r\n› Other\r\n─────\r\nesc latest");
  const blocks = read();
  assert.equal(blocks.length, 1);
  assert.equal(lookup(blocks[0].heading), "3");
  assert.deepEqual([...matchAnswerRows(blocks[0].rows, keys)], [[1, at]]);
}
await write("\x1b[2J\x1b[H" + prompt("Other") + "\r\nSelect model");
assert.deepEqual(read(), []);
await write("\x1b[2J\x1b[H  示例 1\r\n\r\n  重复\r\n  示例 2" +
  "\x1b[10;1H↓ Back to bottom · esc\r\n─────\r\n› Other\r\n─────\r\nesc latest");
const [withoutHeading] = read();
assert.equal(lookup(withoutHeading.heading), undefined, "never guess between turns");
const single = questionLookup([{ text: "Only question", id: "one", replySize: { lines: 5011, cells: 20000 } }]);
assert.equal(single(withoutHeading.heading), "one");
const long = index([...Array(5005).fill("重复"), "示例 1", "", "```txt", "重复", "```", "示例 2"]);
assert.deepEqual([...matchAnswerRows(withoutHeading.rows, long).values()], [5006, 5007, 5009, 5011]);
await write("\x1b[2J\x1b[H\x1b[48;5;238m          \x1b[0m\r\n\r\n  First example\r\n  第一个完整说明\r\n\x1b[13;1H" + prompt("Ask"));
const [strip] = read();
assert.equal(strip.heading, "");
const samples = answerSamples(strip.rows);
assert.equal(samples.length, 2);
const earlier = ["First example", "第一个完整说明"];
const other = ["First example", "其他回答的说明"];
const cache = new Map([["first", index(earlier)], ["other", index(other)]]);
assert.equal(cachedAnswer(samples, cache), "first");
assert.equal(cachedAnswer([...samples].reverse(), cache), undefined);
cache.set("copy", index(earlier));
assert.equal(cachedAnswer(samples, cache), undefined);
term.dispose();

// A managed restart retains the old host and its question reader. A new
// gateway must not mix the old reader's record offsets with a new index.
const dir = await mkdtemp(join(tmpdir(), "aw-lines-upgrade-"));
const thread = { id: "fixture", path: join(dir, "thread.jsonl") };
const command = join(dir, "codex.mjs");
const state = join(dir, "state.json");
const env = { CODEX_CLI_COMMAND: command, AGENT_WORKBENCH_TEST_CODEX_STATE: state };
const original = Object.entries(env).map(([key]) => [key, process.env[key]]);
let gateway;
try {
  await writeFile(command, await readFile(new URL("./fixtures/codex-cli.mjs", import.meta.url)), { mode: 0o755 });
  await writeFile(state, JSON.stringify({ threads: [thread] }));
  const event = payload => ({ type: "event_msg", payload });
  const user = text => ({ type: "response_item", payload: { role: "user", content: [{ text }] } });
  await writeFile(thread.path, [
    user("Example"), event({ type: "item_completed", item: { type: "UserMessage", content: [{ type: "text", text: "Example" }] } }),
    user("<subagent_notification>done</subagent_notification>"), event({ type: "task_complete", last_agent_message: earlier.join("\n") }),
    ...Array.from({ length: 8 }, (_, i) => [
      event({ type: "user_message", message: "Repeated question" }),
      event({ type: "task_complete", last_agent_message: other.join("\n") + "\nResponse " + i })
    ]).flat(),
  ].map(row => JSON.stringify(row) + "\n").join(""));
  Object.assign(process.env, env);
  gateway = await prepareGateway({
    store: { path: join(dir, "store.json"), getTask: async () => ({ backendId: "codex", agentSessionId: thread.id }) },
    orchestrator: { listSessionQuestions: async () => ({ questions: [{ id: "fixture:0", text: "Example" }] }) },
    terminals: {}, skills: {}, backups: {},
  }, { host: "127.0.0.1", port: 0, token: "fixture" }, true);
  const get = async path => {
    const response = await gateway.app.inject({ url: "/api/sessions/example/" + path, headers: { authorization: "Bearer fixture" } });
    assert.equal(response.statusCode, 200, response.body);
    return response.json();
  };
  const { questions } = await get("questions");
  assert.equal(questions.length, 9);
  const id = questionLookup(questions)("Example");
  assert.ok(id && id !== "fixture:0", "the running host must not supply stale question offsets");
  assert.deepEqual((await get("answer-lines?ids=" + encodeURIComponent(id)))[id], earlier.map(answerSourceKey));
  assert.deepEqual(await get("answer-lines?match=" + samples.join(",")), { [id]: earlier.map(answerSourceKey) });
  assert.deepEqual(await get("answer-lines?match=" + other.map(answerSourceKey).join(",")), {}, "tied matches are hidden");

  // Test both sides of the transport threshold and the numbering limit.
  const addReply = async (title, lines) => {
    await appendFile(thread.path, [
      event({ type: "user_message", message: title }),
      event({ type: "task_complete", last_agent_message: lines.join("\n") }),
    ].map(row => JSON.stringify(row) + "\n").join(""));
    const question = (await get("questions")).questions.at(-1);
    assert.equal(question.text, title);
    assert.equal(question.replySize.lines, lines.length, "the scrollbar needs the full source length");
    return question.id;
  };
  const pageFor = async (id, ...texts) => {
    const path = "answer-lines?ids=" + encodeURIComponent(id);
    return (await get(path + (texts.length ? "&match=" + texts.map(answerSourceKey).join(",") : "")))[id];
  };
  const longReply = Array.from({ length: 30_000 }, (_, i) => "第 " + (i + 1) + " 行用来测试长回答和窗口定位。");
  const inlineId = await addReply("Inline", longReply.slice(0, 8192));
  assert.equal((await pageFor(inlineId)).length, 8192, "even a record over 256 KiB keeps its numbers");
  const pagedId = await addReply("Paged", longReply.slice(0, 8193));
  const end = await pageFor(pagedId, longReply[8192]);
  assert.equal(end.keys.length, 2048);
  assert.equal(end.offset + end.keys.length, 8193);
  longReply[9999] = "";
  longReply[4] = longReply[10001];
  const fullId = await addReply("Full answer", longReply);
  const atLimit = await pageFor(fullId, longReply.at(-1));
  assert.deepEqual([...matchAnswerRows(rows(longReply.slice(-2)), indexAnswer(atLimit)).values()], [29999, 30000]);
  const around = longReply.slice(9998, 10002);
  const noHeading = await get("answer-lines?match=" + answerSamples(rows(around)).join(","));
  assert.deepEqual(Object.keys(noHeading), [fullId]);
  const middle = indexAnswer(noHeading[fullId]);
  assert.deepEqual([...matchAnswerRows(rows(around), middle).values()], [9999, 10000, 10001, 10002]);
  assert.equal(matchAnswerRows(rows([around.at(-1)]), middle).size, 0, "duplicates across pages need an anchor");
  const overId = await addReply("Over limit", [...longReply, "Beyond the limit", longReply[10]]);
  const capped = await pageFor(overId, longReply.at(-1));
  assert.equal(capped.total, 30000);
  assert.deepEqual([...matchAnswerRows(rows([longReply.at(-1), "Beyond the limit"]), indexAnswer(capped)).values()], [30000]);
  assert.equal(await pageFor(overId, "Beyond the limit"), undefined);
  assert.equal(await pageFor(overId, longReply[10]), undefined, "a repeated line beyond the cap cannot match the prefix");
  assert.equal((await pageFor(overId, longReply[0])).offset, 0, "can jump back to the beginning");
  const nextId = await addReply("Next", ["A new answer."]);
  assert.equal(matchAnswerRows(rows(["A new answer."]), indexAnswer(await pageFor(nextId))).get(0), 1);
} finally {
  for (const [key, value] of original) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  await gateway?.app.close();
  await rm(dir, { recursive: true, force: true });
}
console.log("Answer lines passed: prompts, repeats, Markdown, wraps, jumps, drafts, dialogs, 8192/8193 and 30000+ lines.");
