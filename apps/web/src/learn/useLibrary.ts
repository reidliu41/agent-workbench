import { useEffect, useState } from "react";
import type { Depth } from "./depth";
import type { Lesson, Request } from "./lesson";

interface Room { depth?: Depth; active?: string; positions: Record<string, number>; reached?: Record<string, number>; pending?: Request }
const unavailable = "Browser storage unavailable. Changes will only last while Learn stays open.";

export function useLibrary(task: string) {
  const [db, setDb] = useState<IDBDatabase>();
  const [error, report] = useState("");
  const [ready, loaded] = useState(false);
  const [room, update] = useState<Room>({ positions: {} });
  const [lessons, setLessons] = useState<Lesson[]>([]);

  useEffect(() => {
    let closed = false, connection: IDBDatabase | undefined;
    const failed = () => { if (!closed) { report(unavailable); loaded(true); } };
    try {
      const opening = indexedDB.open("aw-learn-v1", 1);
      opening.onerror = failed;
      opening.onupgradeneeded = () => {
        opening.result.createObjectStore("lessons");
        opening.result.createObjectStore("rooms");
      };
      opening.onsuccess = () => {
        connection = opening.result;
        if (closed) return connection.close();
        const tx = connection.transaction(["rooms","lessons"]);
        const meta = tx.objectStore("rooms").get(task);
        const entries = tx.objectStore("lessons").getAll(IDBKeyRange.bound([task,""], [task,"\uffff"]));
        tx.onabort = failed;
        tx.oncomplete = () => {
          if (closed) return;
          setDb(connection);
          if (meta.result) update(meta.result);
          setLessons(entries.result);
          loaded(true);
        };
      };
    } catch { failed(); }
    return () => { closed = true; connection?.close(); };
  }, [task]);

  // Persist progress separately so a step change never rewrites the library.
  function save(next: Room, change?: Lesson | string) {
    update(next);
    if (change) setLessons(items => typeof change === "string" ? items.filter(l => l.id !== change) :
      [change, ...items.filter(l => l.id !== change.id)]);
    if (!db) return;
    try {
      const tx = db.transaction(change ? ["rooms","lessons"] : "rooms", "readwrite");
      tx.onabort = () => report(unavailable);
      tx.objectStore("rooms").put(next, task);
      if (typeof change === "string") tx.objectStore("lessons").delete([task, change]);
      else if (change) tx.objectStore("lessons").put(change, [task, change.id]);
    } catch { report(unavailable); }
  }
  const lesson = lessons.find(item => item.id === room.active);
  const index = lesson && room.positions[lesson.id] || 0;
  return { lessons, lesson, index, ready, error, pending: room.pending, reached: room.reached ?? room.positions,
    depth: room.depth ?? "deep", setDepth: (depth: Depth) => save({ ...room, depth }),
    request: (pending?: Request) => save({ ...room, pending }),
    open: (active?: string, step?: number) => {
      if (!active || step === undefined) return save({ ...room, active });
      const reached = room.reached ?? room.positions;
      save({ ...room, active, positions: { ...room.positions, [active]: step },
        reached: { ...reached, [active]: Math.max(step, reached[active] ?? 0) } });
    },
    store: (entry: Lesson, start?: number) => {
      const progress = start === undefined ? {} : {
        positions: { ...room.positions, [entry.id]: start },
        reached: { ...(room.reached ?? room.positions), [entry.id]: start }
      };
      save({ ...room, ...progress, active: entry.id, pending: undefined }, entry);
    },
    remove: (id: string) => {
      const positions = { ...room.positions };
      const reached = { ...(room.reached ?? room.positions) };
      delete positions[id]; delete reached[id];
      save({ ...room, positions, reached, active: undefined }, id);
    }
  };
}
