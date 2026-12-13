import { IconButton } from "@madronis/react";
import { Pin } from "lucide-react";
import type React from "react";

export function LibraryPinButton({
  title,
  pinned,
  disabled,
  onToggle,
}: {
  title: string;
  pinned?: boolean;
  disabled?: boolean;
  onToggle: () => void;
}): React.JSX.Element {
  return (
    <IconButton
      aria-label={`${pinned ? "Unpin" : "Pin"} ${title}`}
      aria-pressed={Boolean(pinned)}
      className={`library-pin-button h-3.5 w-4 min-h-0 rounded-[3px] border p-0 ${
        pinned
          ? "border-[color:var(--aw-border)] bg-[var(--aw-list-hover)] text-[color:var(--aw-accent)] hover:bg-[var(--aw-list-hover)]"
          : "border-transparent bg-transparent text-[color:var(--aw-muted)] hover:border-[color:var(--aw-border)] hover:bg-[var(--aw-list-hover)] hover:text-[color:var(--aw-accent)]"
      }`}
      disabled={disabled}
      onClick={(event) => {
        event.stopPropagation();
        onToggle();
      }}
      size="sm"
      title={pinned ? "Unpin" : "Pin to top"}
      variant="ghost"
    >
      <Pin aria-hidden="true" size={12} />
    </IconButton>
  );
}
