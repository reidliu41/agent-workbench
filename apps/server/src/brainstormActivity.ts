import type { EventBus } from "@agent-workbench/core";
import type { AgentEvent, Task } from "@agent-workbench/protocol";
import type { ActivityCenter } from "./activityCenter.js";

const brainstormBackendId = "brainstorm-mix";
const fallbackTitle = "Brainstorm Mix";
const terminalTaskStatuses = new Set<Task["status"]>(["failed", "cancelled", "completed"]);

type FinishedStatus = Extract<AgentEvent, { type: "task.finished" }>["status"] | Extract<AgentEvent, { type: "turn.finished" }>["status"];
type BrainstormCenter = Pick<ActivityCenter, "transition" | "rename" | "remove">;

export interface BrainstormActivityOptions {
  eventBus: Pick<EventBus, "onMessage">;
  center: BrainstormCenter;
  listTasks(): Promise<Task[]>;
}

export interface BrainstormActivity {
  seed(): Promise<void>;
  forget(taskId: string): void;
  stop(): void;
}

function activityState(status: FinishedStatus | Task["status"]): "finished" | "failed" | "idle" {
  if (status === "failed") return "failed";
  if (status === "completed") return "finished";
  return "idle";
}

export function attachBrainstormActivity(options: BrainstormActivityOptions): BrainstormActivity {
  const titles = new Map<string, string>();
  const settled = new Map<string, "finished" | "failed">();
  const statuses = new Map<string, Task["status"]>();
  const forgotten = new Set<string>();
  const source = (taskId: string) => ({
    backendId: brainstormBackendId as "brainstorm-mix",
    sessionId: taskId,
    title: titles.get(taskId) ?? fallbackTitle,
  });
  const settle = (taskId: string, state: "finished" | "failed" | "idle") => {
    if (state === "idle") {
      settled.delete(taskId);
      options.center.transition(source(taskId), "idle");
      return;
    }
    if (settled.get(taskId) === state) return;
    settled.set(taskId, state);
    options.center.transition(source(taskId), state);
  };

  const stop = options.eventBus.onMessage((message) => {
    if (message.type === "task.updated") {
      const task = message.task;
      if (!task) return;
      if (task.backendId !== brainstormBackendId) {
        titles.delete(task.id);
        settled.delete(task.id);
        statuses.delete(task.id);
        return;
      }
      forgotten.delete(task.id);
      const previous = titles.get(task.id);
      titles.set(task.id, task.title);
      statuses.set(task.id, task.status);
      if (previous !== undefined && previous !== task.title) {
        options.center.rename(brainstormBackendId, task.id, task.title);
      }
      if (terminalTaskStatuses.has(task.status)) settle(task.id, activityState(task.status));
      return;
    }
    if (message.type !== "event" || !message.event) return;
    const event = message.event;
    if (event.type === "brainstorm.round.started") {
      // A round cancelled or deleted while its project context loads can still
      // publish a stale start event. Only a task that is still known and not
      // terminally finished or cancelled may enter the working state.
      if (forgotten.has(event.taskId)) return;
      const status = statuses.get(event.taskId);
      if (status === undefined || terminalTaskStatuses.has(status)) return;
      settled.delete(event.taskId);
      const title = titles.get(event.taskId) ?? fallbackTitle;
      titles.set(event.taskId, title);
      options.center.transition({ ...source(event.taskId), title }, "working");
      return;
    }
    if (event.type !== "turn.finished" && event.type !== "task.finished") return;
    if (!titles.has(event.taskId)) return;
    settle(event.taskId, activityState(event.status));
  });

  return {
    async seed() {
      for (const task of await options.listTasks()) {
        if (task.backendId === brainstormBackendId) {
          titles.set(task.id, task.title);
          statuses.set(task.id, task.status);
        }
      }
    },
    forget(taskId: string) {
      titles.delete(taskId);
      settled.delete(taskId);
      statuses.delete(taskId);
      forgotten.add(taskId);
      options.center.remove(brainstormBackendId, [taskId]);
    },
    stop,
  };
}
