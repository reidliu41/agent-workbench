import type { SideReply, SideRequest } from "@agent-workbench/protocol";

// One isolated question on the running thread. No PTY fallback on failure.
export function sampleSession(taskId: string, token: string, request: SideRequest, signal: AbortSignal,
  delta?: (text: string) => void): Promise<string> {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const url = new URL("/ws/side-chat/" + encodeURIComponent(taskId), location.href);
    url.protocol = location.protocol === "https:" ? "wss:" : "ws:";
    url.searchParams.set("token", token);
    const ws = new WebSocket(url);
    function finish(error?: string, text?: string) {
      signal.removeEventListener("abort", cancel);
      ws.onopen = ws.onmessage = ws.onclose = ws.onerror = null;
      ws.close();
      if (text !== undefined) resolve(text);
      else reject(new Error(error || "The session disconnected. Please try again."));
    }
    const cancel = () => finish("Cancelled");
    signal.addEventListener("abort", cancel, { once: true });
    ws.onopen = () => ws.send(JSON.stringify(request));
    ws.onmessage = event => {
      let message: SideReply;
      try { message = JSON.parse(event.data); } catch { return finish("Invalid session reply."); }
      if (message.type === "error") finish(message.text);
      else if (message.type === "delta") delta?.(message.text);
      else if (message.type === "answer") finish(undefined, message.text);
    };
    ws.onclose = event => finish(event.reason);
    ws.onerror = () => finish("Unable to connect. Check the Workbench gateway.");
  });
}
