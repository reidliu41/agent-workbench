import type { Task } from "@agent-workbench/protocol";
import { Camera } from "lucide-react";
import React, { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

const CapturePanel = React.lazy(() => import("./CapturePanel"));

export function CaptureButton({
  task,
  token,
  version,
  insert,
}: {
  task: Task;
  token: string;
  version: number;
  insert: (value: string) => void;
}): React.JSX.Element {
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLElement>(null);
  const [open, setOpen] = useState(false);
  const [seen, setSeen] = useState(version);
  const [style, setStyle] = useState<React.CSSProperties>({});

  useEffect(() => {
    if (open) setSeen(version);
  }, [open, version]);

  useEffect(() => {
    if (!open) return;
    const place = () => {
      const bounds = trigger.current?.getBoundingClientRect();
      if (!bounds) return;
      const top = Math.max(12, Math.min(bounds.bottom + 8, window.innerHeight - 320));
      setStyle({
        top,
        left: Math.max(12, Math.min(bounds.right - 500, window.innerWidth - 512)),
        maxHeight: `calc(100dvh - ${top + 12}px)`,
      });
    };
    const outside = (event: PointerEvent) => {
      if (
        !panel.current?.contains(event.target as Node) &&
        !trigger.current?.contains(event.target as Node)
      )
        setOpen(false);
    };
    const handleEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !document.querySelector("dialog[open]")) {
        event.preventDefault();
        setOpen(false);
        trigger.current?.focus();
      }
    };
    place();
    window.addEventListener("resize", place);
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", handleEscape, true);
    return () => {
      window.removeEventListener("resize", place);
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("keydown", handleEscape, true);
    };
  }, [open]);

  return (
    <>
      <ButtonContent
        expanded={open}
        onClick={() => setOpen((value) => !value)}
        pending={Math.max(0, version - seen)}
        trigger={trigger}
      />
      {open
        ? createPortal(
            <section
              aria-label="Session captures"
              className="capture-popover"
              ref={panel}
              style={style}
            >
              <React.Suspense fallback={<p className="p-3 text-sm">Loading captures…</p>}>
                <CapturePanel
                  close={() => setOpen(false)}
                  insert={(value) => {
                    insert(value);
                    setOpen(false);
                  }}
                  task={task}
                  token={token}
                  version={version}
                />
              </React.Suspense>
            </section>,
            document.body,
          )
        : null}
    </>
  );
}

function ButtonContent({
  expanded,
  onClick,
  pending,
  trigger,
}: {
  expanded: boolean;
  onClick: () => void;
  pending: number;
  trigger: React.RefObject<HTMLButtonElement | null>;
}): React.JSX.Element {
  return (
    <button
      aria-expanded={expanded}
      aria-label="Capture"
      className="secondary compact-button capture-trigger"
      onClick={onClick}
      ref={trigger}
      type="button"
    >
      <Camera aria-hidden="true" size={15} />
      Capture
      {pending > 0 ? <span className="capture-badge">{pending}</span> : null}
    </button>
  );
}
