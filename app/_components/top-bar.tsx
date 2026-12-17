import Link from 'next/link';
import { LayoutList, Table2 } from 'lucide-react';

import { ConnectionMenu } from './connection-menu';
import { dayStamp } from './ui';

/**
 * The chrome both halves of the product share. Queue is where a seller works;
 * All orders is where they look something up. The progress bar is the only
 * number on screen that answers "how much longer".
 */
export function TopBar({
  active,
  called,
  total,
  connected,
  serverLabel,
  lastSync,
}: {
  active: 'queue' | 'orders';
  called: number;
  total: number;
  connected: boolean;
  serverLabel: string;
  lastSync: string | null;
}) {
  const pct = total > 0 ? Math.round((called / total) * 100) : 0;

  return (
    <header className="bar">
      <Link href="/" className="bar-mark">
        <i className={`dot${connected ? '' : ' is-off'}`} aria-hidden="true" />
        Call console
      </Link>

      <nav className="tabs">
        <Link href="/" className="tab" aria-current={active === 'queue' ? 'page' : undefined}>
          <LayoutList size={16} aria-hidden="true" />
          Queue
        </Link>
        <Link href="/orders" className="tab" aria-current={active === 'orders' ? 'page' : undefined}>
          <Table2 size={16} aria-hidden="true" />
          All orders
        </Link>
      </nav>

      <div className="bar-spacer" />

      {total > 0 ? (
        <div className="progress">
          <span>
            {called} of {total} called
          </span>
          <div
            className="track"
            role="progressbar"
            aria-valuenow={pct}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-label="Orders called today"
          >
            <i style={{ width: `${pct}%` }} />
          </div>
        </div>
      ) : null}

      <ConnectionMenu connected={connected} serverLabel={serverLabel} lastSync={lastSync} />

      <span className="clock mono">{dayStamp()}</span>
    </header>
  );
}
