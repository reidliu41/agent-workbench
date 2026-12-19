import type { Step } from "./lesson";

export type Frame = { nodes: string[]; edges: number[]; focus: string; link?: number; values: Map<string, string> };

// The model supplies text anchors, not seconds. Pause, seek and speed
// changes therefore share exactly the same sequence of drawing events.
export function storyboard(step: Step, parts: string[]) {
  const { nodes, edges } = step.draft ?? step;
  const compact = (text: string) => text.replace(/\s/g, "").toLowerCase();
  const script = compact(parts.join(""));
  const events: { at: number; key: string; link?: number; value?: string }[] = [];
  for (const [phrase, key, value] of step.draft ? [] : step.updates ?? []) {
    const at = script.indexOf(compact(phrase));
    if (at >= 0) events.push({ at, key, value });
  }
  for (const [phrase, from, to] of step.draft ? [] : step.cues ?? []) {
    const at = script.indexOf(compact(phrase));
    if (at === -1) continue;
    const link = to ? edges.findIndex(([a, b]) => a === from && b === to) : undefined;
    events.push({ at, key: to ?? from, link });
  }
  // Saved lessons and edited drawings may predate cues. Match the actual
  // labels first, then space out any unnamed objects within the narration.
  nodes.forEach(([key, name], i) => {
    if (events.some(event => event.key === key || event.link !== undefined && edges[event.link]?.[0] === key)) return;
    const at = script.indexOf(compact(name));
    events.push({ at: at >= 0 ? at : Math.floor(i * script.length / nodes.length), key });
  });
  edges.forEach(([, key, action], link) => {
    if (!action || events.some(event => event.link === link)) return;
    const at = script.indexOf(compact(action));
    if (at >= 0) events.push({ at, key, link });
  });
  events.sort((a, b) => a.at - b.at);
  const visible = new Set<string>(), drawn = new Set<number>();
  const values = new Map<string, string>();
  // Until a changing counter is mentioned, use its initial value.
  for (const [phrase, key, value] of step.draft ? [] : step.updates ?? []) {
    if (!values.has(key) && step.updates!.some(u => u[1] === key && u[0] !== phrase)) values.set(key, value);
  }
  const frames = events.map(({ at, key, link, value }) => {
    if (value !== undefined) values.set(key, value);
    visible.add(key);
    if (link !== undefined) {
      visible.add(edges[link]![0]);
      drawn.add(link);
    }
    edges.forEach(([from, to], i) => {
      if (visible.has(from) && visible.has(to) && !events.some(event => event.link === i)) drawn.add(i);
    });
    return { at, nodes: [...visible], edges: [...drawn], focus: key, link, values: new Map(values) };
  });
  let start = 0;
  const starts = parts.map(part => {
    const at = start;
    start += compact(part).length;
    return at;
  });
  return (sentence: number, offset: number): Frame | undefined => {
    const pos = starts[sentence]! + compact(parts[sentence]?.slice(0, offset) ?? "").length;
    if (pos >= script.length) return;
    let i = 0;
    while (i + 1 < frames.length && frames[i + 1]!.at < pos) i++;
    return frames[i];
  };
}
