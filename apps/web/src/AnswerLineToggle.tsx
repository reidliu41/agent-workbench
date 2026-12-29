import type { Task } from "@agent-workbench/protocol";
import type { Terminal } from "@xterm/xterm";
import type React from "react";
import { useEffect, useRef, useState } from "react";
import { useSessionWorking } from "./SessionActivity";

const setting = "agent-workbench.answer-line-numbers";
const changes = new EventTarget();
interface Props {
  task: Task;
  terminal: React.RefObject<Terminal | undefined>;
  token: string;
  visible: boolean;
}

function AnswerLines({
  task,
  terminal,
  token,
  report,
}: Props & { report: (text: string) => void }) {
  const working = useSessionWorking({
    backendId: task.backendId,
    id: task.agentSessionId ?? task.id,
    taskId: task.id,
  });
  const refresh = useRef<(() => void) | undefined>(undefined);
  useEffect(() => {
    let closed = false;
    let detach: (() => void) | undefined;
    void import("./terminalLineNumbers")
      .then(({ attachLineNumbers }) => {
        if (closed || !terminal.current) return;
        const lines = attachLineNumbers(terminal.current, task.id, token, report);
        refresh.current = lines.refresh;
        detach = lines.dispose;
      })
      .catch(() => {
        if (!closed) report("Could not load line numbers.");
      });
    return () => {
      closed = true;
      refresh.current = undefined;
      detach?.();
    };
  }, [task.id, terminal, token, report]);
  // Use the existing activity feed. No polling or key interception.
  useEffect(() => {
    if (!working) refresh.current?.();
  }, [working]);
  return null;
}

export function AnswerLineToggle(props: Props) {
  const [enabled, setEnabled] = useState(() => {
    try {
      return localStorage.getItem(setting) === "true";
    } catch {
      return false;
    }
  });
  const [notice, setNotice] = useState("");
  useEffect(() => {
    const sync = (event: Event) => setEnabled((event as CustomEvent<boolean>).detail);
    const fromTab = (event: StorageEvent) => {
      if (event.key === setting || event.key === null) setEnabled(event.newValue === "true");
    };
    changes.addEventListener("toggle", sync);
    window.addEventListener("storage", fromTab);
    return () => {
      changes.removeEventListener("toggle", sync);
      window.removeEventListener("storage", fromTab);
    };
  }, []);
  return (
    <>
      <button
        className="terminal-question-toggle answer-line-toggle"
        type="button"
        aria-label="Answer line numbers"
        aria-pressed={enabled}
        title={
          enabled
            ? `Hide answer line numbers${notice ? ` · ${notice}` : ""}`
            : "Show answer line numbers"
        }
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => {
          changes.dispatchEvent(new CustomEvent("toggle", { detail: !enabled }));
          try {
            localStorage.setItem(setting, String(!enabled));
          } catch {
            /* Open panes still work. */
          }
        }}
      >
        <svg
          aria-hidden="true"
          viewBox="0 0 18 18"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.6"
          strokeLinecap="round"
        >
          <path d="M7 3 5 15m8-12-2 12M3.5 7h12m-13 4h12" />
        </svg>
      </button>
      {enabled && props.visible && <AnswerLines {...props} report={setNotice} />}
    </>
  );
}
