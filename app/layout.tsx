import type { ReactNode } from 'react';
import { Geist, Geist_Mono } from 'next/font/google';

import './globals.css';

/**
 * Geist is the voice of this direction: technical, even, unsentimental — the
 * register of an instrument panel rather than a day sheet. Geist Mono sets
 * every figure a seller reads aloud or compares down a column.
 */
const sans = Geist({
  subsets: ['latin'],
  weight: ['400', '500'],
  variable: '--font-sans',
  display: 'swap',
});

const mono = Geist_Mono({
  subsets: ['latin'],
  weight: ['400', '500'],
  variable: '--font-mono',
  display: 'swap',
});

export const metadata = {
  title: 'Call console — ShopDeck order confirmation',
  description: 'Work the call queue for a ShopDeck seller, one order at a time',
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className={`${sans.variable} ${mono.variable}`}>
      <body>{children}</body>
    </html>
  );
}
