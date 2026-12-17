'use client';

import { useRouter } from 'next/navigation';
import { useEffect } from 'react';

/**
 * The keyboard half of the orders table: page with [ and ], focus the search
 * with /. Same contract as the console — if an action has no key, it does not
 * belong on the screen.
 */
export function TableKeys({
  previousHref,
  nextHref,
}: {
  previousHref: string | null;
  nextHref: string | null;
}) {
  const router = useRouter();

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const typing =
        target && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName));

      // "/" jumps to the search even from the page body, the way a console should
      if (event.key === '/' && !typing) {
        event.preventDefault();
        document.getElementById('q-input')?.focus();
        return;
      }
      // Escape gives the keyboard back to the page
      if (event.key === 'Escape' && typing) {
        (target as HTMLElement).blur();
        return;
      }
      if (typing) return;
      if (document.querySelector('dialog[open]')) return;
      if (event.metaKey || event.ctrlKey || event.altKey) return;

      if (event.key === '[' && previousHref) {
        event.preventDefault();
        router.push(previousHref);
      }
      if (event.key === ']' && nextHref) {
        event.preventDefault();
        router.push(nextHref);
      }
    };

    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [router, previousHref, nextHref]);

  return null;
}
