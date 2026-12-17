'use client';

import { useEffect, useRef, type ReactNode } from 'react';

/**
 * A confirmation a seller has to mean.
 *
 * Built on the native <dialog> so focus trapping, Escape and the backdrop come
 * from the platform rather than from us re-implementing them badly. The
 * confirming control is a submit button inside a form, so the action still
 * runs with JavaScript disabled once the dialog is open.
 */
export function ConfirmDialog({
  open,
  title,
  children,
  confirmLabel,
  cancelLabel = 'Keep it',
  danger = false,
  onCancel,
  action,
  pending = false,
}: {
  open: boolean;
  title: string;
  children: ReactNode;
  confirmLabel: string;
  cancelLabel?: string;
  danger?: boolean;
  onCancel: () => void;
  action: () => void | Promise<void>;
  pending?: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (open && !el.open) el.showModal();
    if (!open && el.open) el.close();
  }, [open]);

  return (
    <dialog
      ref={ref}
      className="modal"
      // Escape and the backdrop both land here, so cancelling is never a trap
      onCancel={(event) => {
        event.preventDefault();
        onCancel();
      }}
      onClick={(event) => {
        if (event.target === ref.current) onCancel();
      }}
    >
      <div className="modal-body">
        <div className="modal-title">{title}</div>
        <div className="modal-text">{children}</div>
        <form action={action} className="modal-actions">
          <button type="button" className="btn btn-ghost btn-sm" onClick={onCancel}>
            {cancelLabel}
          </button>
          <button
            type="submit"
            className={`btn btn-sm ${danger ? 'btn-danger' : 'btn-accent'}`}
            disabled={pending}
          >
            {pending ? 'Working…' : confirmLabel}
          </button>
        </form>
      </div>
    </dialog>
  );
}
