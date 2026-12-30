import { useTheme } from "@madronis/themes";
import { Monitor, Moon, Sun } from "lucide-react";
import type React from "react";

const NEXT_MODE = {
  dark: "light",
  light: "system",
  system: "dark",
} as const;

export function ThemeToggle(): React.JSX.Element {
  const { mode, resolvedTheme, setMode } = useTheme();
  const nextMode = NEXT_MODE[mode];
  const currentLabel = mode === "system" ? `system (${resolvedTheme})` : mode;
  const ariaLabel = `Theme: ${currentLabel}. Switch to ${nextMode}.`;
  const Icon = mode === "system" ? Monitor : mode === "dark" ? Moon : Sun;

  return (
    <button
      aria-label={ariaLabel}
      className="secondary compact-button theme-toggle"
      data-theme-preference={mode}
      onClick={() => setMode(nextMode)}
      title={ariaLabel}
      type="button"
    >
      <Icon aria-hidden="true" size={14} strokeWidth={1.8} />
    </button>
  );
}
