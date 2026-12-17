/**
 * The WhatsApp send log.
 *
 * One row per (order, product) we have tried to send. The table's unique
 * index does the real work of never sending twice; this class is the only
 * place that writes to it.
 */
import type { DatabaseSync } from 'node:sqlite';

export interface WhatsAppSendRow {
  id: number;
  order_id: string;
  product_key: string;
  product_title: string | null;
  to_number: string;
  status: 'sent' | 'failed' | 'skipped';
  media_count: number;
  message_ids: string | null;
  error: string | null;
  sent_at: string;
}

export class WhatsAppRepo {
  constructor(private readonly db: DatabaseSync) {}

  /** Has this exact bundle already reached this order? */
  alreadySent(orderId: string, productKey: string): boolean {
    const row = this.db
      .prepare(`SELECT 1 FROM whatsapp_sends WHERE order_id = ? AND product_key = ? AND status = 'sent'`)
      .get(orderId, productKey);
    return row !== undefined;
  }

  /** Product keys already sent for an order. */
  sentKeys(orderId: string): string[] {
    return (
      this.db
        .prepare(`SELECT product_key FROM whatsapp_sends WHERE order_id = ? AND status = 'sent'`)
        .all(orderId) as unknown as Array<{ product_key: string }>
    ).map((row) => row.product_key);
  }

  record(entry: {
    orderId: string;
    productKey: string;
    productTitle: string | null;
    toNumber: string;
    status: 'sent' | 'failed' | 'skipped';
    mediaCount?: number;
    messageIds?: string[];
    error?: string | null;
  }): void {
    this.db
      .prepare(
        `INSERT INTO whatsapp_sends
           (order_id, product_key, product_title, to_number, status, media_count, message_ids, error, sent_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        entry.orderId,
        entry.productKey,
        entry.productTitle,
        entry.toNumber,
        entry.status,
        entry.mediaCount ?? 0,
        entry.messageIds ? JSON.stringify(entry.messageIds) : null,
        entry.error ?? null,
        new Date().toISOString(),
      );
  }

  /** Clears a previous attempt so it can be retried. Used by --force. */
  forget(orderId: string, productKey: string): number {
    const result = this.db
      .prepare(`DELETE FROM whatsapp_sends WHERE order_id = ? AND product_key = ?`)
      .run(orderId, productKey);
    return Number(result.changes);
  }

  listForOrder(orderId: string): WhatsAppSendRow[] {
    return this.db
      .prepare(`SELECT * FROM whatsapp_sends WHERE order_id = ? ORDER BY sent_at DESC`)
      .all(orderId) as unknown as WhatsAppSendRow[];
  }

  /** How many bundles went out today, for the daily cap. */
  sentSince(isoTimestamp: string): number {
    const row = this.db
      .prepare(`SELECT COUNT(*) AS n FROM whatsapp_sends WHERE status = 'sent' AND sent_at >= ?`)
      .get(isoTimestamp) as unknown as { n: number };
    return row.n;
  }
}
