import React from "react";
import { ViewMenu } from "./ViewMenu";

const views = [
  ["Learn", "Learn", "M12 6Q7 3 2 5v14q5-2 10 1 5-3 10-1V5Q17 3 12 6v14"],
  ["Notes", "Notes", "M6 3h13a1 1 0 0 1 1 1v16a1 1 0 0 1-1 1H6zM3.5 7H8m-4.5 5H8m-4.5 5H8m3-9h5m-5 4h5m-5 4h3"],
  ["Docs", "Docs", "M5 3h9l5 5v13H5zM14 3v6h5M8 12h8M8 16h6"],
] as const;
export type StudyView = typeof views[number][0];

export function StudyMenu({ active, select }: { active?: StudyView; select: (view: StudyView) => void }) {
  return <ViewMenu label="Study" groupLabel="Study tools" views={views} active={active} select={select} />;
}
