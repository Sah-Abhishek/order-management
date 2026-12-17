'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState, useTransition } from 'react';
import { Loader2, Search, X } from 'lucide-react';

import { Key } from './ui';

const SETTLE_MS = 300;

/**
 * Searches a short moment after the seller stops typing, rather than on every
 * keystroke or on submit.
 *
 * Two details worth keeping:
 *  - It stays a real <form method="get">, so pressing Enter still searches with
 *    JavaScript switched off. The debounce is an enhancement, not the mechanism.
 *  - A new search always drops back to page 1. Landing on page 3 of a result
 *    set you have never seen is disorienting, and usually empty.
 */
export function SearchBox({ show, initialQuery }: { show: string; initialQuery: string }) {
  const router = useRouter();
  const [value, setValue] = useState(initialQuery);
  const [isPending, startTransition] = useTransition();
  const settled = useRef(initialQuery);

  useEffect(() => {
    // don't re-fire for the value the page was already rendered with
    if (value === settled.current) return;

    const timer = setTimeout(() => {
      settled.current = value;
      const params = new URLSearchParams();
      if (show && show !== 'all') params.set('show', show);
      const trimmed = value.trim();
      if (trimmed !== '') params.set('q', trimmed);
      const query = params.toString();
      startTransition(() => {
        router.replace(query === '' ? '/orders' : `/orders?${query}`, { scroll: false });
      });
    }, SETTLE_MS);

    return () => clearTimeout(timer);
  }, [value, show, router]);

  return (
    <form className="search" method="get" action="/orders" role="search">
      {show && show !== 'all' ? <input type="hidden" name="show" value={show} /> : null}
      {isPending ? (
        <Loader2 size={16} className="t-muted spin" aria-hidden="true" />
      ) : (
        <Search size={16} className="t-muted" aria-hidden="true" />
      )}
      <input
        id="q-input"
        name="q"
        value={value}
        onChange={(event) => setValue(event.target.value)}
        placeholder="Search a name, phone or order"
        aria-label="Search orders"
        autoComplete="off"
      />
      {value !== '' ? (
        <button
          type="button"
          className="search-clear"
          aria-label="Clear the search"
          onClick={() => setValue('')}
        >
          <X size={14} aria-hidden="true" />
        </button>
      ) : (
        <Key>/</Key>
      )}
      <span aria-live="polite" className="sr-only">
        {isPending ? 'Searching' : ''}
      </span>
    </form>
  );
}
