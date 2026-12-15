import type { SessionLaunch } from "@agent-workbench/protocol";
import { isModelId } from "../mix/mixModels.js";
import { mixEnvironment } from "../mix/mixNetwork.js";

function normalizeLaunch(backend: string, input: SessionLaunch): SessionLaunch {
  if (!["codex", "claude", "opencode"].includes(backend) || !input ||
    !["auto", "proxy", "direct"].includes(input.network) ||
    (input.model !== undefined && typeof input.model !== "string")) throw new Error("Invalid session connection settings.");
  const model = input.model?.trim();
  if (!model) return { network: input.network };
  if (backend === "claude" || !isModelId(model)) throw new Error("Invalid model ID.");
  if (backend === "opencode" && !/^[^/]+\/.+/.test(model)) throw new Error("Invalid OpenCode model. Use provider/model.");
  return { network: input.network, model };
}

// The environment and CLI arguments are short-lived. Only normalized choices are stored.
export function prepareLaunch(backend: string, input: SessionLaunch, proxy?: NodeJS.ProcessEnv) {
  const launch = normalizeLaunch(backend, input);
  const { network, model } = launch;
  const env = mixEnvironment(network, proxy);
  const args: string[] = [];
  if (backend === "opencode") {
    if (network !== "auto" || model) args.push("--standalone");
    if (model) {
      let config;
      try { config = JSON.parse(env.OPENCODE_CONFIG_CONTENT || "{}"); } catch { /* handled below */ }
      if (!config || typeof config !== "object" || Array.isArray(config)) {
        throw new Error("Invalid OPENCODE_CONFIG_CONTENT. Leave the model blank to keep the CLI configuration.");
      }
      env.OPENCODE_CONFIG_CONTENT = JSON.stringify({ ...config, model });
    }
  }
  return { launch, env, args };
}
