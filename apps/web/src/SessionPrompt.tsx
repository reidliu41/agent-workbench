import { PROMPT_CONTENT_LIMIT, pinnedFirst, type SavedPrompt } from "@agent-workbench/protocol";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ChoiceSelect } from "./ChoiceSelect";
import type { Api } from "./pulls/api";

export function SessionPrompt({
  api,
  prefix,
  disabled,
  onChange,
}: {
  api: Api;
  prefix?: string;
  disabled?: boolean;
  onChange: (content: string | undefined) => void;
}) {
  // PR creation already starts with a prompt picker. Ordinary sessions fetch
  // the library only when the user opens the list.
  const [requested, setRequested] = useState(!!prefix);
  const [prompts, setPrompts] = useState<SavedPrompt[]>([]);
  const [selected, setSelected] = useState("");
  const [draft, setDraft] = useState("");
  const editor = useRef<HTMLTextAreaElement>(null);
  const [error, setError] = useState("");
  useLayoutEffect(() => {
    if (!selected) return;
    const field = editor.current;
    if (!field) return;
    field.focus({ preventScroll: true });
    field.setSelectionRange(field.value.length, field.value.length);
    field.scrollTop = field.scrollHeight;
  }, [selected]);

  useEffect(() => {
    if (!requested) return;
    const controller = new AbortController();
    setError("");
    api<SavedPrompt[]>("/api/prompts", { signal: controller.signal })
      .then((rows) => {
        if (!controller.signal.aborted) setPrompts(pinnedFirst(rows));
      })
      .catch((e) => {
        if (controller.signal.aborted) return;
        setError(e instanceof Error ? e.message : String(e));
        setRequested(false);
      });
    return () => controller.abort();
  }, [api, requested]);

  const choices = useMemo(
    () => [
      { id: "", name: prefix ? "No prompt · Link only" : "No prompt" },
      { id: "custom", name: "Write a prompt…" },
      ...prompts.map((p) => ({ id: p.id, name: p.title })),
    ],
    [prompts, prefix],
  );
  const picker = (
    <ChoiceSelect
      label="Prompt"
      value={selected}
      choices={choices}
      disabled={disabled}
      className={prefix ? undefined : "secondary new-session-toggle new-session-prompt"}
      onOpen={() => setRequested(true)}
      onChange={(id) => {
        const content = id
          ? (prefix ?? "") + (prompts.find((p) => p.id === id)?.content ?? "")
          : undefined;
        setSelected(id);
        // Leave an empty line for additions without changing an untouched send.
        setDraft(content && !content.endsWith("\n") ? `${content}\n` : (content ?? ""));
        onChange(content);
      }}
    >
      {!prefix && "Prompt"}
    </ChoiceSelect>
  );

  return (
    <>
      {prefix && <small>Prompt</small>}
      {picker}
      {selected && (
        <>
          <textarea
            ref={editor}
            aria-label={prefix ? "PR prompt" : "Session prompt"}
            rows={prefix ? 6 : 3}
            disabled={disabled}
            placeholder="Write a prompt…"
            maxLength={prefix ? undefined : PROMPT_CONTENT_LIMIT}
            value={draft}
            onChange={(e) => {
              setDraft(e.target.value);
              onChange(e.target.value);
            }}
          />
          <small>
            Sent once to the new agent after you confirm creation. Your template stays unchanged.
          </small>
        </>
      )}
      {error && <p role="alert">{error}</p>}
    </>
  );
}
