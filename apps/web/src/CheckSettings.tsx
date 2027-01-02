import React, { useEffect, useRef, useState } from "react";
import type { CheckConfig, CheckRule, CheckScript, CheckSettings as Settings } from "@agent-workbench/protocol";
import { ChoiceSelect } from "./ChoiceSelect";
import { copyText } from "./clipboard";
import { messageOf, type Api } from "./pulls/api";
import "./checkSettings.css";

const groups = [["checks","Checks"], ["tests","Tests"], ["performance","Performance"]] as const;
const targets = [{id:"path",name:"File path"}, {id:"text",name:"File text"}];

export default function CheckSettings({ api, url, onSave }: {
  api: Api; url: string; onSave: (revision: string | null) => void;
}) {
  const [source, setSource] = useState<Settings>();
  const [draft, setDraft] = useState<CheckConfig>({});
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [saving, setSaving] = useState(false);
  const [reload, setReload] = useState(0);
  const container = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const controller = new AbortController();
    setSource(undefined);
    setError("");
    setNotice("");
    api<Settings>(url, { signal:controller.signal }).then(data => {
      if (controller.signal.aborted) return;
      setSource(data);
      setDraft(data.config);
      onSave(data.revision);
    }).catch(e => { if (!controller.signal.aborted) setError(messageOf(e)); });
    return () => controller.abort();
  }, [api, url, reload, onSave]);
  useEffect(() => {
    const box = container.current?.closest<HTMLElement>(".check-scroll");
    if (box && container.current) box.scrollTop += container.current.getBoundingClientRect().top - box.getBoundingClientRect().top - 48;
  }, [source?.root]);

  const refresh = <button type="button" disabled={saving} className="secondary compact-button" onClick={() => setReload(n=>n+1)}>Reload</button>;
  if (!source) return <div className="check-settings" ref={container}>{error ? <>
    <small role="alert">{error}</small>{refresh}
  </> : <small>Loading project settings…</small>}</div>;

  const rules = draft.rules ?? [];
  const scripts = source.scripts.map(name => ({id:name,name}));
  const invalidRule = rules.some(r => !r.name.trim() || !r.contains.trim());
  const items = groups.flatMap(([key]) => draft[key] ?? []);
  const missing = items.some(row => !source.scripts.includes(row.script));
  const invalidScript = items.some(row => !row.name.trim() || (row.maxMs !== undefined && (!Number.isSafeInteger(row.maxMs) || row.maxMs <= 0)));
  const hint = invalidRule ? "Each rule needs a name and text to match." :
    missing ? "Select an available script for each row." :
    invalidScript ? "Add a name and use positive whole milliseconds for any limit." : "";
  function update(patch: CheckConfig) {
    setDraft({ ...draft, ...patch });
    setNotice("");
    setError("");
  }
  async function save() {
    if (!source || saving || hint || !source.ignored) return;
    setSaving(true);
    setError("");
    setNotice("");
    try {
      const { revision } = await api<{revision:string}>(url, { method:"PUT", body:JSON.stringify({
        root:source.root, revision:source.revision, config:draft
      }) });
      setSource({...source, config:draft, revision});
      onSave(revision);
      setNotice("Saved for the next run.");
    } catch (e) { setError(messageOf(e)); }
    finally { setSaving(false); }
  }
  const dirty = JSON.stringify(draft) !== JSON.stringify(source.config);
  return <div className="check-settings" ref={container}>
    <small>Shared by sessions in this repository. Saving does not run scripts.</small>
    <code>{source.root}/.aw-checks.local.json</code>
    {!source.ignored && <small role="alert">Git must ignore .aw-checks.local.json before saving. Add it to .gitignore and reload.</small>}
    <fieldset disabled={saving}>
      <label className="check-defaults"><input type="checkbox" checked={draft.defaults !== false}
        onChange={e => update({defaults:e.target.checked})}/>Include default project tests</label>
      <small>Privacy and Git checks always run. Only add scripts you trust.</small>
      <div className="check-group"><strong>Block matches</strong>
        <button type="button" className="secondary compact-button" disabled={rules.length >= 20}
          onClick={() => update({rules:[...rules,{name:"",target:"path",contains:""}]})}>+ Rule</button></div>
      <small>A matching path or file text blocks approval. Matches are case-sensitive.</small>
      {rules.map((rule,i) => {
        const edit = (patch: Partial<CheckRule>) => update({rules:rules.map((r,n)=>n===i?{...r,...patch}:r)});
        return <div className="check-setting-row" key={i}>
          <input aria-label="Rule name" placeholder="Rule name" maxLength={80} value={rule.name} onChange={e=>edit({name:e.target.value})}/>
          <button type="button" className="secondary compact-button" aria-label={"Remove rule " + (i+1)}
            onClick={()=>update({rules:rules.filter((_,n)=>n!==i)})}>×</button>
          <ChoiceSelect label="Match in" choices={targets} value={rule.target} onChange={target=>edit({target:target === "path" ? "path" : "text"})}/>
          <input aria-label="Contains" placeholder={rule.target === "path" ? "Contains, e.g. exports/" : "Text to match"}
            maxLength={512} value={rule.contains} onChange={e=>edit({contains:e.target.value})}/>
        </div>;
      })}
      {!scripts.length && <small>No npm scripts found in the selected changes. You can still add rules.</small>}
      {groups.map(([key,title]) => {
        const rows = draft[key] ?? [];
        return <React.Fragment key={key}>
          <div className="check-group"><strong>{title}</strong>
            <button type="button" className="secondary compact-button" disabled={!scripts.length || rows.length >= 20}
              aria-label={"Add to " + title}
              onClick={()=>update({[key]:[...rows,{name:"",script:""}]})}>+ Script</button>
          </div>
          {rows.map((item,i) => {
            const edit = (patch:Partial<CheckScript>) => update({[key]:rows.map((r,n)=>n===i?{...r,...patch}:r)});
            return <div className="check-setting-row" key={i}>
              <ChoiceSelect label={title+" script"} choices={scripts} value={item.script || "Select a script…"}
                onChange={script=>edit({script, name:!item.name || item.name===item.script ? script : item.name})}/>
              <button type="button" className="secondary compact-button" aria-label={"Remove from " + title + " " + (i+1)}
                onClick={()=>update({[key]:rows.filter((_,n)=>n!==i)})}>×</button>
              <input aria-label={title+" name"} placeholder="Display name" value={item.name} maxLength={80} onChange={e=>edit({name:e.target.value})}/>
              <input aria-label={title+" limit in milliseconds"} type="number" min="1" step="1" placeholder="Limit (ms)" title="Optional time limit in milliseconds"
                value={item.maxMs ?? ""} onChange={e=>edit({maxMs:e.target.value ? Number(e.target.value) : undefined})}/>
            </div>;
          })}
        </React.Fragment>;
      })}
      <small>Scripts run with verification. Exceeding an optional time limit fails the step.</small>
    </fieldset>
    <div className="check-settings-actions">
      {error ? <small role="alert">{error}</small> : <small role="status">{hint || notice || (dirty ? "Unsaved changes" : "")}</small>}
      <div className="check-actions">
        {refresh}
        <button type="button" className="secondary compact-button" disabled={saving || !!hint}
          onClick={()=>void copyText(JSON.stringify(draft,null,2)).then(()=>setNotice("Copied"),()=>setNotice("Copy failed"))}>Copy JSON</button>
        <button type="button" className="compact-button" onClick={save} disabled={!dirty || saving || !!hint || !source.ignored}>
          {saving ? "Saving…" : "Save changes"}</button>
      </div>
    </div>
  </div>;
}
