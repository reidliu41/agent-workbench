// Keep the user's CLI login, proxy, model and Capture configuration. Only the
// Workbench service needs its access token. Never mutate the host environment.
export function childEnvironment(source: NodeJS.ProcessEnv = process.env, overrides?: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const env = { ...source, ...overrides };
  for (const key of Object.keys(env)) {
    if (/^AGENT_WORKBENCH_(?:TOKEN|MIX_(?:HTTPS?|ALL|NO)_PROXY)$/i.test(key)) delete env[key];
  }
  return env;
}
