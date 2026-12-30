import type { NativeCliSession } from "@agent-workbench/protocol";
import { CommandPalette, type CommandPaletteGroup } from "@madronis/react";
import {
  Columns3,
  GitPullRequestArrow,
  Network,
  PanelLeft,
  Plus,
  Settings,
  SunMoon,
  Terminal,
} from "lucide-react";
import type React from "react";
import type { WorkspaceView } from "../useWorkspaceNavigation";

export interface WorkspaceCommandPaletteProps {
  onNewSession: () => void;
  onSelectSession: (session: NativeCliSession) => void;
  onSelectView: (view: WorkspaceView) => void;
  onToggleSidebar: () => void;
  onToggleTheme: () => void;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  sessions: NativeCliSession[];
}

export function WorkspaceCommandPalette({
  onNewSession,
  onSelectSession,
  onSelectView,
  onToggleSidebar,
  onToggleTheme,
  open,
  onOpenChange,
  sessions,
}: WorkspaceCommandPaletteProps): React.JSX.Element {
  const groups: CommandPaletteGroup[] = [
    {
      id: "navigation",
      label: "Views",
      items: [
        {
          value: "view:sessions",
          label: "Sessions",
          description: "Open interactive terminal sessions",
          icon: <Terminal size={15} />,
          onSelect: () => onSelectView("session"),
        },
        {
          value: "view:board",
          label: "Session Board",
          description: "Organize sessions across columns",
          icon: <Columns3 size={15} />,
          onSelect: () => onSelectView("board"),
        },
        {
          value: "view:graph",
          label: "Session Graph",
          description: "Inspect session stacks and dependencies",
          icon: <Network size={15} />,
          onSelect: () => onSelectView("graph"),
        },
        {
          value: "view:settings",
          label: "Settings & Health",
          description: "Inspect runtime configuration and doctor checks",
          icon: <Settings size={15} />,
          onSelect: () => onSelectView("settings"),
        },
        {
          value: "view:prs",
          label: "Pull Requests",
          description: "Browse, tag and link GitHub pull requests",
          icon: <GitPullRequestArrow size={15} />,
          onSelect: () => onSelectView("prs"),
        },
      ],
    },
    {
      id: "actions",
      label: "Actions",
      items: [
        {
          value: "action:new-session",
          label: "New Session",
          description: "Start a new native CLI session",
          icon: <Plus size={15} />,
          onSelect: onNewSession,
        },
        {
          value: "action:toggle-sidebar",
          label: "Toggle Sidebar",
          description: "Collapse or expand the session navigation rail",
          icon: <PanelLeft size={15} />,
          onSelect: onToggleSidebar,
        },
        {
          value: "action:toggle-theme",
          label: "Switch Theme",
          description: "Cycle Dark / Light / System color theme",
          icon: <SunMoon size={15} />,
          onSelect: onToggleTheme,
        },
      ],
    },
  ];

  if (sessions.length > 0) {
    groups.push({
      id: "sessions",
      label: "Recent Sessions",
      items: sessions.slice(0, 12).map((session) => ({
        value: `session:${session.id}`,
        label: session.displayName || session.id,
        description: session.cwd,
        keywords: [session.backendId, session.id, session.cwd],
        icon: <Terminal size={14} />,
        onSelect: () => onSelectSession(session),
      })),
    });
  }

  return (
    <CommandPalette
      description="Jump to views, actions, or sessions"
      emptyMessage="No matching command or session."
      groups={groups}
      onOpenChange={onOpenChange}
      open={open}
      placeholder="Type a command or search sessions..."
      shortcut="mod+k"
      title="Agent Workbench Command Palette"
    />
  );
}
