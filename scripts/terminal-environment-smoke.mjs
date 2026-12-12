import assert from "node:assert/strict";
import { codexBrowserEnvironment } from "../apps/server/src/codexBrowserEnvironment.ts";

for (const inherited of [
  { DISPLAY: "fictional-desktop" },
  { WAYLAND_DISPLAY: "fictional-wayland" },
  { DISPLAY: "fictional-desktop", SSH_TTY: "/dev/pts/old", SSH_CONNECTION: "fictional-connection" },
  { DISPLAY: "fictional-desktop", TMUX: "fictional-parent", TMUX_PANE: "%99", STY: "fictional-screen", TERM_PROGRAM: "fictional-terminal", TERM_PROGRAM_VERSION: "99" },
]) {
  const parent = { ...inherited, PATH: "/usr/bin", CODEX_HOME: "/tmp/sample-profile", CODEX_CLI_COMMAND: "/tmp/sample-cli" };
  const before = { ...parent }, env = codexBrowserEnvironment(parent);
  assert.deepEqual(parent, before, "PTY setup must not change the service or other sessions' environment");
  assert.ok(env.SSH_TTY, "a desktop copy must also be delivered through the browser terminal");
  assert.equal(env.TMUX, undefined, "a browser PTY must not send a copy to an unrelated tmux client");
  assert.equal(env.TMUX_PANE, undefined); assert.equal(env.STY, undefined);
  assert.equal(env.TERM_PROGRAM, "agent-workbench"); assert.equal(env.TERM_PROGRAM_VERSION, undefined);
  for (const key of ["DISPLAY", "WAYLAND_DISPLAY", "SSH_CONNECTION", "PATH", "CODEX_HOME", "CODEX_CLI_COMMAND"]) assert.equal(env[key], parent[key]);
}
console.log("Browser clipboard environment passed: remote delivery across desktop/Wayland/SSH/multiplexer parents, preserved user commands/provider settings, unchanged parent environment.");
