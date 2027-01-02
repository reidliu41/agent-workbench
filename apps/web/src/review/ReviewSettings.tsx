import React, { useEffect, useRef, useState } from "react";
import { copyText } from "../clipboard";
import { messageOf, type Api } from "../pulls/api";
import { disconnect, rememberAccount, useReviewAccount } from "./connection";
import "./review.css";

type Device = { key: string; code: string; interval: number };
export default function ReviewSettings({ api }: { api: Api }) {
  const account = useReviewAccount();
  const [enabled, setEnabled] = useState(!!account);
  const [configured, configure] = useState<boolean>();
  const [client, edit] = useState("");
  const [device, setDevice] = useState<Device>();
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [error, showError] = useState("");
  const active = useRef<AbortController>(undefined);
  const cancel = () => {
    active.current?.abort();
    active.current = undefined;
    setDevice(undefined);
    setBusy(false);
  };
  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    api<{ configured: boolean }>("/api/pr/review/connection", { signal: controller.signal })
      .then((data) => configure(data.configured))
      .catch((e) => {
        if (!controller.signal.aborted) showError(messageOf(e));
      });
    return () => {
      controller.abort();
      active.current?.abort();
    };
  }, [api, enabled]);
  async function connect() {
    if (!enabled || busy || !window.isSecureContext) return;
    const controller = (active.current = new AbortController());
    const { signal } = controller;
    const send = <T,>(route: string, body: object) =>
      api<T>("/api/pr/review/" + route, { method: "POST", body: JSON.stringify(body), signal });
    setBusy(true);
    showError("");
    let key = "";
    try {
      const data = await send<Device>("connect", { client: client.trim(), enabled: true });
      key = data.key;
      setCopied(false);
      setDevice(data);
      let wait = data.interval;
      while (!signal.aborted) {
        await new Promise((done) => setTimeout(done, wait));
        if (signal.aborted) return;
        const next = await send<{ interval: number } | { connection: string; login: string; until: number }>("authorize", {
          key,
        });
        if ("connection" in next) {
          if (!signal.aborted) rememberAccount(next);
          key = "";
          break;
        }
        wait = next.interval;
      }
    } catch (e) {
      if (!signal.aborted) showError(messageOf(e));
    } finally {
      if (key) void disconnect(api, key).catch(() => {});
      if (active.current === controller) cancel();
    }
  }
  function toggle() {
    showError("");
    if (enabled) {
      cancel();
      rememberAccount();
      if (account)
        void disconnect(api, account.connection).catch(() =>
          showError("Disconnected in this tab. Revoke the app on GitHub to remove its grant.")
        );
    }
    setEnabled(!enabled);
  }
  return (
    <section className="settings-section rv-settings" aria-label="PR reviews">
      <header>
        <h3>
          <svg
            viewBox="0 0 24 24"
            width="18"
            height="18"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.65"
            strokeLinejoin="round"
            strokeLinecap="round"
            aria-hidden="true"
          >
            <path d="M3 4h18v13H9l-5 4v-4H3zM8 10l3 3 5-6" />
          </svg>
          PR reviews
        </h3>
        <button
          className="secondary compact-button"
          role="switch"
          aria-label="Enable GitHub submission"
          aria-checked={enabled}
          onClick={toggle}
        >
          GitHub submission <span aria-hidden="true" className="rv-switch" />
        </button>
      </header>
      <p>
        {account
          ? "Connected as @" + account.login + " · This tab only. Confirm each review before sending."
          : "Copy & Open GitHub works without a connection. Drafts stay on this Workbench."}
      </p>
      {enabled &&
        !account &&
        (!window.isSecureContext ? (
          <p role="alert">Use HTTPS or localhost to connect GitHub. Copy & Open is still available.</p>
        ) : (
          <div className="rv-auth">
            <strong>Connect GitHub for this tab</strong>
            <p>
              Use a trusted OAuth app. The public_repo permission also allows writes beyond reviews. AW keeps the connection
              in memory for up to 30 minutes or until page reload.
            </p>
            {device ? (
              <div className="rv-row">
                <code>{device.code}</code>
                <a
                  target="_blank"
                  rel="noreferrer"
                  href="https://github.com/login/device"
                  onClick={() => {
                    void copyText(device.code)
                      .then(() => setCopied(true))
                      .catch(() => showError("Select the code above and copy it manually."));
                  }}
                >
                  {copied ? "Code copied · GitHub ↗" : "Copy code & open GitHub ↗"}
                </a>
                <button className="secondary compact-button" onClick={cancel}>
                  Cancel
                </button>
              </div>
            ) : (
              <div className="rv-row">
                {configured === false && (
                  <>
                    <input
                      aria-label="OAuth client ID"
                      placeholder="OAuth app client ID"
                      value={client}
                      onChange={(e) => edit(e.target.value)}
                      disabled={busy}
                    />
                    <a href="https://github.com/settings/developers" target="_blank" rel="noreferrer">
                      App settings ↗
                    </a>
                  </>
                )}
                <button className="compact-button" disabled={busy || (!configured && !client.trim())} onClick={connect}>
                  Connect GitHub
                </button>
              </div>
            )}
            {configured === false && (
              <small>
                Enable device flow in your OAuth app. Enter the public client ID only. Never paste a secret or token.
              </small>
            )}
          </div>
        ))}
      {account && (
        <small>
          Turn off to disconnect.{" "}
          <a target="_blank" href="https://github.com/settings/applications" rel="noreferrer">
            Manage GitHub grants ↗
          </a>
        </small>
      )}
      {error && <p role="alert">{error}</p>}
    </section>
  );
}
