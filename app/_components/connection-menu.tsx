'use client';

import { useEffect, useRef, useState, useTransition } from 'react';
import { ChevronDown, LogOut, RefreshCw } from 'lucide-react';

import { disconnectAction, syncNowAction } from '../actions';
import { ConfirmDialog } from './confirm-dialog';

/**
 * Disconnecting is rare, irreversible-feeling, and costs a browser round trip
 * to undo — so it is not a button on the page. It lives one level down, inside
 * this menu, and then behind a confirmation. Sync now sits beside it because
 * that is the control a seller actually reaches for.
 */
export function ConnectionMenu({
  connected,
  serverLabel,
  lastSync,
}: {
  connected: boolean;
  serverLabel: string;
  lastSync: string | null;
}) {
  const [menuOpen, setMenuOpen] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [pending, startTransition] = useTransition();
  const wrap = useRef<HTMLDivElement>(null);

  // Close on an outside click or Escape, so the menu never strands the seller.
  useEffect(() => {
    if (!menuOpen) return;
    const onDown = (event: MouseEvent) => {
      if (wrap.current && !wrap.current.contains(event.target as Node)) setMenuOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setMenuOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [menuOpen]);

  return (
    <div className="menu-wrap" ref={wrap}>
      <button
        type="button"
        className="status-btn"
        aria-haspopup="menu"
        aria-expanded={menuOpen}
        onClick={() => setMenuOpen((v) => !v)}
      >
        <i className={`dot${connected ? '' : ' is-off'}`} aria-hidden="true" />
        {connected ? 'Connected' : 'Not connected'}
        <ChevronDown size={14} aria-hidden="true" />
      </button>

      {menuOpen ? (
        <div className="menu" role="menu">
          <form
            action={() => {
              setMenuOpen(false);
              startTransition(() => {
                void syncNowAction();
              });
            }}
          >
            <button type="submit" className="menu-item" role="menuitem" disabled={pending}>
              <RefreshCw size={16} aria-hidden="true" />
              {pending ? 'Syncing…' : 'Sync now'}
            </button>
          </form>

          <button
            type="button"
            className="menu-item t-negative"
            role="menuitem"
            onClick={() => {
              setMenuOpen(false);
              setConfirming(true);
            }}
          >
            <LogOut size={16} aria-hidden="true" />
            Disconnect ShopDeck
          </button>

          <div className="menu-note">
            {serverLabel}
            {lastSync ? <><br />Last synced {lastSync}</> : null}
          </div>
        </div>
      ) : null}

      <ConfirmDialog
        open={confirming}
        title="Disconnect ShopDeck?"
        confirmLabel="Disconnect"
        cancelLabel="Stay connected"
        danger
        pending={pending}
        onCancel={() => setConfirming(false)}
        action={() => {
          startTransition(async () => {
            await disconnectAction();
            setConfirming(false);
          });
        }}
      >
        Your {/* the honest consequence, not a scary one */}
        <strong>synced orders and call notes stay exactly as they are</strong> — this only
        forgets the ShopDeck sign-in, so syncing stops until you connect again. Reconnecting
        takes one approval in the browser.
      </ConfirmDialog>
    </div>
  );
}
