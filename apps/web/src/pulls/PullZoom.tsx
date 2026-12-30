import type React from "react";
import { useLayoutEffect, useRef } from "react";
import { TerminalZoomControls, useTerminalZoom } from "../TerminalZoomControls";

// Keep open PR panes in sync without rerendering their lists, diffs or terminals.
const controls = new Set<React.Dispatch<React.SetStateAction<number>>>();

export function PullZoom() {
  const [zoom, setZoom] = useTerminalZoom("agent-workbench.pr-zoom", 100);
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    controls.add(setZoom);
    return () => {
      controls.delete(setZoom);
    };
  }, [setZoom]);
  useLayoutEffect(() => {
    const pane = ref.current?.closest<HTMLElement>(".pr-workspace, .pr-side");
    pane?.style.setProperty("--pr-scale", String(zoom / 100));
  }, [zoom]);
  return (
    <div className="pr-zoom" ref={ref}>
      <TerminalZoomControls
        target="PR"
        zoom={zoom}
        setZoom={(change) => {
          controls.forEach((set) => {
            set(change);
          });
        }}
      />
    </div>
  );
}
