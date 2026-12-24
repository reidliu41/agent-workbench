import type {
  BackendStatus,
  RuntimeConfigResponse,
  SystemDoctorResponse,
} from "@agent-workbench/protocol";
import { Alert, Badge } from "@madronis/react";
import { RefreshCw, Server, ShieldCheck, Terminal } from "lucide-react";
import React from "react";
import BackupSettings from "../../BackupSettings";
import { isVisibleAgent } from "../../components/AgentSelector";

const CapturePanel = React.lazy(() => import("../../CapturePanel"));

export interface SettingsWorkspaceProps {
  backends: BackendStatus[];
  config?: RuntimeConfigResponse;
  doctor?: SystemDoctorResponse;
  doctorRunning: boolean;
  onRefresh: () => void;
  token?: string;
  agent?: string;
}

export function SettingsWorkspace({
  backends,
  config,
  doctor,
  doctorRunning,
  onRefresh,
  token = "",
  agent = "codex",
}: SettingsWorkspaceProps): React.JSX.Element {
  const visibleBackends = backends.filter((backend) => isVisibleAgent(backend.id));
  const commands = config?.backendCommands.filter((backend) => isVisibleAgent(backend.id)) ?? [];
  const hiddenCommands = new Set(
    config?.backendCommands
      .filter((backend) => !isVisibleAgent(backend.id))
      .map((backend) => backend.command),
  );
  // Preserve prerequisite checks and commands shared with a visible agent.
  for (const name of ["node", "git", ...commands.map((backend) => backend.command)]) {
    hiddenCommands.delete(name);
  }
  const hiddenBackends = backends.filter((backend) => !isVisibleAgent(backend.id));
  const visibleDoctor = doctor
    ? {
        ...doctor,
        checks: doctor.checks.filter((check) => !hiddenCommands.has(check.name)),
        warnings: doctor.warnings.filter(
          (warning) => !hiddenBackends.some((backend) => warning.startsWith(`${backend.name} `)),
        ),
      }
    : undefined;
  return (
    <div className="settings-workspace">
      <section className="settings-main">
        <header>
          <div>
            <h2>Settings</h2>
            <p>Local runtime configuration, capture storage, and private backups.</p>
          </div>
          <button
            className="secondary compact-button"
            disabled={doctorRunning}
            onClick={onRefresh}
            type="button"
          >
            <RefreshCw
              aria-hidden="true"
              className={doctorRunning ? "animate-spin" : undefined}
              size={14}
            />
            <span>{doctorRunning ? "Refreshing" : "Refresh"}</span>
          </button>
        </header>

        {config ? (
          <div className="settings-grid">
            <SettingCard
              detail={
                config.security.allInterfaces
                  ? "Listening on all interfaces"
                  : "Loopback/local bind"
              }
              label="Server"
              value={`${config.host}:${config.port}`}
            />
            <SettingCard
              detail={
                config.security.tokenSource === "environment"
                  ? "AGENT_WORKBENCH_TOKEN"
                  : "Generated for this server process"
              }
              label="Token"
              value={config.security.tokenSource}
            />
            <SettingCard detail={config.storage.path} label="Storage" value={config.storage.type} />
            <SettingCard detail={config.worktrees.root} label="Worktrees" value="Root" />
            {commands.some((backend) => backend.command === config.terminal.command) ? (
              <SettingCard
                detail="AGENT_WORKBENCH_TERMINAL_COMMAND"
                label="Terminal"
                value={config.terminal.command}
              />
            ) : null}
          </div>
        ) : (
          <p className="empty">Refresh to load runtime configuration.</p>
        )}

        {config ? (
          <section className="settings-section">
            <h3>
              <Terminal
                aria-hidden="true"
                className="inline-block mr-1.5 align-text-bottom"
                size={15}
              />
              Backend Commands
            </h3>
            <div className="settings-list">
              {commands.map((backend) => (
                <div key={backend.id}>
                  <strong>{backend.label}</strong>
                  <code>{backend.command}</code>
                  <small>{backend.envVar ?? "default"}</small>
                </div>
              ))}
            </div>
          </section>
        ) : null}
        <BackupSettings agent={agent} token={token} />
        <React.Suspense fallback={<p className="empty">Loading Capture settings…</p>}>
          <CapturePanel token={token} />
        </React.Suspense>
      </section>

      <aside className="settings-side">
        <h2>
          <Server aria-hidden="true" className="inline-block mr-1.5 align-text-bottom" size={15} />
          Backend Health
        </h2>
        <BackendHealthPanel backends={visibleBackends} />
        <h2>
          <ShieldCheck
            aria-hidden="true"
            className="inline-block mr-1.5 align-text-bottom"
            size={15}
          />
          Runtime Health
        </h2>
        {visibleDoctor ? (
          <SystemDoctorPanel doctor={visibleDoctor} />
        ) : (
          <p className="empty">Refresh to run doctor and verify prerequisites.</p>
        )}
      </aside>
    </div>
  );
}

function BackendHealthPanel({ backends }: { backends: BackendStatus[] }): React.JSX.Element {
  if (backends.length === 0) {
    return <p className="empty">No backend configured.</p>;
  }

  return (
    <div className="backend-health-list">
      {backends.map((backend) => (
        <div className="backend-health-item" key={backend.id} title={backend.details}>
          <span className={backend.available ? "dot ok" : "dot missing"} />
          <div className="min-w-0 flex-1">
            <strong>{backend.name}</strong>
            <small>{backend.available ? "Connected" : (backend.details ?? "Unavailable")}</small>
          </div>
          <Badge tone={backend.available ? "ok" : "warning"}>
            {backend.available ? "Ready" : "Offline"}
          </Badge>
        </div>
      ))}
    </div>
  );
}

function SettingCard({
  detail,
  label,
  value,
}: {
  detail: string;
  label: string;
  value: string;
}): React.JSX.Element {
  return (
    <div className="setting-card">
      <span>{label}</span>
      <strong>{value}</strong>
      <small>{detail}</small>
    </div>
  );
}

function SystemDoctorPanel({ doctor }: { doctor: SystemDoctorResponse }): React.JSX.Element {
  return (
    <div className="system-doctor">
      <div className="doctor-checks">
        {doctor.checks.map((check) => (
          <div className={`doctor-check ${check.ok ? "ok" : "missing"}`} key={check.name}>
            <Badge tone={check.ok ? "ok" : "danger"}>{check.ok ? "OK" : "Missing"}</Badge>
            <strong>{check.name}</strong>
            <small>{check.output || check.details || "No output"}</small>
          </div>
        ))}
      </div>
      <div className="doctor-storage">
        <strong>Storage</strong>
        <small>{doctor.storage.path}</small>
        <span>
          {doctor.storage.exists ? "primary ok" : "primary missing"} ·{" "}
          {doctor.storage.backupExists ? "backup ok" : "backup missing"}
        </span>
        {doctor.storage.lastRecovery ? (
          <span>
            recovered from {doctor.storage.lastRecovery.source} at {doctor.storage.lastRecovery.at}
          </span>
        ) : null}
      </div>
      <div className="doctor-bind">
        <strong>Server</strong>
        <small>
          {doctor.host}:{doctor.port}
        </small>
      </div>
      {doctor.warnings.length > 0 ? (
        <div className="doctor-warnings">
          {doctor.warnings.map((warning) => (
            <Alert description={warning} key={warning} tone="warning" />
          ))}
        </div>
      ) : (
        <p className="empty">No runtime warnings.</p>
      )}
    </div>
  );
}
