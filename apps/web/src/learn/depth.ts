import type { Lesson } from "./lesson";

export const depths = {
  quick: { label: "Quick", chapters: ["Overview"], hint: "One short overview with a concrete example." },
  guided: { label: "Guided", chapters: ["Foundations", "Worked example"], hint: "Two chapters on the main idea and a worked example." },
  deep: { label: "Deep dive", chapters: ["Foundations", "Mechanism", "Worked example", "Limits & practice"],
    hint: "Four chapters on the foundations, inner workings, worked example and limits." }
};
export type Depth = keyof typeof depths;
export interface Course {
  depth: Depth;
  topic: string;
  starts: number[];
}

const goals: Record<string, string> = {
  Foundations: "Begin with a concrete failure or wasted work before this idea existed. Explain the underlying mechanism with a small input. Define each unfamiliar term. Show exactly what changes and what still needs to happen. Distinguish the core concept from a related optimization.",
  Mechanism: "Open the black box. Trace the actual internal operations and intermediate states in order. Define each symbol or data structure. Explain why each transition is valid, what is reused and what must be recomputed. Show a small calculation or trace.",
  "Worked example": "Work a complete nontrivial example with concrete inputs. Show intermediate results and how to derive the final result, then change one input, predict the outcome and recompute it. Explain the difference.",
  "Limits & practice": "Demonstrate a failure case or counterexample. Show precisely which assumption breaks. Explain a tradeoff, a common misconception and a way to check the conclusion. End with a new problem that tests transfer."
};

export function guidance(depth: Depth, followup: boolean, chapter: number): string {
  if (followup) return depth === "deep"
    ? "Answer in one step. Trace the selected point in depth. Explain the cause, work through an input and its intermediate states, then show what would change under a different assumption. Aim for 6–8 spoken sentences."
    : depth === "guided" ? "Answer in one step with a worked example and its reasoning in 4–5 sentences." :
      "Answer in one step in 2–3 short sentences.";
  if (depth === "quick") return "Write exactly 3 short steps. Cover the idea, the mechanism and one tradeoff in 2–3 sentences per step. Carry one example forward. End with a prediction question.";
  const chapters = depths[depth].chapters;
  const goal = chapters[chapter]!;
  return [
    "Write only chapter " + (chapter + 1) + " of " + chapters.length + " (" + goal + "). Plan: " + chapters.join(" → ") + ".",
    "Write exactly two illustrated steps. " + goals[goal],
    depth === "deep" ? "Teach a curious beginner in depth. Aim for 5–7 substantive sentences per step (about 120–170 Chinese characters or 65–90 words)."
      : "Guide a beginner with 3–4 connected sentences per step.",
    "Explain each cause and effect. A metaphor alone is insufficient. Connect each analogy to the real operation. State assumptions explicitly. Do not invent implementation details or sources.",
    chapter ? "Continue the same example using previousSteps. Add new information and avoid repeating the introduction." : "Start answering the actual question immediately, even in chapter one.",
    chapter === chapters.length - 1 ? "Include a prediction question and explain the correct answer in the last step." : "Save the quiz for the last chapter."
  ].join(" ");
}

// Include a bounded recap because isolated CLI answers never enter the main thread.
export function recap(lesson: Lesson) {
  return {
    title: lesson.title,
    previousSteps: lesson.steps.slice(-8).map((s,i,steps) => ({
      title: s.title, takeaway: s.takeaway,
      say: i === steps.length - 1 ? s.say.slice(-900) : s.say.slice(0,240)
    }))
  };
}

export function appendChapter(lesson: Lesson, part: Lesson): Lesson {
  const course = lesson.course;
  if (!course || course.starts.length >= depths[course.depth].chapters.length ||
    part.course?.starts.at(-1) !== lesson.steps.length ||
    part.course.starts.length !== course.starts.length + 1 || part.course.depth !== course.depth) {
    throw new Error("This chapter no longer matches the lesson.");
  }
  return { ...lesson, steps: [...lesson.steps, ...part.steps], course: part.course };
}
