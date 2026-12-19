import React from "react";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { PaperScene } from "./PaperScene";
import { layout, width } from "./paper";
import paperStyles from "./whiteboard.css?inline";
import type { Lesson } from "./lesson";
import styles from "./learn.css?inline";

// Serialize only React-created slides (including the learner's edits and
// notes). Never copy terminal HTML, credentials or session metadata.
export function downloadLesson(lesson: Lesson) {
  const map = layout([lesson], lesson, { [lesson.id]:lesson.steps.length-1 });
  const slides = document.createElement("main");
  const root = createRoot(slides);
  flushSync(() => root.render(<>
    <h1>{lesson.title}</h1>
    {lesson.steps.map((step, i) => <article key={i} hidden={i !== 0}>
      <h2><small>{i + 1} / {lesson.steps.length}</small>{step.title}</h2>
      <div className="learn-board paper-viewport" style={{aspectRatio:width + "/" + map.scenes[i]!.height}}>
        <PaperScene scene={{ ...map.scenes[i]!, previous:undefined, x:0 }} current paper={step.paper} interactive/>
      </div>
      <p className="learn-narration">{step.say}</p>
      {step.source && <small>{step.source}</small>}
      {step.question && <details className="learn-quiz"><summary>{step.question}</summary>{step.answer}</details>}
      {step.note && <blockquote>{step.note}</blockquote>}
    </article>)}
  </>));
  const html = `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none';style-src 'unsafe-inline';script-src 'unsafe-inline';base-uri 'none';form-action 'none'">
<title>AW Learn</title><style>
*{box-sizing:border-box}body{--aw-accent:#d7ff7a;--aw-text:#f4f2e9;--aw-secondary:#c7d4ce;--aw-muted:#acbeb3;--aw-divider:#45564e;background:#11191a;color:var(--aw-text);font:16px system-ui;margin:24px auto;max-width:660px;padding:0 15px}
button{background:#d7ff7a;border:0;border-radius:8px;cursor:pointer;font:inherit}article>*{margin-block:16px!important}nav{text-align:center}
${styles}${paperStyles}
.learn{container-type:normal}.learn-board.paper-viewport{height:auto;touch-action:auto;cursor:auto}
.paper-scene{transform-origin:0 0}.paper-object[aria-pressed=true]{outline:2px dashed #3765b7}
</style><div class="learn">${slides.innerHTML}<nav><button id="prev">‹ Previous</button> <button id="next">Next ›</button></nav></div>
<script>
const pages=document.querySelectorAll('article'),prev=document.getElementById('prev'),next=document.getElementById('next')
let position=0
function fit(){const scene=pages[position].querySelector('.paper-scene');scene.style.transform='scale('+scene.parentElement.clientWidth/scene.offsetWidth+')'}
window.addEventListener('resize',fit)
function go(i){position=i;pages.forEach((p,k)=>p.hidden=k!==i);prev.disabled=!i;next.disabled=i===pages.length-1;fit()}
prev.onclick=()=>go(position-1)
next.onclick=()=>go(position+1)
document.querySelectorAll('.learn-board button').forEach(b=>b.onclick=()=>b.setAttribute('aria-pressed',String(b.getAttribute('aria-pressed')!=='true')))
go(0)
</script>`;
  root.unmount();
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([html], { type: "text/html;charset=utf-8" }));
  a.download = "AW-Learn.html";
  a.click();
  window.setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}
