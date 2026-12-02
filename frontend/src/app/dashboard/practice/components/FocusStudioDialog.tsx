"use client";

import { useEffect, useId, useRef } from "react";

interface FocusStudioDialogProps {
  isOpen: boolean;
  title: string;
  statusText?: string;
  soundEnabled?: boolean;
  onToggleSound?: () => void;
  onClose: () => void;
  children: React.ReactNode;
}

/**
 * Full-Screen Top-Layer Focus Studio backed by native HTML <dialog>.
 *
 * Follows Modern Web Guidance:
 * - Uses `showModal()` for native top-layer promotion, inert page, focus containment, and focus return.
 * - Omits redundant `role="dialog"` / `aria-modal` attributes.
 * - Uses `aria-labelledby` pointing to an `<h1>` studio title.
 * - Uses CSS `overscroll-behavior: contain` instead of locking body overflow.
 */
export default function FocusStudioDialog({
  isOpen,
  title,
  statusText,
  soundEnabled,
  onToggleSound,
  onClose,
  children,
}: FocusStudioDialogProps) {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const titleId = useId();

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    if (isOpen && !dialog.open) {
      dialog.showModal();
    } else if (!isOpen && dialog.open) {
      dialog.close();
    }
  }, [isOpen]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    const handleCancel = (e: Event) => {
      e.preventDefault();
      onClose();
    };
    dialog.addEventListener("cancel", handleCancel);
    return () => dialog.removeEventListener("cancel", handleCancel);
  }, [onClose]);

  return (
    <dialog
      ref={dialogRef}
      className="studio-dialog"
      aria-labelledby={titleId}
    >
      <div className="studio-shell">
        <header className="studio-topbar">
          <div className="studio-topbar-left">
            <h1 id={titleId} className="studio-title">
              {title}
            </h1>
            {statusText && <span className="studio-status-pill">{statusText}</span>}
          </div>

          <div className="studio-topbar-right">
            {onToggleSound && (
              <button
                type="button"
                className="studio-icon-btn"
                onClick={onToggleSound}
                aria-label={soundEnabled ? "Mute studio audio" : "Enable studio audio"}
                title={soundEnabled ? "Studio Audio & Voice On" : "Studio Audio & Voice Muted"}
              >
                <span className="material-symbols-outlined" style={{ fontSize: 18 }}>
                  {soundEnabled ? "volume_up" : "volume_off"}
                </span>
                <span>{soundEnabled ? "Audio On" : "Muted"}</span>
              </button>
            )}
            <button
              type="button"
              className="studio-exit-btn"
              onClick={onClose}
              aria-label="Exit practice studio"
            >
              <span className="material-symbols-outlined" style={{ fontSize: 18 }}>
                close
              </span>
              <span>Exit Studio</span>
            </button>
          </div>
        </header>

        <div className="studio-body">{children}</div>
      </div>
    </dialog>
  );
}
