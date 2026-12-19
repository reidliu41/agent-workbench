import { once } from "node:events";
import { createServer } from "node:http";
import { WebSocketServer, WebSocket } from "ws";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile, readFile, appendFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { build } from "vite";
import Database from "better-sqlite3";
import { chromium } from "playwright-core";
import { makeRequest, parseLesson, example, finishedSteps } from "../apps/web/src/learn/lesson.ts";
import { appendChapter, depths } from "../apps/web/src/learn/depth.ts";
import { arrow, branchPath, layout } from "../apps/web/src/learn/paper.ts";
import { storyboard } from "../apps/web/src/learn/storyboard.ts";
import { splitNarration, speechPlan, spokenText } from "../apps/web/src/learn/narration.ts";

assert.deepEqual(splitNarration("第一步。第二步！\n3.14 is a number. Try again?"), ["第一步。","第二步！","3.14 is a number.","Try again?"]);
const long = "先把四个词元算出来，".repeat(15);
const chunks = splitNarration(long);
assert.ok(chunks.length > 2 && chunks.every(s => s.length <= 42));
assert.equal(chunks.join(""), long);
assert.equal(spokenText("GPU 上的 KV Cache", "zh"), "G P U 上的 K V 缓存");

const plan = speechPlan("KV Cache 写入", "zh");
assert.equal(plan.spoken, "K V 缓存 写入");
assert.equal(plan.words[1].speech, plan.spoken.indexOf("写"));
assert.equal(plan.words[0].source, "KV Cache ".length);
const topic = makeRequest("What is a cache?");
const exampleLesson = { ...example(), id: topic.id };
const good = JSON.stringify(exampleLesson);
assert.equal(parseLesson("Answer\n" + good, topic).steps.length, 4);
const compact = makeRequest("kv cache", undefined, true);
assert.equal(compact.course.depth,"deep");
assert.match(compact.instructions, /chapter 1 of 4/);
assert.ok(!compact.instructions.includes("75 Chinese characters"));
assert.match(makeRequest("kv cache", undefined, true, "quick").instructions,/exactly 3 short steps/);
assert.match(makeRequest("kv cache", undefined, true, "guided").instructions,/chapter 1 of 2/);
let series = parseLesson(good,topic);
for (const name of depths.deep.chapters.slice(1)) {
  const req = makeRequest("", undefined, true, "quick", series);
  assert.ok(req.instructions.includes(name));
  assert.ok(req.instructions.length < 4000);
  assert.equal(req.extend, topic.id);
  assert.equal(JSON.parse(req.material).question,"What is a cache?");
  const next = parseLesson(JSON.stringify({id:req.id,title:name,steps:exampleLesson.steps.slice(0,2)}),req);
  const combined = appendChapter(series, next);
  assert.throws(()=>appendChapter(combined, next));
  assert.equal(combined.steps.length,series.steps.length+2);
  assert.equal(combined.steps[0],series.steps[0]);
  series = combined;
}
assert.equal(series.id,topic.id);
assert.deepEqual(series.course.starts,[0,4,6,8]);
const part = JSON.stringify({ id: compact.id, title: "Lesson", steps: [
  { ...exampleLesson.steps[0], say: 'This "}" is in a string. A backslash \\ is safe.' }, ...exampleLesson.steps.slice(1)
] });
const interrupted = part.slice(0, part.indexOf('"say"', part.indexOf('"say"') + 1) + 13);
assert.equal(finishedSteps(interrupted, compact).steps.length, 1);
assert.equal(finishedSteps(interrupted, topic), undefined);
assert.equal(finishedSteps(interrupted.slice(0, interrupted.indexOf('"nodes"')), compact), undefined);
assert.equal(finishedSteps(interrupted.replace('["a","block","写入"]','["a","missing","写入"]'), compact), undefined);
assert.equal(finishedSteps(interrupted + "x".repeat(65537), compact), undefined);
assert.throws(() => parseLesson(good, makeRequest("Wrong thread")));
assert.throws(() => parseLesson(good.replace('"写入"', '"x"').replace('["a","block","x"]','["a","missing","x"]'), topic));
assert.throws(() => parseLesson("x".repeat(65537), topic));
const question = makeRequest("Explain", { lesson: exampleLesson, point: { link: 0 }, index: 1, review: false });
assert.match(question.prompt, /"selected":\["a","block","读取"\]/);
assert.equal(question.parent.index, 1);
assert.ok(question.instructions.length <= 4000 && question.material.includes("Explain"));
const demo = exampleLesson.steps[0];
const parts = splitNarration(demo.say);
const show = storyboard(demo, parts);
assert.deepEqual(show(0, 1).nodes, ["a"]);
assert.equal(show(1, parts[1].indexOf("写入")).edges.length, 0);
assert.deepEqual(show(1, parts[1].indexOf("写入") + 1).edges, [0]);
assert.equal(show(2, parts[2].length), undefined);
const secondStep = exampleLesson.steps[1];
const parallel = [["a","b","read"],["a","b","write"],["b","a","return"]];
const lanes = parallel.map((edge,i) => arrow(...(i === 2 ? [[422,155],[122,155]] : [[122,155],[422,155]]), parallel,i).y);
assert.equal(new Set(lanes).size, 3);
assert.equal(parseLesson(good, topic).steps[1].correct, 1);
assert.equal(parseLesson(good.replace('"correct":1','"correct":9'), topic).steps[1].choices, undefined);
const nestedQuiz = { question: "What can go wrong?", choices: ["Conflict", "Nothing"], correct: 0, answer: "A stale calendar." };
const readQuiz = quiz => parseLesson(JSON.stringify({ ...exampleLesson, steps: [{ ...demo, quiz }] }), topic).steps[0];
const parsedQuiz = readQuiz(nestedQuiz);
for (const field of Object.keys(nestedQuiz)) assert.deepEqual(parsedQuiz[field], nestedQuiz[field]);
assert.equal(readQuiz({ ...nestedQuiz, correct: 2 }).choices, undefined);
const sub = { ...exampleLesson, id:"followup", parent:question.parent };
const map = layout([sub,exampleLesson], sub, {[topic.id]:1});
assert.equal(map.scenes.length,3);
assert.equal(map.scenes[2].x, map.scenes[1].x);
assert.ok(map.scenes[2].y > map.scenes[1].height);
assert.equal(layout([sub,exampleLesson], sub, {}).scenes.length,3,"old progress includes the interrupted step");
assert.equal(branchPath(map.scenes[2]).x,272,"question is attached to the selected action");
const secondParts = splitNarration(secondStep.say);
const initialState = JSON.stringify({ id:topic.id, title:"Counter", steps:[{...secondStep,
  nodes:secondStep.nodes.map(n => n[0] === "block" ? ["block","7 号块","引用 1"] : n) }] });
assert.equal(parseLesson(initialState,topic).steps[0].nodes[1][2],"引用 2");
const change = storyboard(secondStep, secondParts);
assert.equal(change(0, secondParts[0].length).values.get("block"), "引用 1");
assert.equal(change(2, secondParts[2].length).values.get("block"), "引用 2");
const old = storyboard({ ...demo, cues: undefined }, parts);
assert.equal(old(0, 1).nodes.length, 1);
assert.equal(old(1, parts[1].length).nodes.length, 2);
const broken = JSON.stringify({ ...exampleLesson, steps: [{ ...demo, cues: [["oops", "missing"]] }] });
assert.deepEqual(parseLesson(broken, topic).steps[0].cues, []);

const cwd = process.cwd(), root = await mkdtemp(join(tmpdir(), "aw-learn-"));
const state = join(root, "state.json"), command = join(root, "codex.mjs"), token = randomUUID();
const threads = [1, 2].map(i => ({ id: randomUUID(), name: "Sample " + i, cwd: root,
  path: join(root, i + ".jsonl"), preview: "Example", createdAt: 1700000000, updatedAt: 1700000000 }));
let browser, app, page;
const server = createServer();
const daemon = new WebSocketServer({ server });
const samples = [];
let cancelled = 0;
daemon.on("connection", ws => ws.on("message", raw => {
  const { method, id, params } = JSON.parse(String(raw));
  const send = result => ws.send(JSON.stringify({ id, result }));
  if (method === "initialize") send({});
  if (method === "thread/turns/list") send({ data: [{ id: "current" }] });
  if (method === "thread/sample/cancel") cancelled++;
  if (method !== "thread/sample") return;
  assert.ok(params.allowInProgressTurn && params.expectedTurnId === "current");
  samples.push(params);
  if (params.prompt.includes("Keep my draft")) return;
  const instruction = JSON.parse(params.prompt.split("Current question: ")[1]);
  const requestId = instruction.match(/"id":"([0-9a-f]{32})"/)[1];
  if (params.prompt.includes("short stream")) {
    const chunk = interrupted.replace(compact.id, requestId);
    for (const delta of [chunk.slice(0, 33), chunk.slice(33)])
      ws.send(JSON.stringify({ method: "thread/sample/textDelta", params: { requestId: id, delta } }));
    ws.send(JSON.stringify({ id, error: { code: -32603, message: "sample timed out" } }));
    return;
  }
  const text = params.prompt.includes("invalid drawing") ? "{}" :
    instruction.includes("exactly two illustrated steps") ? JSON.stringify({ ...exampleLesson, title:"Chapters", id:requestId, steps:exampleLesson.steps.slice(0,2) }) :
    JSON.stringify({ ...exampleLesson, id: requestId, title: "Answer", steps: [{ ...demo, say:"</p><script>throw 0</script>" }] });
  send({ sourceTurnId: "current", text });
}));
const errors = [], network = [];
const log = async () => (await readFile(state + ".log", "utf8")).trim().split("\n").map(JSON.parse);
try {
  Object.assign(process.env, { HOME: root, CODEX_HOME: root, CODEX_CLI_COMMAND: command, AGENT_WORKBENCH_TEST_CODEX_STATE: state,
    OPENCODE_DB: join(root, "test.db"), CLAUDE_CONFIG_DIR: join(root, "claude"), AGENT_WORKBENCH_TEST_SKILLS_HOME: root,
    AGENT_WORKBENCH_CAPTURE_DIR: join(root, "captures") });
  const { assistantReply, readLessonReply } = await import("../apps/server/src/learnReplies.ts");
  const assistant = { role: "assistant", content: [{ type: "text", text: good }] };
  const claude = { type: "assistant", message: assistant };
  assert.equal(assistantReply(JSON.stringify(claude), "claude", topic.id), good);
  for (const item of [{ ...claude, isSidechain: true }, { ...claude, type: "user" },
    { type: "assistant", message: { role: "assistant", content: [{ type: "thinking", text: good }] } }]) {
    assert.equal(assistantReply(JSON.stringify(item), "claude", topic.id), undefined);
  }
  const db = new Database(process.env.OPENCODE_DB);
  db.exec("CREATE TABLE session_v2(id TEXT,directory TEXT,title TEXT,time_created INT,time_updated INT); CREATE TABLE session_message(id TEXT,session_id TEXT,seq INT,type TEXT); CREATE TABLE session_part(message_id TEXT,session_id TEXT,ordinal INT,type TEXT,data TEXT)");
  db.exec("INSERT INTO session_message VALUES('a','ses_test',1,'assistant')");
  db.prepare("INSERT INTO session_part VALUES('a','ses_test',1,'text',?)").run(JSON.stringify({ text: good }));
  db.prepare("INSERT INTO session_part VALUES('a','ses_test',2,'reasoning',?)").run(JSON.stringify({ text: good + " private" }));
  db.close();
  assert.deepEqual(await readLessonReply("opencode","ses_test",topic.id), { text: good });
  assert.deepEqual(await readLessonReply("opencode","ses_other",topic.id), {});
  await mkdir(join(root, "app-server-control"));
  server.listen(join(root,"app-server-control","app-server-control.sock"));
  await once(server, "listening");
  await writeFile(state, JSON.stringify({ threads }));
  for (const item of threads) await writeFile(item.path, JSON.stringify({ type: "session_meta", payload: item }) + "\n");
  // Reuse the test CLI's RPC and session selection, with a small interactive
  // composer that preserves an existing draft on resize.
  const fixture = await readFile(new URL("fixtures/codex-cli.mjs", import.meta.url), "utf8");
  const raw = "  process.stdin.setRawMode?.(true);";
  assert.ok(fixture.includes(raw));
  await writeFile(command, fixture.slice(0, fixture.indexOf(raw) + raw.length).replace("0.174.0","0.179.0") + String.raw`
  let draft = false, history = false;
  function draw() {
    const row = process.stdout.rows - 2;
    const at = n => "\x1b[" + n + ";1H";
    process.stdout.write("\x1b[?2004h\x1b[2J\x1b[HSession" +
      (history ? at(row - 2) + "   ↓ Back to bottom · esc" + at(row + 2) + "enter/esc latest" : "") +
      at(row) + "\x1b[48;5;236m› " + (draft ? "sample draft" : "\x1b[2mAsk Codex to do anything") +
      "\x1b[0m" + (history ? "\x1b[1;4H" : at(row) + "\x1b[2C"));
  }
  process.stdout.write("\x1b[?1049h");
  draw();
  process.stdout.on("resize", draw);
  process.stdin.on("data", chunk => {
    const data = chunk.toString();
    log({kind:"tty.input", id, data});
    if (data === "z") { draft = true; draw(); }
    if (data === "h") { history = true; draw(); }
    if (data === "\x1b[1;5F" && history) { history = false; setTimeout(draw, 70); }
  });
}
`, { mode: 0o755 });
  const outDir = join(root,"apps/web/dist");
  await build({ root: join(cwd, "apps/web"), configFile: false, logLevel: "error",
    build: { outDir, rollupOptions: { input: [join(cwd,"apps/web/index.html"),join(cwd,"apps/web/mobile/index.html")] } } });
  const { createWorkbenchServer } = await import("../apps/server/src/index.ts");
  process.chdir(root);
  ({ app } = await createWorkbenchServer({ host: "127.0.0.1", token, port: 0, storePath: join(root,"work.json"), worktreeRoot: join(root,"projects"), skillHome: root }));
  const base = "http://127.0.0.1:" + app.server.address().port;
  assert.equal((await fetch(base + "/api/sessions/fake/learn/" + topic.id)).status, 401);
  const headers = { Authorization: "Bearer " + token };
  assert.equal((await fetch(base + "/api/sessions/fake/learn/no", { headers })).status, 400);
  browser = await chromium.launch({ executablePath: process.env.AGENT_WORKBENCH_CHROME_PATH });
  page = await browser.newPage({ viewport: { width: 1480, height: 920 } });
  page.on("pageerror", e => errors.push(e.message));
  page.on("request", req => network.push(new URL(req.url()).pathname));
  page.setDefaultTimeout(6000);
  await page.addInitScript(() => {
    window.spoken = [];
    Object.defineProperty(window,"speechSynthesis",{value:{
      getVoices: () => [
        {localService:false,lang:"zh-CN",name:"Remote",voiceURI:"remote"},
        {localService:true,lang:"zh-HK",name:"Other",voiceURI:"other",default:true},
        {localService:true,lang:"zh-CN",name:"Mandarin",voiceURI:"mandarin"},
        {localService:true,lang:"cmn_Hans_CN",name:"Local 2",voiceURI:"local2"}
      ],
      speak: s => { window.speech = s; s.onstart?.(); window.spoken.push([s.text,s.rate,s.voice.localService,s.voice.voiceURI]); },
      cancel: () => { window.speech = undefined; }
    }});
    window.SpeechSynthesisUtterance = class { constructor(text) { this.text = text; } };
  });
  const url = base + "/?token=" + token + "&backend=codex&session=" + threads[0].id;
  // A browser tab may still have feature flags from the previous gateway.
  await page.route("**/api/health", async route => {
    const response = await route.fetch();
    const health = await response.json();
    delete health.features.learn;
    delete health.features.sideChat;
    await route.fulfill({ response, json: health });
  });
  await page.goto(url);
  await page.locator(".terminal-status.running").first().waitFor();
  assert.ok(!network.some(n => n.includes("/learn/") || n.includes("/LearnPanel-")));
  const click = name => page.getByRole("button", { name, exact:true }).click();
  const board = page.locator(".learn-board");
  await click("Toggle Learn");
  const oldGateway = page.getByText(/Restart AW when/);
  await oldGateway.waitFor();
  assert.ok(await page.getByText("Teach me").isDisabled());
  await click("Close lesson panel");
  await page.unroute("**/api/health");
  await click("Toggle Learn");
  await page.getByLabel("Lesson topic").waitFor();
  await oldGateway.waitFor({ state: "hidden" });
  await click("Preview");
  assert.match(await page.getByLabel("Learn request").inputValue(), /topic we just discussed/);
  assert.ok(!network.some(n => n.includes("/learn/")));
  await click("Try offline · KV Cache →");
  await board.waitFor();
  const paragraphs = page.locator(".learn-narration button");
  assert.equal(await paragraphs.count(), 1);
  assert.equal(await page.getByLabel("Playback speed").inputValue(), "0.85");
  assert.equal(await board.locator(".learn-tile").count(), 1);
  await click("Full text");
  assert.equal(await paragraphs.count(), 3);
  assert.equal(await board.locator(".learn-tile").count(), 2);
  await click("By paragraph");
  await page.getByLabel("Playback speed").selectOption("2");
  await click("Play");
  await delay(270);
  const partial = await paragraphs.first().textContent();
  assert.ok(partial.length && partial.length < parts[0].length);
  await click("Pause");
  const frozen = await paragraphs.first().textContent();
  await delay(320);
  assert.equal(await paragraphs.first().textContent(), frozen);
  await click("Resume");
  await page.getByText("Next →", {exact:true}).waitFor();
  await delay(600);
  assert.equal(await paragraphs.count(), 1);
  assert.equal(await paragraphs.first().textContent(), parts[0]);
  assert.equal(await page.evaluate(() => window.spoken.length), 0);
  assert.equal(await board.locator(".learn-arrow").count(), 0);
  await page.getByLabel("Playback speed").selectOption("0.85");
  await click("Voice");
  const speaker = page.getByLabel("Local voice");
  await speaker.locator("option").nth(1).waitFor({state:"attached"});
  assert.ok(!(await speaker.textContent()).includes("Remote"));
  await click("Next →");
  const spoken = n => page.waitForFunction(n => window.spoken.length === n, n, {timeout:3000});
  const boundary = word => page.evaluate(word => {
    const speech = window.speech;
    speech.onboundary({ name:"word", charIndex:speech.text.indexOf(word) });
  }, word);
  await spoken(1);
  assert.deepEqual(await page.evaluate(() => window.spoken[0].slice(1)), [0.85,true,"mandarin"]);
  assert.equal(await paragraphs.count(), 2);
  await boundary("写入");
  // React commits the speech callback asynchronously. Check before fallback pacing resumes.
  await paragraphs.nth(1).filter({ hasText: "写" }).waitFor({ timeout: 750 });
  assert.equal(await board.locator(".learn-arrow").count(),1);
  await page.evaluate(() => window.speech.onend());
  await paragraphs.nth(1).filter({ hasText: parts[1] }).waitFor();
  assert.equal(await paragraphs.nth(1).textContent(), parts[1]);
  await delay(650);
  assert.equal(await page.evaluate(() => window.spoken.length),1, "manual pacing waits after a spoken line");
  await speaker.selectOption("local2");
  await click("Next →");
  await spoken(2);
  assert.equal(await page.evaluate(() => window.spoken[1][3]), "local2");
  await page.locator(".learn-tile").first().click();
  assert.ok(await page.evaluate(() => !window.speech));
  await click("Resume");
  await spoken(3);
  await page.evaluate(() => window.dispatchEvent(new Event("aw:voice-approval")));
  await page.getByRole("button",{name:"Resume",exact:true}).waitFor();
  assert.ok(await page.evaluate(() => !window.speech));
  await click("Auto");
  await click("Next step");
  for (let i = 0; i < secondParts.length; i++) {
    await spoken(4 + i);
    await page.evaluate(() => window.speech.onend());
  }
  await page.getByRole("button",{name:"Next step →",exact:true}).waitFor();
  assert.equal(await paragraphs.count(), secondParts.length);
  assert.match(await board.textContent(), /引用 2/);
  assert.ok(await page.locator(".learn-narration").evaluate(el => el.scrollTop > 0 && el.scrollHeight - el.scrollTop <= el.clientHeight + 1));
  await click("Auto");
  await click("Voice");
  if (process.env.AW_LEARN_SCREEN) await page.locator(".learn-panel").screenshot({path:process.env.AW_LEARN_SCREEN,animations:"disabled"});
  await click("Expand Learn");
  await page.locator(".learn:popover-open").waitFor();
  await click("A · 能，A 已经结束");
  await page.getByText("Try again", {exact:true}).waitFor();
  await click("B · 不能，B 还在读");
  await page.locator(".learn-quiz [role=status]").filter({hasText:"引用计数"}).waitFor();
  await click("Fit");
  assert.equal(await board.locator(".paper-scene").count(),2);
  await click("Zoom in drawing");
  await click("Zoom out drawing");
  await click("Follow");
  await delay(710);
  const screen = await board.locator(".paper-viewport").boundingBox();
  const transcript = await page.locator(".learn-transcript").boundingBox();
  assert.ok(screen.width > 680 && transcript.x > screen.x + screen.width);
  const node = board.locator(".learn-tile").first();
  const target = await node.boundingBox();
  const drag = async (x,y,dx,dy) => {
    await page.mouse.move(x,y); await page.mouse.down();
    await page.mouse.move(x+dx,y+dy,{steps:8}); await page.mouse.up();
  };
  await drag(target.x + target.width/2, target.y+target.height/2, 15, 25);
  assert.ok((await node.boundingBox()).y > target.y + 12);
  await node.click();
  await click("Color 3");
  await node.click();
  const ink = board.locator(".paper-scene[data-current=true] polyline");
  await click("✎ Pen");
  await drag(screen.x + screen.width * .25, screen.y + screen.height * .51, 90, -3);
  assert.equal(await ink.count(),1);
  await click("Undo stroke");
  assert.equal(await ink.count(),0);
  await drag(screen.x + screen.width * .25, screen.y + screen.height * .51, 75, -10);
  await click("✎ Pen");
  await click("Dock Learn");
  if (process.env.AW_LEARN_EXAMPLE) {
    await page.locator(".learn-scroll details summary").last().click();
    const exampleFile = page.waitForEvent("download");
    await click("Export HTML");
    await (await exampleFile).saveAs(process.env.AW_LEARN_EXAMPLE);
    await page.locator(".learn-scroll details summary").last().click();
  }
  await click("Edit drawing");
  await page.getByLabel("Value 2").fill("My change");
  await click("Save drawing");
  await click("Edit drawing");
  await click("Start blank");
  await click("+ Node");
  await page.getByLabel("Name 1").fill("Value");
  await click("+ Node");
  await page.getByLabel("Name 2").fill("Reader");
  await click("+ Arrow");
  await page.getByLabel("Action",{exact:true}).fill("send");
  await click("Save drawing");
  assert.match(await board.textContent(),/Value → Reader send/);
  await click("Restore original");
  await click("Edit drawing");
  await page.getByLabel("Value 2").fill("My change");
  await click("Save drawing");
  await click("Close lesson panel");
  await click("Toggle Learn");
  await board.waitFor();
  assert.match(await board.textContent(), /My change/);
  assert.equal(await ink.count(), 1, "saved ink survives closing Learn");
  await page.locator(".learn-links button").first().click();
  await page.getByLabel("Follow-up question").fill("Explain this link");
  await click("Preview");
  assert.match(await page.getByLabel("Learn request").inputValue(), /"learnerDrawing".*"My change".*"selected":\["a","block"/);
  assert.ok(!network.some(n => n.includes("/learn/")));
  await click("Ask session");
  await page.getByText("‹ Resume", { exact:false }).waitFor();
  await click("Fit");
  assert.equal(await board.locator(".paper-scene").count(),3);
  await click("Follow");
  assert.equal(samples.length, 1);
  assert.equal(samples[0].threadId, threads[0].id);
  assert.match(samples[0].prompt, /Explain this link/);
  assert.match(samples[0].prompt, /in one step/);
  assert.ok(!network.some(n => n.includes("/learn/")), "direct replies should not poll");
  const data = (await log()).filter(e => e.kind === "tty.input").map(e=>e.data).join("");
  assert.ok(!data.includes("AW Learn"));
  await click("Full text");
  await page.locator(".learn-narration").filter({hasText:"throw 0"}).waitFor();
  await page.locator(".learn-return").first().click();
  assert.match(await board.textContent(), /My change/);
  await click("Preview");
  const id = (await page.getByLabel("Learn request").inputValue()).match(/"id":"([0-9a-f]{32})"/)[1];
  await click("I sent it manually");
  const reply = JSON.stringify({ ...exampleLesson, id, title: "Answer", steps: [{...exampleLesson.steps[0],say:"</p><script>throw 0</script>"}] });
  const record = payload => JSON.stringify({type:"event_msg",payload}) + "\n";
  await appendFile(threads[0].path,record({type:"user_message",message:reply}) + record({type:"task_complete",last_agent_message:good}));
  await appendFile(threads[1].path,record({type:"task_complete",last_agent_message:reply}));
  const first = await readLessonReply("codex",threads[0].id,id);
  assert.ok(first.version && !first.text);
  assert.deepEqual(await readLessonReply("codex",threads[0].id,id,first.version), first);
  await click("Close lesson panel");
  await delay(150);
  const before = network.length;
  await appendFile(threads[0].path,record({type:"task_complete",last_agent_message:reply}));
  await delay(1750);
  assert.ok(!network.slice(before).some(n => n.includes("/learn/")));
  await click("Toggle Learn");
  await page.getByText("‹ Resume", { exact:false }).waitFor();
  await click("Full text");
  await page.locator(".learn-narration").filter({hasText:"throw 0"}).waitFor();
  await page.locator(".learn-return").first().click();
  assert.match(await board.textContent(), /My change/);
  await page.locator(".learn-scroll details summary").last().click();
  const download = page.waitForEvent("download");
  await click("Export HTML");
  const path = join(root, "lesson.html");
  await (await download).saveAs(path);
  const html = await readFile(path, "utf8");
  assert.ok(html.includes("My change") && !html.includes(token) && !html.includes(threads[0].id));
  const file = await browser.newPage();
  await file.goto(pathToFileURL(path).href);
  assert.equal(await file.locator("article:visible").count(),1);
  await file.locator("#next").click();
  assert.match(await file.locator("article:visible").textContent(), /My change/);
  assert.equal(await file.locator("article:visible polyline").count(),1);
  await file.close();
  await click("+ New");
  await page.locator(".native-terminal-surface").first().click();
  await page.keyboard.press("h");
  await page.locator(".xterm-rows").filter({ hasText: "Back to bottom" }).first().waitFor();
  await delay(220);
  const depth = name => page.getByRole("button",{name,exact:true});
  assert.equal(await depth("Deep dive").getAttribute("aria-pressed"), "true");
  await click("Quick");
  await click("Preview");
  assert.match(await page.getByLabel("Learn request").inputValue(), /exactly 3 short steps/);
  await click("Guided");
  assert.equal(await page.getByLabel("Learn request").count(),0);
  await click("Preview");
  assert.match(await page.getByLabel("Learn request").inputValue(), /chapter 1 of 2/);
  await click("Deep dive");
  await page.getByLabel("Lesson topic").fill("Explain a sample connector");
  await click("Preview");
  const nextId = (await page.getByLabel("Learn request").inputValue()).match(/"id":"([0-9a-f]{32})"/)[1];
  await click("Teach me");
  await page.getByText("+ New").first().waitFor();
  await page.locator(".learn-board").waitFor();
  const restored = (await log()).filter(e => e.kind === "tty.input").map(e => e.data).join("");
  assert.ok(!restored.includes("\x1b[1;5F") && !restored.includes("AW Learn"), "leave history and main input alone");
  assert.ok(samples[1].prompt.includes(nextId));
  assert.match(samples[1].prompt, /chapter 1 of 4/);
  assert.equal(await page.locator(".learn-progress button").count(),2);
  const savedId = await page.getByLabel("Lesson library").inputValue();
  assert.equal(samples.length,2,"no automatic follow-on request");
  await page.getByLabel("Follow-up question").fill("Save this question");
  for (let i=2;i<=4;i++) {
    await click("Next chapter →");
    await page.locator(".learn-chapter").filter({hasText:"Chapter " + i + " / 4"}).waitFor();
    assert.equal(await page.getByLabel("Lesson library").inputValue(),savedId);
    assert.equal(await page.locator(".learn-progress button").count(),2*i);
    assert.match(samples[i].prompt, /previousSteps/);
    assert.match(samples[i].prompt, /Explain a sample connector/);
    assert.equal(await page.getByLabel("Follow-up question").inputValue(), "Save this question");
  }
  assert.equal(await depth("Next chapter →").count(),0);
  await click("Guided");
  await click("Close lesson panel");
  await click("Toggle Learn");
  await page.locator(".learn-chapter").filter({hasText:"Chapter 4 / 4"}).waitFor();
  assert.equal(await depth("Guided").getAttribute("aria-pressed"),"true");
  await click("Step 1");
  await page.locator(".learn-chapter").filter({hasText:"Chapter 1 / 4"}).waitFor();
  assert.equal(await page.locator(".learn-progress button").count(),8);
  await click("Next chapter →");
  await page.locator(".learn-chapter").filter({hasText:"Chapter 2 / 4"}).waitFor();
  assert.equal(samples.length,5,"returning to saved chapters requires no new sample");
  await click("Deep dive");
  assert.match(await page.locator(".xterm-rows").first().textContent(), /Back to bottom/);
  await click("+ New");
  await page.getByLabel("Lesson topic").fill("invalid drawing");
  await click("Teach me");
  await page.getByText(/incomplete drawing/).waitFor();
  assert.equal(await page.getByLabel("Lesson topic").inputValue(), "invalid drawing");
  await click("Preview");
  const importId = (await page.getByLabel("Learn request").inputValue()).match(/"id":"([0-9a-f]{32})"/)[1];
  await click("I sent it manually");
  await appendFile(threads[0].path,record({type:"task_complete",last_agent_message:JSON.stringify({ id:importId, steps:[] })}));
  await page.getByLabel("Lesson JSON").waitFor();
  await page.getByLabel("Lesson JSON").fill(reply);
  await click("Import");
  await page.getByText(/Invalid lesson/).waitFor();
  await page.getByLabel("Lesson JSON").fill(JSON.stringify({...exampleLesson,id:importId}));
  await click("Import");
  await page.locator(".learn-scroll details summary").last().click();
  await click("Delete lesson");
  await click("Confirm delete");
  await page.getByLabel("Lesson topic").waitFor();
  assert.equal(await page.getByLabel("Lesson library").locator("option").count(),5);
  await click("Close lesson panel");
  await click("Toggle shell");
  await page.locator(".native-project-shell").waitFor();
  await click("Toggle shell");
  await page.locator(".native-terminal-surface").first().click();
  await page.keyboard.press("z");
  await delay(300);
  assert.ok((await log()).some(e => e.kind === "tty.input" && e.data === "z"));
  await click("Toggle Learn");
  await page.getByLabel("Lesson library").selectOption({label: "KV Cache · 两位读者，一本书"});
  await page.getByLabel("Follow-up question").fill("Keep my draft");
  await click("Ask session");
  await page.locator(".learn-wait").waitFor();
  await delay(180);
  await click("Cancel");
  await delay(150);
  assert.equal(cancelled, 1);
  assert.equal(await page.getByLabel("Follow-up question").inputValue(), "Keep my draft");
  assert.equal((await log()).filter(e=>e.kind==="tty.input").map(e=>e.data).join("").includes("Keep my draft"), false);
  await click("Restore original");
  await click("Full text");
  assert.match(await board.textContent(), /引用 2/);
  await page.locator('.native-session-row[data-session-id="' + threads[1].id + '"] .native-session-row-open')
    .dragTo(page.locator(".native-session-view"));
  const second = page.locator('.session-pane[data-session-id="' + threads[1].id + '"]');
  await second.getByRole("button", {name:"Toggle Learn"}).click();
  await second.getByLabel("Lesson topic").waitFor();
  assert.equal(await second.getByLabel("Lesson library").locator("option").count(),1);
  await second.getByLabel("Lesson topic").fill("short stream");
  await second.getByRole("button", { name: "Teach me" }).click();
  await second.getByText(/Codex stopped early/).waitFor();
  assert.equal(await second.getByLabel("Lesson topic").inputValue(), "short stream");
  assert.equal(await second.getByLabel("Lesson library").locator("option").count(),1);
  await second.getByRole("button", { name: "Open 1 finished step" }).click();
  await second.locator(".learn-board").waitFor();
  assert.equal(await second.locator(".learn-progress button").count(), 1);
  assert.match(await second.getByLabel("Lesson library").locator("option:checked").innerText(), /Partial/);
  assert.equal(cancelled, 1, "do not cancel an already failed sample");
  assert.match(await board.first().textContent(), /引用 2/);
  await page.goto(base + "/mobile/?token=" + token + "&backend=codex&session=" + threads[0].id);
  await page.setViewportSize({width:375,height:720});
  await page.locator(".mobile-tools").click();
  await click("Toggle Learn");
  await board.waitFor();
  assert.ok(await page.locator(".learn-scroll").evaluate(n=>n.scrollWidth <= n.clientWidth && n.clientHeight > 100));
  if (process.env.AW_LEARN_SCREEN) await page.locator(".learn-panel").screenshot({path:process.env.AW_LEARN_SCREEN + ".mobile.png",animations:"disabled"});
  await page.evaluate(() => {window.speechSynthesis.getVoices = () => [{lang:"zh-CN",localService:false}];});
  await click("Voice");
  await click("Play");
  await page.locator(".learn [role=status]").filter({hasText:"local voice"}).waitFor();
  await click("Pause");
  const interruptedAt = await paragraphs.first().textContent();
  await board.locator(".learn-tile").first().click();
  await click("Explain this");
  await page.getByText("‹ Resume", { exact:false }).click();
  assert.equal(await paragraphs.first().textContent(), interruptedAt, "restore the exact spoken position");
  await click("Close lesson panel");
  assert.ok(await page.locator(".native-terminal-surface").first().isVisible());
  assert.deepEqual(errors,[]);
  console.log("Learn passed: depth controls, chapter continuation and reload, camera, drag, ink and undo, quiz, resume at word, gateway refresh, transcript recovery, draft protection, local voice choice, speech sync, text-only playback, paragraph replay, interruption, isolated replies, lazy loading, edits, persistence, isolated sampling, no PTY input, follow-up, export, Shell and mobile.");
} catch (error) {
  console.error(errors, await page?.locator(".learn").first().innerText({timeout:500}).catch(()=>""));
  throw error;
} finally {
  await browser?.close();
  if (app?.server.listening) {
    const url = "127.0.0.1:" + app.server.address().port;
    const tasks = await (await fetch("http://" + url + "/api/tasks?token=" + token)).json();
    const socket = new WebSocket("ws://" + url + "/ws?token=" + token);
    await once(socket, "open");
    for (const task of tasks) for (const type of ["shell.stop", "terminal.stop"]) socket.send(JSON.stringify({ type, taskId: task.id }));
    socket.close();
    await once(socket, "close");
  }
  for (const ws of daemon.clients) ws.terminate();
  daemon.close(); server.close();
  await app?.close();
  process.chdir(cwd);
  await delay(150);
  await rm(root,{recursive:true,force:true,maxRetries:4});
}
