/** Clipboard delivery belongs to the browser attached to this PTY. */
export function codexBrowserEnvironment(parent: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...parent, TERM_PROGRAM: "agent-workbench", SSH_TTY: "/dev/tty" };
  // Codex uses the remote-TTY hint to forward copies over OSC 52, even when a
  // desktop clipboard succeeds. /dev/tty refers to this child's controlling PTY.
  // An enclosing service's multiplexer is not attached to the browser terminal.
  for (const key of ["TMUX", "TMUX_PANE", "STY", "TERM_PROGRAM_VERSION"]) delete env[key];
  // Keep DISPLAY/Wayland and provider/project settings for commands the user runs.
  return env;
}
