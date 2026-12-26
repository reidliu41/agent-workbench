import React, { useCallback, useEffect, useId, useRef, useState } from "react";
import type { LaunchOptions, MixNetwork, SessionLaunch } from "@agent-workbench/protocol";
import { OptionList } from "./OptionList";
import { ChoiceSelect } from "./ChoiceSelect";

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

function supportedEfforts(options: LaunchOptions, model = "") {
  const catalog = options.codexEfforts;
  if (!catalog) return;
  if (!model.trim()) {
    // A blank model delegates selection to Codex. Never assume the first cached model is its default.
    const [first, ...rest] = Object.values(catalog);
    const shared = first?.filter(level => rest.every(levels => levels.includes(level)));
    return shared?.length ? shared : undefined;
  }
  const levels = catalog[model.trim()];
  return Array.isArray(levels) ? levels : undefined;
}

function ModelField({ label, models, value, placeholder, disabled, change }: {
  label: string; models: string[]; value: string; placeholder: string; disabled: boolean; change: (value: string) => void;
}) {
  const id = useId();
  const anchor = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const [active, setActive] = useState<number | null>(null);
  const [filter, setFilter] = useState("");
  const matches = filter ? models.filter(name => name.toLowerCase().includes(filter)) : models;
  const open = active !== null && matches.length > 0 && !disabled;
  const close = useCallback(() => { setActive(null); setFilter(""); }, []);
  function show() {
    setFilter("");
    setActive(models.indexOf(value));
  }
  function choose(index: number) {
    const name = matches[index];
    if (name) change(name);
    close();
  }
  function keys(e: React.KeyboardEvent) {
    if (e.key === "Tab") return close();
    if (e.nativeEvent.isComposing || e.keyCode === 229 || e.ctrlKey || e.metaKey || !models.length) return;
    if (open && e.key === "Escape") close();
    else if (open && e.key === "Enter") choose(active);
    else if (e.key === "ArrowUp" || e.key === "ArrowDown") {
      const down = e.key === "ArrowDown";
      if (!open) {
        setFilter("");
        setActive(down ? 0 : models.length - 1);
      } else if (active === -1) setActive(down ? 0 : matches.length - 1);
      else setActive((active + (down ? 1 : -1) + matches.length) % matches.length);
    } else return;
    e.stopPropagation();
    e.preventDefault();
  }
  return <div className="session-model">
    <label htmlFor={id}>{label}</label>
    <div className="session-model-input" ref={anchor} onKeyDown={keys}>
      <input id={id} ref={input} aria-label={label} autoComplete="off" spellCheck={false} autoCapitalize="none"
        maxLength={128} value={value} placeholder={placeholder} disabled={disabled}
        role={models.length ? "combobox" : undefined} aria-autocomplete={models.length ? "list" : undefined}
        aria-expanded={models.length ? open : undefined} aria-controls={open ? id + "-list" : undefined}
        aria-activedescendant={open && active >= 0 ? id + "-list-" + active : undefined}
        onClick={models.length ? show : undefined}
        onChange={e => {
          const text = e.target.value;
          change(text);
          if (models.length) { setFilter(text.trim().toLowerCase()); setActive(-1); }
        }} />
      {models.length > 0 && <button type="button" className="model-list-toggle" tabIndex={-1}
        disabled={disabled} aria-label="Show available models" aria-expanded={open}
        onPointerDown={e => { if (e.pointerType === "mouse") input.current?.focus({ preventScroll: true }); }}
        onMouseDown={e => e.preventDefault()} onClick={open ? close : show}>
        <svg viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <path d="m4 6 4 4 4-4" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>}
      {open && anchor.current && <OptionList anchor={anchor.current} id={id + "-list"} label={label} value={value}
        choices={matches.map(name => ({ id: name, name }))} active={active} choose={choose} close={close} />}
    </div>
  </div>;
}

export function useLaunchFields(load: LoadLaunchOptions, backend: string | undefined, busy: boolean, sessionId?: string) {
  const [options, setOptions] = useState<LaunchOptions>();
  const [saveDefault, setSaveDefault] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    if (!backend) return;
    let active = true;
    load(backend, sessionId).then(result => {
      if (!active) return;
      // A gateway predating this UI can still return a Claude model override.
      const launch: SessionLaunch = backend === "claude" ? { network: result.launch.network } : { ...result.launch };
      if (launch.model && launch.effort && supportedEfforts(result, launch.model)?.includes(launch.effort) === false) launch.effort = "";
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
  const hasEffort = backend === "codex" && !!options.codexEfforts;
  const rememberModel = hasEffort && !sessionId;
  const levels = supportedEfforts(options, launch.model);
  const changeModel = (model: string) => {
    const incompatible = launch.effort && supportedEfforts(options, model)?.includes(launch.effort) === false;
    update(incompatible ? { model, effort: "" } : { model });
  };
  const fields = <div className="session-launch">
    <div role="group" aria-label="Connection" className="session-network">
      <span>Connection</span>
      <NetworkButtons disabled={busy} value={launch.network} change={network => update({ network })} />
      <label title={rememberModel ? "Remember this connection for new Codex sessions" : "Remember these settings for new sessions of this CLI"}>
        <input type="checkbox" checked={saveDefault} disabled={busy} onChange={e => setSaveDefault(e.target.checked)} />
        {rememberModel ? "Remember connection" : "Save as default"}
      </label>
    </div>
    {missingProxy && <small role="alert">AW has no proxy configured. Choose Auto or Direct, or restart AW with a proxy.</small>}
    {model && <ModelField label={model} models={codexModels} value={launch.model ?? ""} placeholder={placeholder}
      disabled={busy} change={changeModel} />}
    {backend === "codex" && <div className="session-model session-effort">
      <span>Reasoning effort</span>
      {!hasEffort ? <small role="status">Update the session host with <code>aw restart --cold</code> when it is safe to stop running sessions.</small>
        : levels ? <ChoiceSelect label="Reasoning effort" value={launch.effort ?? ""} disabled={busy || !levels.length}
        choices={[{ id: "", name: "CLI default" }, ...levels.map(id => ({ id, name: id }))]}
        onChange={effort => update({ effort })} />
        : <input aria-label="Reasoning effort" placeholder="CLI default or effort" autoComplete="off" autoCapitalize="none"
          disabled={busy} value={launch.effort ?? ""} maxLength={32} spellCheck={false}
          onChange={e => update({ effort: e.target.value.trim().toLowerCase() })} />}
    </div>}
    {hasEffort && !launch.model?.trim() && levels && <small>Select a model to see its full list of effort levels.</small>}
    {rememberModel && <small>Model and effort are saved on creation.</small>}
    {options.fromMix && <small>Loaded from Mix. Saving creates a separate setting for this session.</small>}
    {sessionId && <small>Applies on the next CLI start. For a running session, use Stop, then Resume when it is safe to interrupt.</small>}
  </div>;
  return { fields, blocked: missingProxy, patch: { launch, saveDefault } };
}
