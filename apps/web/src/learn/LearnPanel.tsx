import React, { useLayoutEffect, useRef, useState } from "react";
import Whiteboard from "./Whiteboard";
import { appendChapter, depths, type Depth } from "./depth";
import { splitNarration } from "./narration";
import { Editor } from "./Board";
import { example, finishedSteps, makeRequest, parseLesson, type Lesson, type Point, type Request, type Step } from "./lesson";
import { useLibrary } from "./useLibrary";
import { usePlayback } from "./usePlayback";
import LessonWait from "./LessonWait";
import { useGatewayFeatures } from "../useGatewayFeatures";
import { storyboard } from "./storyboard";
import { sampleSession } from "../sampleSession";
import { SIDE_QUOTE_LIMIT } from "@agent-workbench/protocol";
import "./learn.css";
import "./whiteboard.css";

interface Props {
  taskId: string; token: string; enabled: boolean; selection?: string;
  codex?: { shared: boolean; running: boolean; sample: boolean };
  close: () => void; sendToMain?: (text: string, signal: AbortSignal) => Promise<void>;
}

function Quiz({ step, pause }: { step: Step; pause: () => void }) {
  const [choice, answer] = useState<number>();
  if (!step.choices) return <details className="learn-quiz" onToggle={e => { if (e.currentTarget.open) pause(); }}>
    <summary>{step.question}</summary>{step.answer && <p>{step.answer}</p>}
  </details>;
  return <section className="learn-quiz">
    <strong>{step.question}</strong>
    {step.choices.map((label,i) => <button className="secondary" key={i} aria-pressed={choice === i}
      data-result={choice === i ? choice === step.correct ? "right" : "wrong" : undefined}
      onClick={() => { pause(); answer(i); }}>{String.fromCharCode(65+i)} · {label}</button>)}
    {choice !== undefined && <p role="status">{choice === step.correct ? "✓ " + (step.answer || "Correct") : "Try again"}</p>}
  </section>;
}

function Narration({ lesson, index, player, disabled, full, setFull }: {
  lesson: Lesson; index: number; player: ReturnType<typeof usePlayback>; disabled: boolean; full: boolean; setFull: (v: boolean) => void;
}) {
  const transcript = useRef<HTMLDivElement>(null);
  const active = useRef<HTMLButtonElement>(null);
  const { parts, sentence, playing, offset } = player;
  useLayoutEffect(() => {
    const box = transcript.current, line = active.current;
    if (!box || !line) return;
    // Scroll only the transcript. Keep the diagram and the terminal stationary.
    if (!full) box.scrollTop = box.scrollHeight;
    else if (line.offsetTop < box.scrollTop || line.offsetTop + line.offsetHeight > box.scrollTop + box.clientHeight)
      box.scrollTop = line.offsetTop;
  }, [index, sentence, full, offset]);
  return <section className="learn-transcript" aria-label="Narration">
    <div className="learn-bar">
      <small>Line {sentence + 1} / {parts.length}{player.finished && !player.continuous ? " · Paused for you" : ""}</small>
      <button className="secondary" type="button" onClick={() => setFull(!full)}>{full ? "By paragraph" : "Full text"}</button>
    </div>
    <div ref={transcript} className="learn-narration" onWheel={e => { if (e.deltaY < 0 && playing) player.pause(); }}
      onTouchMove={() => { if (playing) player.pause(); }}>
      {!full && lesson.steps.slice(0,index).map((s,i) => <div className="learn-prior" key={i}>
        <small>{i + 1} · {s.title}</small><p>{s.say}</p>
      </div>)}
      <div className="learn-now">
        {parts.slice(0, full ? parts.length : sentence + 1).map((text, i) => <button
          key={index + "-" + i} type="button" disabled={disabled} ref={sentence === i ? active : undefined}
          title="Play from this paragraph" data-current={sentence === i} onClick={() => player.playFrom(i)}>
          {full || i !== sentence ? text : <>
            {text.slice(0, offset)}
            {!offset && !playing && <span className="learn-ready">Press Play to draw and explain this line.</span>}
            {playing && <span className="learn-pen" aria-hidden="true"/>}
          </>}
        </button>)}
      </div>
    </div>
  </section>;
}

export default function LearnPanel({ taskId, token, enabled, selection, close, codex, sendToMain }: Props) {
  // A tab can outlive the gateway it originally connected to.
  const refreshed = useGatewayFeatures(!enabled || !!codex && !codex.sample);
  const canImport = enabled || refreshed.learn === 1;
  const unavailable = !codex ? "Use Preview to send this request to the main CLI or import a reply manually."
    : !codex.shared ? "Private lessons need an Auto connection to Codex. You can still preview or import a lesson."
    : !codex.running ? "Reconnect Codex to ask Learn."
    : !codex.sample && refreshed.sideChat !== 1 ? "This gateway needs Side Chat support. Restart AW when it is safe to interrupt active tasks."
    : "";
  const library = useLibrary(taskId);
  const { lessons, lesson, index, pending, depth } = library;
  const course = lesson?.course;
  const chapters = course && depths[course.depth].chapters;
  const chapter = course?.starts.filter(start => start <= index).length ?? 0;
  const upcoming = chapters?.[chapter];
  const savedNext = course?.starts[chapter];
  const step = lesson?.steps[index];
  const [wide, expand] = useState(false);
  const panel = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = panel.current!;
    if (!wide || !el.showPopover) return;
    el.setAttribute("popover", "manual");
    el.showPopover();
    return () => { el.hidePopover(); el.removeAttribute("popover"); };
  }, [wide]);
  const [full, setFull] = useState(false);
  const [point, select] = useState<Point>();
  const [editing, edit] = useState(false);
  const [topic, setTopic] = useState("");
  const [{ error, partial, recovery }, setIssue] = useState<{ error: string; partial?: Lesson; recovery?: Request }>({ error: "" });
  function report(error: string, partial?: Lesson, recovery?: Request) { setIssue({ error, partial, recovery }); }
  const [preview, show] = useState<Request>();
  const [sending, setSending] = useState(false);
  const submission = useRef<AbortController | undefined>(undefined);
  useLayoutEffect(() => () => submission.current?.abort(), []);
  const [confirm, askDelete] = useState(false);
  const content = useRef<HTMLDivElement>(null);
  const player = usePlayback(step, () => {
    if (!lesson || index + 1 >= lesson.steps.length) return false;
    jump(lesson.id, index + 1, true);
    return true;
  });

  const frames = React.useMemo(() => step ? storyboard(step, player.parts) : undefined, [step, player.parts]);
  const frame = full || step?.draft ? undefined : frames?.(player.sentence, player.offset);
  const lastLine = player.sentence + 1 >= player.parts.length;
  function reset(playing = false) {
    if (!playing) player.pause();
    player.rewind();
    setFull(false);
    report(""); edit(false); select(undefined); show(undefined); askDelete(false);
    content.current?.scrollTo(0, 0);
  }
  function jump(id?: string, position?: number, playing = false) {
    reset(playing);
    if (!id || id !== lesson?.id) setTopic("");
    library.open(id, position);
  }
  function update(step: Step) {
    if (lesson) library.store({ ...lesson, steps: lesson.steps.map((s, i) => i === index ? step : s) });
  }
  function accept(value?: Lesson, request = pending) {
    if (value && request?.extend) {
      if (lesson?.id !== request.extend) throw new Error("The original lesson is unavailable.");
      const combined = appendChapter(lesson, value);
      reset();
      library.store(combined, lesson.steps.length);
      return;
    }
    reset();
    if (value) { library.store(value); setTopic(""); }
    else library.request();
  }
  function build(review = false) {
    return makeRequest(topic, lesson && { lesson, index, point, sentence: player.sentence, offset: player.offset, full, review,
      line: player.parts[player.sentence], values: frame && Object.fromEntries(frame.values) }, !!codex, depth);
  }
  function nextChapter() {
    if (!lesson || !upcoming) return;
    if (savedNext !== undefined) return jump(lesson.id, savedNext);
    player.pause();
    const next = makeRequest("", undefined, !!codex, depth, lesson);
    if (unavailable) show(next);
    else void submit(next);
  }
  async function submit(req: Request, main = false) {
    if (pending || submission.current || (main ? !sendToMain : unavailable)) return;
    if (!main && req.material.length > SIDE_QUOTE_LIMIT) return report("Select a shorter passage or shorten the question.");
    const controller = submission.current = new AbortController();
    setSending(true); report("");
    player.pause();
    let streamed = "";
    try {
      if (main && sendToMain) {
        await sendToMain(req.prompt, controller.signal);
        if (!controller.signal.aborted) { show(undefined); library.request(req); }
        return;
      }
      const text = await sampleSession(taskId, token, {
        question: req.instructions, quote: req.material, history: [],
      }, controller.signal, chunk => { if (streamed.length <= 65536) streamed += chunk; });
      if (controller.signal.aborted) return;
      try {
        const part = parseLesson(text, req);
        if (req.course && part.steps.length < 2) {
          report("Only one step arrived for this chapter. Retry for both steps or keep this one.", part, req);
        } else accept(part, req);
      }
      catch { report("Codex returned an incomplete drawing. Try again or simplify the question."); }
    } catch (e) {
      if (controller.signal.aborted) return;
      if (!main && streamed) {
        const recovered = finishedSteps(streamed, req);
        report(recovered ? "Codex stopped early. Open the finished steps or try again for a full lesson."
          : "Codex stopped before finishing a step. Try a narrower question.", recovered, req);
        return;
      }
      report(e instanceof Error && e.message || "The CLI changed before sending. Check it and try again.");
    } finally {
      submission.current = undefined;
      if (!controller.signal.aborted) setSending(false);
    }
  }
  const pick = React.useCallback((next: Point) => {
    player.pause();
    show(undefined); report("");
    const same = point && ("node" in next ? "node" in point && point.node === next.node : "link" in point && point.link === next.link);
    select(same ? undefined : next);
  }, [point, player.pause]);
  const blocked = !!pending || sending || editing;
  const parent = lessons.find(l => l.id === lesson?.parent?.id);
  const drawing = step?.draft ?? step;
  const picked = point && drawing && ("node" in point
    ? drawing.nodes.find(n => n[0] === point.node)?.slice(1, 3).map((v, i) => i ? frame?.values.get(point.node) ?? v : v).join(" · ")
    : drawing.edges[point.link]?.map((v, k) => k === 2 ? v : drawing.nodes.find(n => n[0] === v)?.[1]).join(" → "));
  const returns = lessons.filter(entry => lesson && entry.parent?.id === lesson.id && entry.parent.index === index);

  const playbackLabel = player.playing ? "Pause" : !player.finished ? player.offset ? "Resume" : "Play"
    : !lastLine ? "Next →" : lesson && index + 1 < lesson.steps.length ? "Next step →" : "Replay line";
  return <div ref={panel} className="learn" data-wide={wide} data-playing={player.playing} data-started={player.playing || player.sentence > 0 || player.offset > 0}
    onKeyDown={e => { if (e.key === "Escape") { player.pause(); expand(false); } }}>
    <header className="learn-bar">
      <strong>Learn</strong>
      <select aria-label="Lesson library" disabled={blocked} value={lesson?.id ?? ""} onChange={e => jump(e.target.value || undefined)}>
        <option value="">Library · {lessons.length}</option>
        {lessons.map(item => <option key={item.id} value={item.id}>{item.parent ? "↳ " : ""}{item.title}</option>)}
      </select>
      <button className="secondary" disabled={blocked} onClick={() => jump()}>+ New</button>
      <button className="secondary" aria-label={wide ? "Dock Learn" : "Expand Learn"} title={wide ? "Dock Learn" : "Expand Learn"}
        onClick={() => expand(!wide)}>{wide ? "↙" : "⤢"}</button>
      <button className="secondary" aria-label="Close lesson panel" onClick={close}>×</button>
    </header>
    <div ref={content} className="learn-scroll" data-lesson={!!lesson && !editing}>
      {!canImport && !codex && <small role="status">Restart AW when it’s safe to interrupt tasks to enable manual reply detection.</small>}
      {library.error && <p role="alert">{library.error}</p>}
      {!library.ready ? <p>Opening notebook…</p> : <>
        {!lesson && !pending && <div className="learn-intro">
          <svg viewBox="0 0 152 78" aria-hidden="true">
            <path d="M46 42 Q72 11 102 42" fill="none" stroke="#b5d07e" strokeDasharray="4 4" strokeWidth="2"/>
            <path d="M72 8l4-7 4 7 7 3-7 3-4 7-4-7-7-3Z" fill="#ffcf89"/>
            {[["#d7ff7a",14,17,-7],["#b5dbff",94,23,7]].map(([fill,x,y,r]) => <g key={x} transform={`translate(${x} ${y}) rotate(${r} 22 20)`}>
              <path d="M12 36v9h-4m23-9v9h4M4 22l-8-6m44 6 9-5" stroke={String(fill)} strokeWidth="4" strokeLinecap="round" fill="none"/>
              <rect width="44" height="38" rx="13" fill={String(fill)}/>
              <path d="M14 14v4m16-4v4m-12 4q4 5 8 0" stroke="#19271e" strokeWidth="3" strokeLinecap="round" fill="none"/>
            </g>)}
          </svg>
          <h2>What should we draw?</h2>
          <p>Start with the last conversation or ask about a concept. Pause on any step, change the drawing or ask why.</p>
        </div>}
        {lesson && step && <>
          <div className="learn-presentation">
            {parent && <button className="secondary learn-return" disabled={blocked} onClick={() => {
              const ref = lesson.parent!;
              const line = splitNarration(parent.steps[ref.index]!.say)[ref.sentence ?? 0] || "";
              jump(parent.id, ref.index);
              setFull(!!ref.full);
              player.rewind(ref.sentence, ref.offset, (ref.offset ?? 0) >= line.length);
            }}>‹ Resume · {parent.title} · {lesson.parent!.index + 1}</button>}
            {lesson.parent && <p className="learn-context">{lesson.parent.question}</p>}
            <div className="learn-progress">
              {lesson.steps.map((s, i) => <button key={i} disabled={blocked} aria-label={"Step " + (i + 1)} title={s.title}
                aria-current={index === i ? "step" : undefined} data-done={i < index} onClick={() => jump(lesson.id, i)}/>)}
            </div>
            <h2 className="learn-step-label"><small>{index + 1} / {lesson.steps.length}</small>{step.title}</h2>
            {editing ? <Editor step={step} finish={changed => { if (changed) update(changed); edit(false); }}/> : <>
              <Whiteboard lesson={lesson} lessons={lessons} reached={library.reached} index={index}
                caption={player.parts[player.sentence]?.slice(0, player.offset) || step.title}
                frame={frame} point={point} select={pick} blocked={blocked} pause={player.pause}
                save={paper => { show(undefined); update({ ...step, paper }); }}
                open={(id, i) => { jump(id, i); setFull(true); }}/>
              <div className="learn-bar learn-controls">
                <button className="secondary" aria-label="Previous step" disabled={!index || blocked} onClick={() => jump(lesson.id,index - 1)}>‹</button>
                <button className="learn-play" disabled={blocked} onClick={() => {
                  if (player.playing) player.pause();
                  else { show(undefined); select(undefined); player.start(); }
                }}>{playbackLabel}</button>
                <button className="secondary" aria-label="Next step" disabled={index + 1 === lesson.steps.length || blocked} onClick={() => { jump(lesson.id,index + 1); player.start(true); }}>›</button>
                <button className="secondary" aria-label="Replay from start" disabled={blocked} onClick={() => { jump(lesson.id, 0); player.start(true); }}>↺</button>
                <button className="secondary" title="Continue automatically between lines" aria-pressed={player.continuous} onClick={() => player.setContinuous(!player.continuous)}>Auto</button>
                <button className="secondary" title="Read aloud with a local device voice" aria-pressed={player.voice} onClick={player.toggleVoice}>Voice</button>
                <select aria-label="Playback speed" value={player.rate} onChange={e => player.setRate(Number(e.target.value))}>
                  {[.5,.75,.85,.9,1,1.25,1.5,2].map(r => <option key={r} value={r}>{r}×</option>)}
                </select>
              </div>
              {player.voice && player.voices.length > 0 && <label className="learn-speaker">Local voice
                <select value={player.voices.some(v => v.voiceURI === player.preferred) ? player.preferred : ""}
                  onChange={e => player.chooseVoice(e.target.value)}>
                  <option value="">Auto · {player.voices[0]!.name}</option>
                  {player.voices.map(v => <option key={v.voiceURI} value={v.voiceURI}>{v.name} · {v.lang}</option>)}
                </select>
              </label>}
              {player.warning && <small role="status">{player.warning}</small>}
            </>}
          </div>
          {!editing && <>
            {course && chapters && <div className="learn-chapter">
              <div><small>{depths[course.depth].label} · Chapter {chapter} / {chapters.length}</small>
                <strong>{chapters[chapter - 1]}</strong></div>
              {upcoming && !blocked && <button className="secondary" type="button" title={savedNext === undefined ? "Generate · " + upcoming : upcoming}
                onClick={nextChapter}>{unavailable && savedNext === undefined ? "Preview next chapter" : "Next chapter →"}</button>}
            </div>}
            <Narration key={lesson.id} lesson={lesson} index={index} player={player} disabled={blocked} full={full} setFull={setFull}/>
            {step.draft && <small>Your drawing · Original narration</small>}
            {step.source && <small>Source · {step.source}</small>}
            {step.question && (full || !frame) && <Quiz key={lesson.id + index} step={step} pause={player.pause}/>}
            {step.takeaway && !frame && <small className="learn-takeaway">✦ {step.takeaway}</small>}
            {!blocked && <>
              <div className="learn-bar">
                <button className="secondary" onClick={() => { reset(); edit(true); }}>Edit drawing</button>
                {step.draft && <>
                  <button className="secondary" onClick={() => { reset(); update({ ...step, draft: undefined }); }}>Restore original</button>
                  <button onClick={() => unavailable ? show(build(true)) : submit(build(true))}>Check drawing</button>
                </>}
              </div>
              {picked && <div className="learn-bar">
                <button className="secondary learn-return" onClick={() => { select(undefined); show(undefined); }}>× {picked}</button>
                {!topic && <button onClick={() => unavailable ? show(build()) : submit(build())}>Explain this</button>}
              </div>}
            </>}
          </>}
        </>}
        {pending ? <LessonWait taskId={taskId} token={token} enabled={canImport} request={pending} finish={accept}/> : sending ? <div className="learn-wait" role="status">
          <strong>Preparing the drawing…</strong>
          {codex && <small>Using the current conversation. Your main input stays untouched.</small>}
          <button className="secondary" onClick={() => { submission.current?.abort(); setSending(false); }}>Cancel</button>
        </div> : !editing && <>
          <form onSubmit={e => { e.preventDefault(); submit(preview ?? build()); }} className="learn-ask">
            <div className="learn-depth" role="group" aria-label={lesson ? "Follow-up depth" : "Lesson depth"}>
              <small>{lesson ? "Follow-up depth" : "Depth"}</small>
              {(Object.keys(depths) as Depth[]).map(key => <button type="button" className="secondary" key={key}
                aria-pressed={key === depth} onClick={() => { library.setDepth(key); show(undefined); report(""); }}>
                {depths[key].label}
              </button>)}
            </div>
            {!lesson && <small>{depths[depth].hint} {depth !== "quick" && "Generate one chapter at a time."}</small>}
            <textarea rows={2} maxLength={3000} aria-label={lesson ? "Follow-up question" : "Lesson topic"}
              placeholder={lesson ? "Ask about this step or select a character or arrow…" : "Leave blank to explain our last discussion…"}
              value={topic} onFocus={player.pause} onChange={e => { player.pause(); setTopic(e.target.value); report(""); show(undefined); }}/>
            <div className="learn-bar">
              {selection && <button type="button" className="secondary" onClick={() => { player.pause(); setTopic(selection.slice(0,3000)); report(""); show(undefined); }}>Use selection</button>}
              <button type="button" className="secondary" onClick={() => { player.pause(); show(preview ? undefined : build()); }}>{preview ? "Hide" : "Preview"}</button>
              {codex && <button disabled={!!unavailable} type="submit">{preview?.extend ? "Generate chapter" : lesson ? "Ask session" : "Teach me"}</button>}
            </div>
            {error && <small role="alert">{error}</small>}
            {partial && <button type="button" className="secondary" onClick={() => accept(partial, recovery)}>
              Open {partial.steps.length} finished {partial.steps.length === 1 ? "step" : "steps"}
            </button>}
            {preview && <>
              <textarea aria-label="Learn request" value={preview.prompt} rows={6} readOnly onFocus={e => e.currentTarget.select()}/>
              {sendToMain && <button type="button" onClick={() => submit(preview, true)}>Send to main CLI</button>}
              <button type="button" className="secondary" onClick={() => { report(""); library.request(preview); show(undefined); }}>I sent it manually</button>
            </>}
            <small>{unavailable || "Uses this Codex conversation without adding a turn. Lessons stay in this browser."}</small>
          </form>
          {!lesson && <button className="secondary learn-example" onClick={() => accept(example())}>Try offline · KV Cache →</button>}
          {step && lesson && <>
            {returns.map(child => <button className="secondary learn-return" key={child.id} onClick={() => jump(child.id)}>↳ {child.parent?.question}</button>)}
            <details key={lesson.id + ":" + index}>
              <summary>Notes &amp; lesson options</summary>
              <textarea aria-label="Step notes" placeholder="Your notes…" rows={3} maxLength={2000} defaultValue={step.note}
                onFocus={player.pause} onBlur={e => { if (e.target.value !== (step.note ?? "")) update({ ...step, note: e.target.value }); }}/>
              <div className="learn-bar">
                <button className="secondary" title="Includes this lesson, your drawings and notes" onClick={async () => {
                  player.pause();
                  try { (await import("./export")).downloadLesson(lesson); } catch { report("Could not export this lesson."); }
                }}>Export HTML</button>
                <button className="danger" onClick={() => {
                  player.pause();
                  if (!confirm) return askDelete(true);
                  reset(); setTopic(""); library.remove(lesson.id);
                }}>{confirm ? "Confirm delete" : "Delete lesson"}</button>
                {confirm && <button className="secondary" onClick={() => askDelete(false)}>Cancel</button>}
              </div>
            </details>
          </>}
        </>}
      </>}
    </div>
  </div>;
}
