import { type PullRow, type PullTag, pullTagIcons } from "@agent-workbench/protocol";
import { useState } from "react";
import { type Api, messageOf, refOf } from "./api";
import { Dialog } from "./Dialogs";
import { FilterButton } from "./PullFilters";

type Icon = PullTag["icon"];
const marks: Record<Icon, [string, string]> = {
  check: ["#a9ed97", "M9 3H5a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-5M7 9l3 3 7-8"],
  book: ["#a5ceff", "M10 5Q7 2 2 4v12q5-2 8 1 3-3 8-1V4q-5-2-8 1v12"],
  eye: ["#c7b0ff", "M1.5 10q8.5-12 17 0-8.5 12-17 0ZM13 10a3 3 0 1 1-6 0 3 3 0 1 1 6 0Z"],
  bookmark: ["#ffcf82", "M4.5 17.5v-13q0-2 2-2h7q2 0 2 2v13L10 14ZM8 6h4"],
  flag: ["#ff9990", "M4 18V3c5-3 7 3 13 0l-2 4 2 4c-6 3-8-3-13 0"],
  bolt: ["#ddf97e", "M12 1.5 3 11h6l-1 7.5L17 9h-6Z"],
  clock: ["#ffbc90", "M11 2.5a7.5 7.5 0 1 1-7.5 4M10 6v4l3 2M5.5 4h.1"],
  target: [
    "#ffadbe",
    "M11 2.5a7.5 7.5 0 1 0 6.5 6.5M9 6.5A3.6 3.6 0 1 0 13.5 11M10 10l5-5m0 0V2m0 3h3",
  ],
  idea: [
    "#fee396",
    "M7.5 14c0-3-3-3-3-7a5.5 5.5 0 0 1 11 0c0 4-3 4-3 7ZM10 14v-4L8 8m2 2 2-2M8 17.5h4",
  ],
  message: ["#91dfc1", "M2.5 6q0-3 3-3h9q3 0 3 3v6q0 3-3 3H9l-5 3v-3q-1.5 0-1.5-3ZM6 8h8m-8 3h5"],
  bug: [
    "#ff968b",
    "M5.5 10a4.5 4.5 0 0 1 9 0v3a4.5 4.5 0 0 1-9 0ZM10 12v5M7 6 5 3m8 3 2-3M5 9 2 7m3 5H2m4 3-3 2M15 9l3-2m-3 5h3m-4 3 3 2",
  ],
  code: ["#99caff", "M6 5 1.5 10 6 15m8-10 4.5 5-4.5 5M12 3 8 17"],
  branch: [
    "#c3afff",
    "M5 6v8m0-2c0-4 10 1 10-6M7 4a2 2 0 1 1-4 0 2 2 0 1 1 4 0ZM7 16a2 2 0 1 1-4 0 2 2 0 1 1 4 0ZM17 4a2 2 0 1 1-4 0 2 2 0 1 1 4 0Z",
  ],
  flask: [
    "#83e1db",
    "M6.5 2.5h7M8 3v5l-5 8q-.6 1.5 1.3 1.5h11.4q1.9 0 1.3-1.5l-5-8V3M6 12q2-1 4 0t4 0",
  ],
  speed: ["#ffc483", "M3 15a8 8 0 1 1 14 0M5 10h.5M10 6v1m4.5.5-4.5 5M8 15h4"],
  layers: ["#a6d3ff", "M10 2 1.5 6.5 10 11l8.5-4.5ZM2 10l8 4 8-4M2 13.5l8 4 8-4"],
  shield: ["#a7e6ac", "M10 2Q6 4 3 4v5q0 6 7 9 7-3 7-9V4q-3 0-7-2ZM7 10l2 2 4-5"],
  rocket: [
    "#f6b1ff",
    "M5 11Q9 2 18 2q0 9-9 13ZM6 9l-4 .5 3-4 4-.5m2 9-.5 4 4-3 .5-4M5 15l-3 3M13 7h.2",
  ],
  heart: ["#ff9fb8", "M10 17C6 14 2 11 2 7a4.5 4.5 0 0 1 8-2.5A4.5 4.5 0 0 1 18 7c0 4-4 7-8 10Z"],
  tag: ["#b3e5c8", "M3 4.5A1.5 1.5 0 0 1 4.5 3H11l7 7-8 8-7-7ZM8 7a1 1 0 1 1-2 0 1 1 0 1 1 2 0"],
};

function TagIcon({ icon }: { icon?: Icon }) {
  const [color, path] = marks[icon ?? "tag"];
  return (
    <svg
      className="pr-tag-icon"
      viewBox="0 0 20 20"
      aria-hidden="true"
      style={{ color: icon && color }}
    >
      <path d={path} />
    </svg>
  );
}

export function TagButton({
  tags,
  item,
  open,
}: {
  tags: PullTag[];
  item?: PullRow;
  open: (anchor: DOMRect) => void;
}) {
  const name = item ? `Tags for #${item.number}` : "Filter by Own Tags";
  const first = tags[0];
  return (
    <FilterButton
      className={item ? "pr-tag-mark" : "secondary pr-tag-filter"}
      aria-haspopup="dialog"
      aria-label={name}
      aria-pressed={!!first}
      aria-description={first ? tags.map((t) => t.name).join(" · ") : undefined}
      hint={
        first
          ? tags.map((t) => (
              <span key={t.id}>
                <TagIcon icon={t.icon} />
                {t.name}
              </span>
            ))
          : item
            ? "Add a tag"
            : name
      }
      onClick={(e) => open(e.currentTarget.getBoundingClientRect())}
    >
      <TagIcon icon={first?.icon} />
      {!item && <span>{first?.name ?? "Own Tags"}</span>}
      {item && tags.length === 2 ? (
        <TagIcon icon={tags[1]?.icon} />
      ) : (
        tags.length > 1 && <b>+{tags.length - 1}</b>
      )}
      {!item && <span aria-hidden="true">▾</span>}
    </FilterButton>
  );
}

export type TagTarget = { anchor: DOMRect; item?: PullRow };
type Draft = Omit<PullTag, "id"> & { id?: number };

export function PullTags({
  api,
  target: { anchor, item },
  tags,
  selected,
  change,
  catalog,
  close,
}: {
  api: Api;
  target: TagTarget;
  tags: PullTag[];
  selected: number[];
  change: (ids: number[]) => void;
  catalog: (tags: PullTag[]) => void;
  close: () => void;
}) {
  const [draft, setDraft] = useState<Draft>();
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  function edit(next?: Draft) {
    setError("");
    setConfirming(false);
    setDraft(next);
  }
  async function run(fn: () => Promise<void>) {
    if (busy) return;
    setError("");
    setBusy(true);
    try {
      await fn();
    } catch (e) {
      setError(messageOf(e));
    } finally {
      setBusy(false);
    }
  }
  async function toggle(id: number) {
    const enabled = !selected.includes(id);
    if (!item) return change(enabled ? [...selected, id] : selected.filter((n) => n !== id));
    const ids = await api<number[]>("/api/pr/tag", {
      method: "PATCH",
      body: JSON.stringify({ ...refOf(item), id, enabled }),
    });
    change(ids);
  }
  async function save() {
    if (!draft) return;
    const result = await api<{ id: number; tags: PullTag[] }>("/api/pr/tags", {
      method: "PATCH",
      body: JSON.stringify(draft),
    });
    catalog(result.tags);
    edit();
    if (!draft.id && item) await toggle(result.id);
  }
  async function remove() {
    if (!draft?.id) return;
    catalog(await api<PullTag[]>(`/api/pr/tags/${draft.id}`, { method: "DELETE" }));
    edit();
  }
  const title = draft
    ? draft.id
      ? "Edit tag"
      : "New tag"
    : item
      ? `Own Tags · #${item.number}`
      : "Filter by Own Tags";
  return (
    <Dialog
      title={title}
      anchor={anchor}
      close={() => {
        if (!busy) close();
      }}
    >
      {draft ? (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (!confirming) void run(save);
          }}
        >
          <label>
            Tag name
            <input
              autoFocus
              required
              maxLength={40}
              disabled={busy || confirming}
              value={draft.name}
              placeholder="e.g. Follow up"
              onChange={(e) => setDraft({ ...draft, name: e.target.value })}
            />
          </label>
          <fieldset className="pr-tag-palette" aria-label="Tag icon">
            {pullTagIcons.map((icon) => (
              <button
                key={icon}
                type="button"
                className="secondary"
                aria-pressed={draft.icon === icon}
                aria-label={icon}
                disabled={busy || confirming}
                onClick={() => setDraft({ ...draft, icon })}
              >
                <TagIcon icon={icon} />
              </button>
            ))}
          </fieldset>
          {confirming ? (
            <>
              <p>
                Delete “{tags.find((t) => t.id === draft.id)?.name}” from every PR in every
                repository?
              </p>
              <footer>
                <button
                  type="button"
                  className="secondary"
                  disabled={busy}
                  onClick={() => setConfirming(false)}
                >
                  Keep
                </button>
                <button
                  type="button"
                  className="danger"
                  disabled={busy}
                  onClick={() => void run(remove)}
                >
                  Delete tag
                </button>
              </footer>
            </>
          ) : (
            <footer>
              {draft.id && (
                <button
                  type="button"
                  className="danger"
                  disabled={busy}
                  onClick={() => setConfirming(true)}
                >
                  Delete
                </button>
              )}
              <span className="pr-spacer" />
              <button type="button" className="secondary" disabled={busy} onClick={() => edit()}>
                Cancel
              </button>
              <button type="submit" disabled={busy || !draft.name.trim()}>
                {draft.id ? "Save" : item ? "Add to PR" : "Create"}
              </button>
            </footer>
          )}
        </form>
      ) : (
        <>
          {!item && <small>Match any selected tag in this repository.</small>}
          <div className="pr-tag-choices">
            {tags.map((t) => (
              <div key={t.id}>
                <button
                  type="button"
                  className="secondary"
                  aria-pressed={selected.includes(t.id)}
                  disabled={busy}
                  onClick={() => void run(() => toggle(t.id))}
                >
                  <TagIcon icon={t.icon} />
                  <span>{t.name}</span>
                  <span aria-hidden="true">{selected.includes(t.id) ? "✓" : ""}</span>
                </button>
                <button
                  type="button"
                  className="secondary"
                  aria-label={`Edit tag ${t.name}`}
                  disabled={busy}
                  onClick={() => edit(t)}
                >
                  <svg className="pr-tag-icon" viewBox="0 0 20 20" aria-hidden="true">
                    <path d="m4 12 10-10 4 4-10 10-5 1ZM12 4l4 4" />
                  </svg>
                </button>
              </div>
            ))}
            {!tags.length && <small>No tags yet.</small>}
          </div>
          <footer>
            <button
              type="button"
              className="secondary"
              disabled={busy}
              onClick={() => edit({ name: "", icon: "tag" })}
            >
              + New tag
            </button>
            <span className="pr-spacer" />
            {!item && !!selected.length && (
              <button type="button" className="secondary" onClick={() => change([])}>
                Clear
              </button>
            )}
            <button type="button" disabled={busy} onClick={close}>
              Done
            </button>
          </footer>
        </>
      )}
      {error && <p role="alert">{error}</p>}
    </Dialog>
  );
}
