# Interface and interaction design

Use the existing AW controls and layout when extending a workspace. The page should let someone follow a running task, switch context and return without losing their place or accidentally sending input.

## Workspace layouts

| Context | Desktop behavior | State to preserve |
| --- | --- | --- |
| Sessions | Collapsible sidebar beside the active workspace. A normal click selects a session. Dropping a card or **Open to the right** adds a pane. | Active pane, each terminal's identity and the sidebar preference. |
| Projects | The sidebar can group sessions by full working directory across agents. | Native agent and conversation identity even when several folders have the same name. |
| Board and Graph | The main area shows columns or dependency nodes for the chosen backend. | Board ordering, filters, Graph positions and Stack membership. |
| PR | Start with the list. Open details in a second pane. A linked session can occupy a third pane on the right. | List position, active PR, independent sidebar collapse and the session process. |
| Agent CLI | Terminal in the main pane. Open Shell, a linked PR or Study beside it. Side Chat floats over the reading area. | Draft input, scroll position where supported, focus and per-terminal zoom. |
| Mix | A shared conversation, roster, queue and assignments. | Group identity, reply target, pending turns and room revision. |

A session split and a Shell split have different meanings. A **session split** compares conversations. A **Shell split** starts another shell with its own prompt and working directory. A second browser view of the same terminal shares that process. Show the selected destination before sending a command.

## Compact controls

- Use the existing theme variables, compact buttons and focus treatments. Keep status icons understandable through shape, text or a tooltip as well as color.
- Sessions and Board have independent card expansion controls. Keep the title, state indicator, pin and menu reachable when collapsed. Expanded cards expose directory, time and other metadata.
- Prefer preview-on-hover for supporting text. Keep the pointer path from the trigger to the popup usable. Support keyboard navigation, Escape and touch for controls that also open on hover.
- Keep menu heights within the available viewport. Long lists scroll inside the panel. Leave clearance for scrollbars, including when the platform draws them on top of content.
- A native selection can be for copying. Explicit **Select commands** starts rectangle selection. A command preview remains editable until confirmation. Opening a menu or hovering over a command must never execute it.

## Terminal interaction

The frontend renders xterm.js. A displayed CLI menu can be the native terminal's own interface. Status and Model controls use backend-specific behavior. Keep the terminal available if the current screen cannot be recognized reliably. Avoid sending text over a draft or a permission prompt.

Preserve composition, dictation and text selection when overlays open and close. Restore focus only to the intended input. Keep Shell input separate from Agent CLI. On desktop the question index and position indicator aid long transcript navigation. An estimated fullscreen position is marked with `≈`.

## Mobile

`/mobile/` shares the application. Touch devices may select it automatically. The layout uses session navigation, a compact Tools menu and separate Agent CLI and Shell views. Keyboard controls expose **Esc**, arrows and **Enter** for native menus. The user still chooses trust and approval decisions.

Use the visual viewport when the software keyboard changes height. A connected desktop can determine the shared terminal dimensions. The phone can pan across a larger terminal. The Board supports a drag grip, press-and-hold and column changes from the card.

## Performance and regression checks

The main entry lazy-loads terminal, PR, Projects, Graph, Mix, Capture and Backup views. The terminal workspace also defers Shell, Notes and Learn. Keep heavy work behind the action that needs it.

| Interaction | Check |
| --- | --- |
| Type in a search field | Reuse available metadata. Avoid fetching a transcript for every row. |
| Open the bell or switch views | Reuse activity subscriptions. Show details on demand and respect reduced motion. |
| Resize or close a pane | Keep unrelated processes, focus and terminal state intact. |
| Open a PR or change a tab | Fetch only the selected content. Ignore stale responses after navigation. |
| Return from a modal or a phone keyboard | Keep the active field and its actions visible. Test an IME composition and a native decision prompt. |

See `apps/web/src/main.tsx`, `NativeTerminalWorkspace.tsx`, `theme.css`, `mobile.ts`, `mobile.css` and the feature components in `pulls/` and `learn/`. [Validation commands](implementation_plan.md)
