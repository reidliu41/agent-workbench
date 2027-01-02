import React, { useEffect, useMemo, useRef, useState } from "react";
import { pinnedFirst, type SavedPrompt } from "@agent-workbench/protocol";
import { ChoiceSelect } from "../ChoiceSelect";
import type { Api } from "../pulls/api";

const storageKey = "agent-workbench.review-prompt";

function remembered() {
  try {
    return localStorage.getItem(storageKey) || "";
  } catch {
    return "";
  }
}

// Each open PR keeps its own temporary instructions. Only the template ID
// is shared with future panels. Never persist the template text or additions.
export function useReviewPrompt(api: Api, enabled: boolean) {
  const [id, setId] = useState(() => (enabled ? remembered() : ""));
  const [requested, request] = useState(!!id);
  const [rows, setRows] = useState<SavedPrompt[]>();
  const [failed, setFailed] = useState(false);
  const [attempt, retry] = useState(0);
  const [preview, showPreview] = useState(false);
  const extra = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    if (!enabled || !requested) return;
    let controller: AbortController;
    function load() {
      controller?.abort();
      controller = new AbortController();
      const { signal } = controller;
      setFailed(false);
      setRows(undefined);
      api<SavedPrompt[]>("/api/prompts", { signal })
        .then((items) => {
          if (!signal.aborted) setRows(pinnedFirst(items));
        })
        .catch(() => {
          if (!signal.aborted) setFailed(true);
        });
    }
    load();
    window.addEventListener("aw-prompts-changed", load);
    return () => {
      controller.abort();
      window.removeEventListener("aw-prompts-changed", load);
    };
  }, [api, enabled, requested, attempt]);

  const selected = rows?.find((p) => p.id === id);
  const choices = useMemo(
    () => [{ id: "", name: "Default · English" }, ...(rows ?? []).map((p) => ({ id: p.id, name: p.title }))],
    [rows]
  );
  const blocked = !!id && !selected;
  const unavailable = failed || (blocked && !!rows);
  function choose(next: string) {
    setId(next);
    showPreview(false);
    try {
      if (next) localStorage.setItem(storageKey, next);
      else localStorage.removeItem(storageKey);
    } catch {
      /* The choice still applies while the panel is open. */
    }
  }
  return {
    blocked,
    read: () => ({ template: selected?.content ?? "", extra: extra.current?.value.trim() ?? "" }),
    controls: (disabled: boolean, hidden: boolean) => (
      <div className="rv-prompt" hidden={hidden}>
        <div className="rv-row">
          <strong>Prompt</strong>
          <ChoiceSelect
            label="Review prompt"
            value={blocked ? (unavailable ? "Unavailable" : "Loading…") : id}
            choices={choices}
            onOpen={() => request(true)}
            onChange={choose}
            disabled={disabled}
          />
          {selected && (
            <button className="secondary" type="button" aria-expanded={preview} onClick={() => showPreview(!preview)}>
              {preview ? "Hide" : "Preview"}
            </button>
          )}
        </div>
        {preview && selected && <pre>{selected.content}</pre>}
        {unavailable && (
          <small role="alert">
            {failed ? "Could not load prompts." : "Saved prompt removed. Choose another prompt or Default."}
            {failed && (
              <button className="secondary" onClick={() => retry((n) => n + 1)}>
                Retry
              </button>
            )}
          </small>
        )}
        {rows?.length === 0 && !id && <small>Save a template in Prompts to reuse it here.</small>}
        <textarea
          ref={extra}
          aria-label="Additional instructions"
          rows={1}
          disabled={disabled}
          placeholder="Additional instructions (optional)"
        />
      </div>
    ),
  };
}
