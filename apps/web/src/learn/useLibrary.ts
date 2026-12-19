import { useEffect, useState } from "react";
import type { Lesson, Request } from "./lesson";

interface Room { active?: string; positions: Record<string, number>; pending?: Request }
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
  return { lessons, lesson, index, ready, error, pending: room.pending,
    request: (pending?: Request) => save({ ...room, pending }),
    open: (active?: string, step?: number) => save({ ...room, active, positions: active && step !== undefined ? { ...room.positions, [active]: step } : room.positions }),
    store: (entry: Lesson) => save({ ...room, active: entry.id, pending: undefined }, entry),
    remove: (id: string) => {
      const positions = { ...room.positions };
      delete positions[id];
      save({ ...room, positions, active: undefined }, id);
    }
  };
}
