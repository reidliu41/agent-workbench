# Access, approvals and private data

Agent Workbench is designed for one trusted operator. Anyone who can connect with the Workbench token can access sessions, open a Shell and perform actions as the account running the gateway. There are no per-person roles, per-session access grants or usage quotas. A link that opens one session is only a navigation aid.

## Choose how to connect

| Path | What it provides | How to turn it off |
| --- | --- | --- |
| Local browser | A fresh foreground server or managed service defaults to `127.0.0.1:3030`. A managed service remembers its previous settings. | Stop the foreground process or use `aw stop` for the managed service. Both end their managed terminals. |
| SSH forwarding | A private connection to the loopback listener using an existing SSH account. | Close the tunnel. AW keeps running. |
| `aw https on` | A separate Linux user service for trusted LAN HTTPS on a private IPv4 address. Default port 3032. | `aw https off` stops this listener and retains the local certificate authority. |
| `aw mobile on` | A separate Linux user service that forwards the site and WebSockets over private HTTPS using Tailscale. | `aw mobile off` leaves the original AW listener and running sessions in place. |

For example, with AW on port 3030 on a remote host, forward it from the device running the browser.

```sh
ssh -N -L 127.0.0.1:3030:127.0.0.1:3030 user@host
```

Keep the tunnel open and use the private loopback URL printed on the host. Check the actual address with `aw status` for a managed service. Binding to `0.0.0.0` exposes the HTTP listener on all IPv4 interfaces. Enabling a separate HTTPS listener leaves that HTTP binding unchanged. Avoid public exposure.

- **LAN HTTPS.** Transfer only the public CA certificate using a trusted channel. Compare its fingerprint with `aw https cert` on the host before trusting it. Keep the private key on the host and remove the client's trust when retiring the CA.
- **Private mobile gateway.** `aw mobile url` prints the HTTPS address. The browser still needs the AW token. The gateway checks the connecting device identity. Choose a non-sensitive device name because certificate issuance can publish DNS names in public logs. See [Tailscale's HTTPS guidance](https://tailscale.com/docs/how-to/set-up-https-certificates).
- **Phone layout.** Opening `/mobile/` changes the interface. It does not create a network path or an account. The mobile service worker supplies a connection-lost page and leaves authenticated content out of its cache.

## Credentials and requests

- `aw url` and `aw https url` print private links containing the token. Keep them out of screenshots, logs, issues and chat. `aw status` omits the token. The managed service saves its environment in `~/.agent-workbench/gateway-service.env`.
- The initial sign-in request still includes the token. Avoid logging query strings on reverse proxies and use HTTPS for remote access. Workbench removes the token from the current address bar and history entry as the page starts. A successful authenticated request saves the login in local storage for this origin. Use a trusted browser profile. An installed phone app may use separate storage.
- The web client sends `Authorization: Bearer` on protected same-origin HTTP requests. Each WebSocket gets a single-use ticket via `POST /api/ws-ticket`. Tickets expire after 15 seconds and match only the requested socket path and query. Proxies must forward the Authorization, Origin, Host and Sec-WebSocket-Protocol headers. Keep credentials and handshake headers out of proxy logs.
- Existing clients can continue using query tokens for legacy API and WebSocket routes. An explicit Authorization header takes precedence. HTTP and WebSocket handlers check the Origin header when supplied. Static pages and `/api/health` are available before login. The health response includes feature flags and the storage path.
- A backup request authenticates before accepting the browser library. The resulting single-use download requires both its temporary URL and the matching cookie.
- The Vite development setup uses a predictable fallback token. Keep development listeners on loopback. Use the packaged application for regular access.

## Actions that deserve review

**Child processes.** AW removes `AGENT_WORKBENCH_TOKEN` and its internal saved proxy variables from the environments it passes to agents, project shells, Git and helper commands. The chosen network mode still controls ordinary proxy variables for agent launches. Provider credentials and CLI profiles remain available to the relevant tools. A process running as your account can still read your files and shell startup scripts.

**Diagnostics.** AW masks the gateway token, URL credentials and common authorization and credential fields in its error messages. Request logging omits query strings. Inspect diagnostic text before sharing it. Terminal output, file contents, patches and private links shown by URL commands can still contain sensitive information.

**Session files.** AW checks managed worktree paths and verifies that file operations resolve inside the selected workspace, including through symbolic links. File metadata uses at most 8 KiB of file content. Text previews above 10 MiB stream as JSON with the same fields as small previews. The browser can still allocate memory for the full response. Raw downloads stream from the checked file handle.

**Native CLIs and Shell** run in the selected directory with access governed by the host account and the tool's own controls. Separate panes can write to the same checkout. A Git worktree separates checked-out files but cannot restrict a process to those files.

**Codex approvals** apply to eligible live command requests from a compatible shared daemon. Popup only is the default. Yes accepts once. A remembered rule can cover future commands. Skip leaves the native decision pending. Turning off AW alerts does not approve the request.

**Auto Yes** starts disabled. The choice is scoped to a session in a visible browser tab. It can select the single-use approval immediately or after three minutes. The **Next request → Yes** preset uses the same checks once and expires even if the command is blocked. Presetting **Yes, remember** requires explicit confirmation of the rule offered by Codex. AW filters certain deletion commands, Git commits and pushes, and curl submissions. The text filter cannot determine all effects of a command or inspect the behavior of scripts. Other commands can still modify files or send data. Keep manual decisions for untrusted work.

For blocked requests the session host keeps a bounded set of identifiers in memory so the owning browser can show **Manual** until the native request is resolved. After a popup expires or is skipped, the badge carries no command text or authority to act on that request.

**Voice Approval** requires a secure browser context, microphone permission and supported local English speech capabilities. Ambient or recorded speech could trigger approval. Use Popup only when other people or audio sources are nearby. See [MDN microphone access requirements](https://developer.mozilla.org/en-US/docs/Web/API/MediaDevices/getUserMedia).

**Deletion and sharing** have lasting effects. Native session deletion can remove original history. Skill deletion removes the confirmed directory including supporting files. Auto handoffs can send reports to a second CLI. Check the destination, the command or message, and the scope of any saved approval before proceeding.

## Data leaving the host

Native CLIs use the providers and credentials configured on the host. Mix, Side Chat, Learn and handoffs can cause model usage. A saved prompt, pasted command or selected excerpt may contain private material. Remote browsers also receive terminal content.

The PR workspace sends anonymous read requests to GitHub for public repository data. Repository names, numbers and remote filter terms can appear in those requests. Local tags and session links stay in AW. Capture targets a loopback web preview in a fresh browser. Use test content and inspect the resulting images or video before sharing.

**PR reviews** are shared with everyone who can access the gateway and included in private backups. Inspect drafts before sharing them. Drafting or discussing with a session can send excerpts to its configured provider. The review CLI can fetch a missing public PR overview anonymously or refresh it on request. It saves drafts and session links locally and cannot publish comments. In the default workflow AW copies the comment to your clipboard and opens a GitHub link. You decide what to paste.

Direct GitHub submission is off by default. Enabling it starts no writes. Use HTTPS or localhost, connect a trusted OAuth app via GitHub device flow and verify the account before confirming each review. The `public_repo` scope also covers other public-repository writes. The gateway keeps the token in memory for at most 30 minutes. The tab holds only a temporary connection handle in memory and loses it on reload. Turning the switch off disconnects it. To revoke the app grant, visit [GitHub application settings](https://github.com/settings/applications).

**Study Docs** stores Markdown and retained versions in the shared Workbench data directory. Session and project filters organize this data. Everyone with access to the gateway can browse all documents. Automatic saving is opt-in per session. An answer may contain private values from your project. Discussing a selection sends that excerpt to the active CLI under its normal provider configuration.

**Backups are unencrypted.** The archive can contain conversation text, file paths, notes, saved commands, media and browser preferences. Store it privately and restore only trusted archives. AW excludes dedicated login files, but user content can contain secrets. Git ignore rules cannot remove data from an existing commit.

[Data map and recovery](data_model.md) · [Connection commands](../README.md#features) · [Runtime](architecture.md)
