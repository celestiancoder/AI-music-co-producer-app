// Shared modal: a fixed full-screen backdrop and a centered panel, rendered into document.body
// so it escapes slot `overflow: auto` containers and sits above every canvas.
import { useEffect, useRef, type KeyboardEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import './modal.css';

interface Props {
  role?: 'dialog' | 'alertdialog';
  /** Accessible name. Use `labelledBy` instead when a visible element names the dialog. */
  label?: string;
  labelledBy?: string;
  /** Called when the user presses Escape inside the modal. */
  onEscape?: () => void;
  children: ReactNode;
}

export function Modal({ role = 'dialog', label, labelledBy, onEscape, children }: Props) {
  const panelRef = useRef<HTMLDivElement>(null);

  // If nothing inside took focus (for example via autoFocus), focus the panel so Escape works.
  useEffect(() => {
    const panel = panelRef.current;
    if (panel && !panel.contains(document.activeElement)) panel.focus();
  }, []);

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'Escape' && onEscape) {
      e.stopPropagation(); // a nested modal must not also close its parent
      onEscape();
    }
  };

  return createPortal(
    <div className="modal-backdrop">
      <div
        ref={panelRef}
        className="modal-panel"
        role={role}
        aria-modal="true"
        aria-label={label}
        aria-labelledby={labelledBy}
        tabIndex={-1}
        onKeyDown={onKeyDown}
      >
        {children}
      </div>
    </div>,
    document.body,
  );
}
