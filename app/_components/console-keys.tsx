'use client';

import { useRouter } from 'next/navigation';
import { useEffect } from 'react';

/**
 * The keyboard half of the console. The buttons on screen are the real
 * controls; this only presses them, so there is exactly one code path per
 * action and the shortcuts cannot drift from what the labels promise.
 */
export function ConsoleKeys({
  telHref,
  nextHref,
  previousHref,
  detailHref,
}: {
  telHref: string | null;
  nextHref: string;
  previousHref: string;
  detailHref: string;
}) {
  const router = useRouter();

  useEffect(() => {
    const press = (id: string) => {
      const el = document.getElementById(id);
      if (el instanceof HTMLElement) el.click();
    };

    const onKey = (event: KeyboardEvent) => {
      // never steal a keystroke from someone writing a note
      const target = event.target as HTMLElement | null;
      if (target && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName))) {
        return;
      }
      // a dialog is a conversation; let it finish
      if (document.querySelector('dialog[open]')) return;
      if (event.metaKey || event.ctrlKey || event.altKey) return;

      switch (event.key.toLowerCase()) {
        case 'd':
          if (telHref) {
            event.preventDefault();
            window.location.href = telHref;
          }
          return;
        case 'c':
          event.preventDefault();
          press('k-confirm');
          return;
        case 'x':
          event.preventDefault();
          press('k-refuse');
          return;
        case 'b':
          event.preventDefault();
          press('k-callback');
          return;
        case 's':
          event.preventDefault();
          router.push(nextHref);
          return;
        case 'j':
          event.preventDefault();
          router.push(nextHref);
          return;
        case 'k':
          event.preventDefault();
          router.push(previousHref);
          return;
        case 'o':
          event.preventDefault();
          router.push(detailHref);
          return;
        default:
      }
    };

    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [router, telHref, nextHref, previousHref, detailHref]);

  return null;
}
