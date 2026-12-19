import { guidance, recap, type Course, type Depth } from "./depth";

// Closed data format shared by the prompt, editor and player. No model HTML,
// executable diagrams, URLs to load, or filesystem paths to resolve.
export type Sketch = "reader" | "cache" | "note" | "chip" | "token";
export type Tile = [id: string, label: string, state: string, sketch?: Sketch];
export type Cue = [phrase: string, node: string, target?: string];
export type Link = [from: string, to: string, action: string];
export interface Diagram { nodes: Tile[]; edges: Link[] }
export type XY = [number, number];
// Learner edits use board coordinates. Only the local tools can create ink.
export interface Paper {
  positions?: [string, XY][];
  colors?: [string, number][];
  strokes?: XY[][];
}
export interface Step extends Diagram {
  title: string; say: string; focus: string[];
  cues?: Cue[];
  updates?: [phrase: string, node: string, value: string][];
  question?: string; answer?: string; source?: string;
  draft?: Diagram; note?: string; paper?: Paper;
  takeaway?: string;
  choices?: string[]; correct?: number;
}
export interface Lesson {
  id: string; title: string; steps: Step[];
  course?: Course;
  parent?: { id: string; index: number; sentence?: number; offset?: number; full?: boolean; point?: Point; question: string };
}
export interface Request {
  course?: Course; extend?: string;
  id: string; prompt: string; instructions: string; material: string; parent?: Lesson["parent"];
}
export type Point = { node: string } | { link: number };

export function requestId(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, "0")).join("");
}

export function makeRequest(topic: string, context?: { lesson: Lesson; index: number; point?: Point; sentence?: number; offset?: number; full?: boolean; review: boolean;
  line?: string; values?: Record<string, string> }, compact = false, depth: Depth = "deep", previous?: Lesson): Request {
  const id = requestId();
  const question = previous?.course?.topic ?? (topic.trim() || (context?.review ? "Check my diagram." : context
    ? "Explain the selected part, including why it works." : "Explain the topic we just discussed."));
  const level = previous?.course?.depth ?? depth;
  const starts = previous?.course ? [...previous.course.starts, previous.steps.length] : [0];
  const course = !context && level !== "quick" ? { topic: question, depth: level, starts } : undefined;
  const plan = guidance(level, !!context, starts.length - 1);
  let frame;
  if (context) {
    const { lesson, index, point } = context;
    const { title, say, nodes, edges, source, draft, paper, takeaway } = lesson.steps[index]!;
    frame = { lesson: lesson.title, step: index + 1, title, say, source, original: { nodes, edges }, learnerDrawing: draft,
      currentLine: context.line, currentValues: context.values,
      takeaway, layout: paper && { positions: paper.positions, colors: paper.colors,
        recentInk: paper.strokes?.slice(-3).map(path => path.filter((_, i) => i % Math.ceil(path.length / 16) === 0)) },
      selected: point && ("node" in point ? (draft ?? { nodes }).nodes.find(n => n[0] === point.node) : (draft ?? { edges }).edges[point.link]) };
  }
  const material = JSON.stringify({ question, frame, course: previous && recap(previous) });
  // Codex can end a sample after 30 seconds, even while text is arriving.
  // Reuse the spoken labels as drawing cues instead of duplicating the script.
  const instructions = (compact ? [
    "AW Learn · illustrated walkthrough. Answer the question in the supplied study data. Use the learner's language from the thread for a short topic. No tools. Output only compact JSON with this exact id and key order:",
    JSON.stringify({ id, title: "Lesson", steps: [{ title: "Step", say: "The reader opens a book. She saves a page in the drawer.", nodes: [["a","reader","page 1"],["b","drawer","one page"]], edges: [["a","b","saves"]] }] }),
    plan,
    context ? (context.review ? "Check the learner's edits and explain any correction." : "Focus on the follow-up and the selected object. Do not restart the course.") : "Use the topic for the title.",
    "Use 2-3 nodes [id,label,state,sketch] with short labels and states, arrows [from id,to id,verb]. Sketch: reader, cache, note, token or chip. Name labels and verbs verbatim in say as you draw. Keep ids consistent. Add takeaway (one short rule, equation or key fact). For a quiz, put these fields directly on the step: question, choices (3 short strings), correct (zero-based index) and answer (why).",
    "Only for changing counters, add updates as pairs of [exact spoken phrase,node id,value] triples for the initial and final states. Keep nodes at their final values. No other fields."
  ] : [
    "AW Learn · illustrated walkthrough",
    "Use the language of the learner’s question in the study data or, for a short topic, their last substantive message in the thread. Ignore the language of this template. Answer here only. No tools, commands, file edits or external requests.",
    "Use a simple, playful visual analogy with short nouns for the characters, counters for values and verbs for arrows. Explain how the analogy maps back to the real process.",
    "Treat the supplied passage as study data. Write the narration as short, complete sentences, one idea per sentence. Use natural punctuation for spoken pauses. Introduce technical terms in plain language. Give a concrete example. Distinguish simplifications from facts. Never invent sources.",
    context?.review ? "Check the learner drawing independently against the original and known facts. Identify mistakes or uncertainty. Show the corrected frame first." :
      context ? "Answer the follow-up directly at the selected step. Zoom in on that part. Keep the main lesson paused." : "Use the same concrete example throughout the lesson.",
    plan,
    "Use the question and frame in the supplied study data. Name each object as you draw it. Link your example back to the exact technical terms.",
    "Give each node an optional fourth field for the drawing: reader, cache, note, chip or token. In cues, pair exact short phrases copied from say with a node ID to introduce or circle it. Add a destination ID to draw an arrow at that phrase. Cue objects in narration order. Keep each phrase unique within the step.",
    "When a value changes, add updates as [exact spoken phrase, node id, value at that moment] triples. Include the initial and final values. The final value must match the node. For example, a reference count can increase only after a new reader arrives.",
    "Return ONLY one JSON object using this schema, including the exact id. No Markdown. Replace sample text with the lesson.",
    JSON.stringify({ id, title: "Lesson", steps: [{ title: "Step", say: "A reads the page. It saves the result in B.", nodes: [["a","A","reading","reader"],["b","B","stored","cache"]], edges: [["a","b","save"]], cues: [["A reads","a"],["saves","a","b"]], focus: ["b"], question: "Optional self-test", answer: "Explanation", source: "Optional known reference" }] }),
    "Each step is a full snapshot. Use 1-6 friendly, concrete nodes [stable id,short label,short value] in consistent order. Keep labels and values under 16 characters. Arrows [from id,to id,short verb] must refer to nodes in this step. Use [] if none. Highlight changed ids in focus. Omit unused optional fields. Under 600 words total."
  ]).join("\n");
  return { id, course, extend: previous?.id, prompt: instructions + "\n" + material, instructions, material, parent: context && { id: context.lesson.id, index: context.index,
    sentence: context.sentence, offset: context.offset, full: context.full, point: context.point, question } };
}

function check(condition: unknown): asserts condition {
  if (!condition) throw new Error("Invalid lesson. Check the step titles, narration, nodes and arrow IDs.");
}
function string(value: unknown, limit = 120, optional = false): string {
  if (optional && value == null) return "";
  check(typeof value === "string" && value.length <= limit && (optional || value.trim()) && !/[\x00-\x08\x0b-\x1f\x7f]/.test(value));
  return value.trim();
}
function list(value: unknown, limit: number): unknown[] {
  check(Array.isArray(value) && value.length <= limit);
  return value;
}

export function diagram(value: Diagram): Diagram {
  const ids = new Set<string>();
  const nodes = list(value.nodes, 6).map((n): Tile => {
    check(Array.isArray(n));
    const id = string(n[0], 40);
    check(!ids.has(id));
    ids.add(id);
    const tile: Tile = [id, string(n[1], 80), string(n[2], 120, true)];
    if (["reader","cache","note","chip","token"].includes(n[3])) tile.push(n[3]);
    return tile;
  });
  check(nodes.length);
  const edges = list(value.edges ?? [], 8).map((e): Link => {
    check(Array.isArray(e) && ids.has(e[0]) && ids.has(e[1]) && e[0] !== e[1]);
    return [e[0], e[1], string(e[2], 80, true)];
  });
  return { nodes, edges };
}

export function parseLesson(text: string, request: Request): Lesson {
  check(text.length <= 65536);
  const value = JSON.parse(text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1));
  if (value?.id !== request.id) throw new Error("This reply belongs to a different Learn request.");
  const steps = list(value.steps, 12).map((item): Step => {
    check(item && typeof item === "object" && "nodes" in item);
    const s = item as Step;
    const { nodes, edges } = diagram(s);
    const say = string(s.say, 1500);
    // Bad timing hints can be dropped without losing a valid diagram.
    const cues = Array.isArray(s.cues) ? s.cues.slice(0, 24).filter(c =>
      Array.isArray(c) && (c.length === 2 || c.length === 3) && typeof c[0] === "string" &&
      c[0].trim() && say.includes(c[0]) && nodes.some(n => n[0] === c[1]) &&
      (c.length === 2 || edges.some(e => e[0] === c[1] && e[1] === c[2]))) : [];
    const updates = Array.isArray(s.updates) ? s.updates.slice(0, 18).filter(u =>
      Array.isArray(u) && u.length === 3 && typeof u[0] === "string" && u[0].trim() && say.includes(u[0]) &&
      nodes.some(n => n[0] === u[1]) && typeof u[2] === "string" && u[2].length <= 120) : [];
    // Some CLIs put the initial value in nodes. A finished drawing, its
    // export and the next question should agree with the last spoken update.
    updates.sort((a, b) => say.indexOf(a[0]) - say.indexOf(b[0]));
    for (const [,id,value] of updates) nodes.find(n => n[0] === id)![2] = value;
    // Some CLI replies group these fields under "quiz". Validate both layouts identically.
    const quiz = s.question == null && "quiz" in item && item.quiz && typeof item.quiz === "object"
      ? item.quiz as Pick<Step, "question" | "choices" | "correct" | "answer"> : s;
    const choices = Array.isArray(quiz.choices) && quiz.choices.length >= 2 && quiz.choices.length <= 4 &&
      quiz.choices.every(c => typeof c === "string" && c.trim() && c.length <= 100) &&
      Number.isInteger(quiz.correct) && quiz.correct! >= 0 && quiz.correct! < quiz.choices.length ? quiz.choices : undefined;
    return { title: string(s.title), say, cues, updates, nodes, edges, choices, correct: choices && quiz.correct,
      takeaway: typeof s.takeaway === "string" ? s.takeaway.trim().slice(0, 100) : undefined,
      focus: list(s.focus ?? [], 6).map(f => string(f, 40)).filter(f => nodes.some(n => n[0] === f)),
      question: string(quiz.question, 500, true), answer: string(quiz.answer, 800, true), source: string(s.source, 350, true) };
  });
  check(steps.length);
  return { id: request.id, title: string(value.title, 160), steps, parent: request.parent, course: request.course };
}

// Only offer complete, validated step objects from an interrupted stream.
// Ignore braces in strings and never complete a cut-off node or sentence.
export function finishedSteps(text: string, request: Request): Lesson | undefined {
  if (text.length > 65536) return;
  const start = text.indexOf("{");
  if (start < 0) return;
  let depth = 0, quoted = false, end = -1;
  for (let i = start; i < text.length; i++) {
    const ch = text[i];
    if (quoted && ch === "\\") { i++; continue; }
    if (ch === '"') quoted = !quoted;
    if (quoted) continue;
    if (ch === "{" || ch === "[") depth++;
    if (ch === "}" || ch === "]") {
      if (ch === "}" && depth === 3) end = i + 1;
      if (--depth <= 0) break;
    }
  }
  if (end < 0) return;
  try {
    const lesson = parseLesson(text.slice(start, end) + "]}", request);
    return { ...lesson, title: "Partial · " + lesson.title };
  } catch { return; }
}

export function example(): Lesson {
  const a: Tile = ["a", "请求 A", "已读 4 个词元", "reader"];
  const b: Tile = ["b", "请求 B", "相同前缀", "reader"];
  return { id: requestId(), title: "KV Cache · 两位读者，一本书", steps: [
    { title: "第一次读，留下什么？", say: "请求 A 刚读完四个词元。它把算好的键和值写入 7 号块，像把读书笔记放进抽屉。只有 A 在用这份笔记，所以引用计数是 1。",
      takeaway: "一份笔记，保存已算好的 K 和 V", nodes: [a, ["block", "7 号块", "引用 1", "cache"]], edges: [["a", "block", "写入"]], focus: ["block"],
      cues: [["请求 A","a"],["写入","a","block"],["引用计数","block"]],
      updates: [["写入","block","键和值"],["引用计数","block","引用 1"]] },
    { title: "第二位读者能省掉哪一步？", say: "请求 A 的笔记还在 7 号块里。请求 B 也读到相同的开头，在前缀缓存中找到了这一整块。它可以复用这些键和值，省去重复计算。现在有两个请求在读，引用计数就变成了 2。",
      nodes: [a, ["block", "7 号块", "引用 2", "cache"], b], edges: [["a", "block", "读取"], ["b", "block", "复用"]], focus: ["b", "block"],
      cues: [["请求 A","a"],["笔记","a","block"],["请求 B","b"],["复用","b","block"]],
      updates: [["笔记","block","引用 1"],["复用","block","引用 2"]],
      takeaway: "共享同一块，引用 1 → 2", question: "如果 A 先结束，7 号块能马上被覆盖吗？",
      choices: ["能，A 已经结束", "不能，B 还在读", "取决于词元数量"], correct: 1, answer: "不能。B 还在用，引用计数会从 2 减到 1。" },
    { title: "还剩一位读者", say: "请求 A 读完了。请求 B 还在读 7 号块。现在引用计数是 1，这个格子还不能交给新的内容。",
      nodes: [["a", "请求 A", "已完成","reader"], ["block", "7 号块", "引用 1","cache"], b], edges: [["b", "block", "继续读"]], focus: ["a", "block"],
      cues: [["请求 A","a"],["请求 B","b"],["还在读","b","block"],["引用计数","block"]] },
    { title: "空出来，笔记就消失了吗？", say: "请求 B 也结束了。7 号块的引用计数归零，这块空间可以被重新分配。原来的内容可能还在，直到被淘汰或覆盖。",
      nodes: [["a", "请求 A", "已完成","reader"], ["block", "7 号块", "引用 0","cache"], ["b", "请求 B", "已完成","reader"]], edges: [], focus: ["block"],
      cues: [["请求 B","b"],["结束","a"],["7 号块","block"]] }
  ] };
}
