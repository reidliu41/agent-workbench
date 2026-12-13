import React from "react";

export function LibraryPinButton({ title, pinned, disabled, onToggle }: { title: string; pinned?: boolean; disabled?: boolean; onToggle: () => void }): React.JSX.Element {
  return <button aria-label={`${pinned ? "Unpin" : "Pin"} ${title}`} aria-pressed={Boolean(pinned)} className="library-pin-button" disabled={disabled}
    onClick={(event) => { event.stopPropagation(); onToggle(); }} title={pinned ? "Unpin" : "Pin to top"} type="button">
    <svg aria-hidden="true" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.6" viewBox="0 0 24 24"><path d="m16 3 5 5-4 1-3 5v4l-3-3-4 1-2-2 5-3 1-4Z" /><path d="m8 16-5 5" /></svg>
  </button>;
}
