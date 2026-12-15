import React, { useState } from "react";
import { newMixMember, type MixBackend, type MixMemberOptions, type MixMember, type MixSettings } from "@agent-workbench/protocol";
import "./mix.css";

import { NetworkButtons } from "./SessionLaunchFields";

export function MixAvatar({ member, author = "You" }: { member?: MixMember; author?: string }) {
  return <span aria-hidden="true" className={`mix-avatar ${member?.backend ?? "human"}`}>{Array.from(member?.name ?? author).slice(0, member ? 2 : 1).join("") || "?"}</span>;
}

export function MixMembers({ value, options, change, focusModel }: {
  value: MixSettings; options: MixMemberOptions; change: (settings: MixSettings) => void; focusModel?: number;
}) {
  const { members } = value;
  const { defaults, codexModels } = options;
  const [choosing, setChoosing] = useState(focusModel);
  function add(backend: MixBackend) {
    const base = backend === "codex" ? "Codex" : "Claude";
    let name = base, index = 2;
    while (members.some(item => item.name.toLowerCase() === name.toLowerCase())) name = base + index++;
    change({ ...value, members: [...members, newMixMember(backend, name, defaults)] });
  }
  return <div className="mix-edit">
    <div className="mix-between"><strong>Members · {members.length}</strong>
      <div className="mix-buttons">{(["codex", "claude"] as const).map(backend =>
        <button className="secondary compact-button" disabled={members.length >= 8} type="button" key={backend} onClick={() => add(backend)}>+ {backend === "codex" ? "Codex" : "Claude"}</button>)}</div>
    </div>
    <div className="mix-roster">{members.map((member, index) => {
      const codex = member.backend === "codex";
      const model = member.codexModel ?? "";
      const patch = (fields: Partial<MixMember>) => change({ ...value, members: members.map((m, i) => {
        if (i === index) return { ...m, ...fields };
        return fields.saveDefault && m.backend === member.backend ? { ...m, saveDefault: false } : m;
      }) });
      function selectModel(value: string) {
        patch({ codexModel: value });
        setChoosing(undefined);
      }
      return <div className="mix-edit-row" key={member.id || index}>
        <small>{member.backend === "codex" ? "Codex CLI" : "Claude Code"}</small>
        <input aria-label={`Member ${index + 1} name`} maxLength={32} autoComplete="off" placeholder="@name" value={member.name} onChange={e => patch({ name: e.target.value })} />
        <input aria-label={`Member ${index + 1} role`} maxLength={180} placeholder="Role (optional)" value={member.role} onChange={e => patch({ role: e.target.value })} />
        <button className="secondary compact-button" aria-label={`Remove ${member.name}`} title="Remove member" type="button" disabled={members.length < 2}
          onClick={() => { setChoosing(undefined); change({ ...value, members: members.filter((_, i) => i !== index) }); }}>×</button>
        <div className="mix-network" role="group" aria-label={`Member ${index + 1} network`}>
          <small>Connection</small>
          <NetworkButtons value={member.network ?? "auto"} change={network => patch({ network })} />
          <label className="mix-save-default" title="Remember these settings for new members using this CLI">
            <input type="checkbox" checked={!!member.saveDefault} aria-label={`Save member ${index + 1} connection as default`}
              onChange={e => patch({ saveDefault: e.target.checked })} />
            Save as default
          </label>
        </div>
        {codex && <div className="mix-model">
          <small>Codex model</small>
          <input aria-label={`Member ${index + 1} Codex model`} autoComplete="off" spellCheck={false} maxLength={128}
            value={model} placeholder="CLI default or model ID"
            onChange={e => selectModel(e.target.value)} />
          <div className="mix-buttons">
            {codexModels.length > 0 && <button className="secondary compact-button" type="button"
              aria-expanded={choosing === index} onClick={() => setChoosing(choosing === index ? undefined : index)}>Choose</button>}
            {model && <button className="secondary compact-button" type="button" onClick={() => selectModel("")}>CLI default</button>}
          </div>
        </div>}
        {codex && choosing === index && codexModels.length > 0 && <div className="mix-model-list">
          <small>From the local Codex cache</small>
          {codexModels.map(id => <button key={id} type="button" className="secondary compact-button" aria-pressed={id === model}
            onClick={() => selectModel(id)}>{id}</button>)}
        </div>}
      </div>;
    })}</div>
    <small>Auto uses the AW proxy if available. Proxy requires it. Direct clears proxy variables. Claude Code uses its own model settings.</small>
    <div className="mix-between mix-options">
      <label><input type="checkbox" checked={value.allowReplies} onChange={e => change({ ...value, allowReplies: e.target.checked })} />Allow members to @mention each other</label>
      <label>Auto replies <input aria-label="Auto reply limit" type="number" min="1" max="12" disabled={!value.allowReplies} value={value.maxReplies || ""}
        onChange={e => change({ ...value, maxReplies: Number(e.target.value) })} /></label>
    </div>
    <p className="mix-policy"><strong>Discussion only</strong> · Each member gets a separate CLI session and can inspect this folder. Group messages are shared with all members, including new ones.</p>
  </div>;
}
