import React, { useEffect, useId, useState } from "react";
import type { LaunchOptions, MixNetwork, SessionLaunch } from "@agent-workbench/protocol";

const networks = [
  ["auto", "Auto", "Use the proxy from the AW environment when available."],
  ["proxy", "Proxy", "Require a proxy from the AW environment."],
  ["direct", "Direct", "Start without proxy environment variables."],
] as const;

export function NetworkButtons({ value, change, disabled }: {
  value: MixNetwork; change: (network: MixNetwork) => void; disabled?: boolean;
}) {
  return <div className="network-buttons">{networks.map(([network, label, description]) =>
    <button key={network} type="button" className="secondary compact-button" title={description}
      disabled={disabled} aria-pressed={value === network} onClick={() => change(network)}>{label}</button>
  )}</div>;
}

export type LoadLaunchOptions = (backendId: string, sessionId?: string) => Promise<LaunchOptions>;
export interface LaunchPatch { launch: SessionLaunch; saveDefault: boolean }

export function useLaunchFields(load: LoadLaunchOptions, backend: string | undefined, busy: boolean, sessionId?: string) {
  const [options, setOptions] = useState<LaunchOptions>();
  const [saveDefault, setSaveDefault] = useState(false);
  const [error, setError] = useState("");
  const listId = useId();
  useEffect(() => {
    if (!backend) return;
    let active = true;
    load(backend, sessionId).then(result => {
      if (!active) return;
      // A gateway predating this UI can still return a Claude model override.
      const launch = backend === "claude" ? { network: result.launch.network } : result.launch;
      setOptions({ ...result, launch });
    }).catch(() => { if (active) setError("Connection settings unavailable. Check the AW server version and reopen this dialog."); });
    return () => { active = false; };
  }, [load, backend, sessionId]);
  if (!backend) return { fields: null, blocked: false };
  if (!options) return {
    fields: <small role="status">{error || "Loading connection settings…"}</small>,
    blocked: !error || !!sessionId,
  };
  const { launch, proxyAvailable, codexModels } = options;
  const update = (patch: Partial<SessionLaunch>) => setOptions({ ...options, launch: { ...launch, ...patch } });
  const missingProxy = launch.network === "proxy" && !proxyAvailable;
  const model = backend === "codex" ? "Codex model" : backend === "opencode" ? "OpenCode model" : undefined;
  const placeholder = backend === "codex" ? "CLI default or model ID" : "Default or provider/model";
  const fields = <div className="session-launch">
    <div role="group" aria-label="Connection" className="session-network">
      <span>Connection</span>
      <NetworkButtons disabled={busy} value={launch.network} change={network => update({ network })} />
      <label title="Remember these settings for new sessions of this CLI">
        <input type="checkbox" checked={saveDefault} disabled={busy} onChange={e => setSaveDefault(e.target.checked)} />
        Save as default
      </label>
    </div>
    {missingProxy && <small role="alert">AW has no proxy configured. Choose Auto or Direct, or restart AW with a proxy.</small>}
    {model && <label className="session-model">{model}
      <input aria-label={model} list={codexModels.length ? listId : undefined} autoComplete="off" spellCheck={false} autoCapitalize="none"
        maxLength={128} value={launch.model ?? ""} placeholder={placeholder} disabled={busy} onChange={e => update({ model: e.target.value })} />
    </label>}
    {codexModels.length > 0 && <datalist id={listId}>{codexModels.map(name => <option key={name} value={name} />)}</datalist>}
    {options.fromMix && <small>Loaded from Mix. Saving creates a separate setting for this session.</small>}
    {sessionId && <small>Applies on the next CLI start. For a running session, use Stop, then Resume when it is safe to interrupt.</small>}
  </div>;
  return { fields, blocked: missingProxy, patch: { launch, saveDefault } };
}
