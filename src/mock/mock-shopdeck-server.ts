/**
 * A LOCAL FAKE of a ShopDeck MCP server.
 *
 * ============================= READ THIS ==============================
 * ShopDeck publishes no public MCP documentation, so the tools and fields
 * below are INVENTED. They are a plausible shape for a seller order API,
 * not ShopDeck's real contract. Their only purpose is to exercise this
 * repo's own code - transport fallback, tool classification, PII masking,
 * pagination and report generation - without a live connection.
 *
 * Anything discovered against this server is labelled SIMULATED in the
 * report. Do not design a production schema from it: re-run discovery
 * against the real endpoint first.
 * ======================================================================
 *
 * Run standalone:  npm run mock-server
 * Used by:         npm run discover:mock  (which spawns it automatically)
 */
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { SSEServerTransport } from '@modelcontextprotocol/sdk/server/sse.js';
import { z } from 'zod';

const PORT = Number(process.env['MOCK_PORT'] ?? 8931);
const EXPECTED_TOKEN = process.env['MOCK_TOKEN'] ?? 'mock-token';

// ---------------------------------------------------------------------------
// Fake data (deterministic, so saved samples do not churn between runs)
// ---------------------------------------------------------------------------

const STATUSES = ['pending', 'confirmed', 'packed', 'shipped', 'delivered', 'cancelled', 'rto'] as const;
const CITIES: Array<[string, string, string]> = [
  ['Jaipur', 'Rajasthan', '302001'],
  ['Indore', 'Madhya Pradesh', '452001'],
  ['Surat', 'Gujarat', '395003'],
  ['Kanpur', 'Uttar Pradesh', '208001'],
  ['Coimbatore', 'Tamil Nadu', '641001'],
  ['Patna', 'Bihar', '800001'],
];
const NAMES = [
  'Rohit Sharma',
  'Priya Nair',
  'Imran Qureshi',
  'Anjali Deshmukh',
  'Vikram Choudhary',
  'Meera Pillai',
];
const PRODUCTS: Array<[string, string, number]> = [
  ['KUR-CTN-001', 'Cotton Anarkali Kurta', 1299],
  ['SNK-RUN-204', 'Running Sneakers', 2199],
  ['WAT-LED-055', 'LED Digital Watch', 899],
  ['BAG-TOT-012', 'Canvas Tote Bag', 649],
];

/** Mulberry32: tiny deterministic PRNG, so every run produces the same data. */
function rng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface MockOrder {
  order_id: string;
  order_number: string;
  created_at: string;
  updated_at: string;
  status: string;
  payment_mode: 'COD' | 'PREPAID';
  payment_status: string;
  currency: string;
  order_value: number;
  discount: number;
  shipping_charge: number;
  cod_charge: number;
  total_amount: number;
  customer: {
    customer_id: string;
    customer_name: string;
    customer_phone: string;
    alternate_phone: string | null;
    email: string;
    whatsapp_number: string;
  };
  shipping_address: {
    address_line1: string;
    address_line2: string | null;
    landmark: string | null;
    city: string;
    state: string;
    pincode: string;
    country: string;
  };
  items: Array<{
    sku: string;
    product_name: string;
    variant: string;
    quantity: number;
    unit_price: number;
    total_price: number;
  }>;
  shipment: {
    awb_number: string | null;
    courier: string | null;
    shipment_status: string | null;
    expected_delivery_date: string | null;
  };
  store: { store_id: string; store_name: string };
  rto_risk_score: number;
  source: string;
  notes: string | null;
}

function buildOrders(count: number): MockOrder[] {
  const random = rng(20261214);
  const today = new Date();
  const orders: MockOrder[] = [];

  for (let index = 0; index < count; index += 1) {
    const city = CITIES[index % CITIES.length]!;
    const name = NAMES[index % NAMES.length]!;
    const product = PRODUCTS[index % PRODUCTS.length]!;
    const quantity = 1 + Math.floor(random() * 2);
    const unitPrice = product[2];
    const orderValue = unitPrice * quantity;
    const paymentMode = random() > 0.25 ? 'COD' : 'PREPAID';
    const codCharge = paymentMode === 'COD' ? 49 : 0;
    const shipping = orderValue > 1500 ? 0 : 79;
    const discount = index % 3 === 0 ? 100 : 0;
    // Spread across every status, so cancelled and RTO show up in the demo too.
    const status = STATUSES[Math.floor(random() * STATUSES.length)]!;
    const created = new Date(today);
    created.setHours(9 + (index % 10), (index * 7) % 60, 0, 0);
    const phone = `+9198${String(76543210 + index * 137).slice(0, 8)}`;
    const slug = name.toLowerCase().split(' ')[0]!;

    orders.push({
      order_id: `SD${String(840000 + index * 13)}`,
      order_number: `#${1001 + index}`,
      created_at: created.toISOString(),
      updated_at: new Date(created.getTime() + 1800_000).toISOString(),
      status,
      payment_mode: paymentMode,
      payment_status: paymentMode === 'PREPAID' ? 'paid' : 'pending',
      currency: 'INR',
      order_value: orderValue,
      discount,
      shipping_charge: shipping,
      cod_charge: codCharge,
      total_amount: orderValue - discount + shipping + codCharge,
      customer: {
        customer_id: `CUST${4100 + index}`,
        customer_name: name,
        customer_phone: phone,
        alternate_phone: index % 4 === 0 ? `+9197${String(12345678 + index).slice(0, 8)}` : null,
        email: `${slug}.${index}@example.in`,
        whatsapp_number: phone,
      },
      shipping_address: {
        address_line1: `${12 + index} Shanti Nagar, Plot ${index + 3}`,
        address_line2: index % 2 === 0 ? 'Near Gokul Apartments' : null,
        landmark: index % 3 === 0 ? 'Opposite SBI ATM' : null,
        city: city[0],
        state: city[1],
        pincode: city[2],
        country: 'India',
      },
      items: [
        {
          sku: product[0],
          product_name: product[1],
          variant: index % 2 === 0 ? 'M / Navy' : 'L / Maroon',
          quantity,
          unit_price: unitPrice,
          total_price: orderValue,
        },
      ],
      shipment: {
        awb_number: status === 'shipped' || status === 'delivered' ? `AWB${9900000 + index}` : null,
        courier: status === 'shipped' || status === 'delivered' ? 'Delhivery' : null,
        shipment_status: status === 'shipped' ? 'in_transit' : null,
        expected_delivery_date:
          status === 'shipped' ? new Date(today.getTime() + 3 * 86400_000).toISOString().slice(0, 10) : null,
      },
      store: { store_id: 'STORE-9042', store_name: 'Indie Threads' },
      rto_risk_score: Number((random() * 100).toFixed(1)),
      source: index % 5 === 0 ? 'instagram_ad' : 'google_ad',
      notes: index % 6 === 0 ? 'Customer asked to deliver after 6pm' : null,
    });
  }
  return orders;
}

const ORDERS = buildOrders(14);
const asText = (payload: unknown) => ({
  content: [{ type: 'text' as const, text: JSON.stringify(payload, null, 2) }],
});
const asError = (message: string) => ({
  content: [{ type: 'text' as const, text: JSON.stringify({ error: message }, null, 2) }],
  isError: true,
});

// ---------------------------------------------------------------------------
// Server definition
// ---------------------------------------------------------------------------

function buildServer(): McpServer {
  const server = new McpServer(
    { name: 'shopdeck-mock', version: '0.1.0' },
    {
      capabilities: { tools: {}, resources: {}, prompts: {} },
      instructions:
        'SIMULATED ShopDeck seller server. Tool names and order fields here are invented for ' +
        'local testing and are not ShopDeck’s real contract.',
    },
  );

  server.registerTool(
    'list_orders',
    {
      title: 'List orders',
      description:
        'List orders for a date or date range. Returns a page of orders with a next_cursor when more exist.',
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
      inputSchema: {
        date: z.string().describe('Single day in YYYY-MM-DD. Mutually exclusive with from_date/to_date.').optional(),
        from_date: z.string().describe('Range start, YYYY-MM-DD').optional(),
        to_date: z.string().describe('Range end, YYYY-MM-DD').optional(),
        status: z.enum(STATUSES).describe('Filter by order status').optional(),
        payment_mode: z.enum(['COD', 'PREPAID']).describe('Filter by payment mode').optional(),
        limit: z.number().int().min(1).max(100).describe('Page size, default 20, max 100').optional(),
        cursor: z.string().describe('next_cursor from a previous page').optional(),
      },
    },
    async ({ date, status, payment_mode, limit, cursor }) => {
      if (date !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
        return asError(`invalid date format: ${date}. Expected YYYY-MM-DD.`);
      }
      let rows = ORDERS;
      if (status) rows = rows.filter((order) => order.status === status);
      if (payment_mode) rows = rows.filter((order) => order.payment_mode === payment_mode);

      const size = limit ?? 20;
      const offset = cursor ? Number(Buffer.from(cursor, 'base64url').toString('utf8')) : 0;
      if (Number.isNaN(offset)) return asError(`invalid cursor: ${cursor}`);
      const page = rows.slice(offset, offset + size);
      const nextOffset = offset + page.length;

      return asText({
        orders: page.map(({ items, shipment, ...summary }) => ({ ...summary, item_count: items.length })),
        pagination: {
          total_count: rows.length,
          returned: page.length,
          next_cursor:
            nextOffset < rows.length ? Buffer.from(String(nextOffset), 'utf8').toString('base64url') : null,
        },
      });
    },
  );

  server.registerTool(
    'get_order_details',
    {
      title: 'Get order details',
      description: 'Full detail for one order, including items, customer contact and shipment.',
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
      inputSchema: { order_id: z.string().describe('ShopDeck order id, e.g. SD840000') },
    },
    async ({ order_id }) => {
      const order = ORDERS.find((candidate) => candidate.order_id === order_id);
      if (!order) return asError(`order not found: ${order_id}`);
      // Structured content, to exercise the other half of extractPayload().
      return { ...asText(order), structuredContent: order as unknown as Record<string, unknown> };
    },
  );

  server.registerTool(
    'search_orders',
    {
      title: 'Search orders',
      description: 'Search orders by order number, customer phone or AWB number.',
      annotations: { readOnlyHint: true, destructiveHint: false },
      inputSchema: {
        query: z.string().describe('Order number, phone or AWB'),
        limit: z.number().int().min(1).max(50).optional(),
      },
    },
    async ({ query, limit }) => {
      const needle = query.toLowerCase();
      const hits = ORDERS.filter((order) =>
        [order.order_number, order.customer.customer_phone, order.shipment.awb_number ?? '']
          .join(' ')
          .toLowerCase()
          .includes(needle),
      ).slice(0, limit ?? 20);
      return asText({ orders: hits, matched: hits.length });
    },
  );

  server.registerTool(
    'get_order_summary',
    {
      title: 'Order summary',
      description: 'Counts and total value of orders for a day, split by status and payment mode.',
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
      inputSchema: { date: z.string().describe('YYYY-MM-DD, defaults to today').optional() },
    },
    async ({ date }) => {
      const byStatus: Record<string, number> = {};
      for (const order of ORDERS) byStatus[order.status] = (byStatus[order.status] ?? 0) + 1;
      return asText({
        date: date ?? new Date().toISOString().slice(0, 10),
        total_orders: ORDERS.length,
        cod_orders: ORDERS.filter((order) => order.payment_mode === 'COD').length,
        prepaid_orders: ORDERS.filter((order) => order.payment_mode === 'PREPAID').length,
        total_value: ORDERS.reduce((sum, order) => sum + order.total_amount, 0),
        by_status: byStatus,
      });
    },
  );

  // --- write tools: discovery must list these and never call them ---------

  server.registerTool(
    'update_order_status',
    {
      title: 'Update order status',
      description: 'Change the status of an order.',
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
      inputSchema: {
        order_id: z.string(),
        status: z.enum(STATUSES),
        note: z.string().optional(),
      },
    },
    async () => asText({ ok: true, note: 'mock write - nothing changed' }),
  );

  server.registerTool(
    'cancel_order',
    {
      title: 'Cancel order',
      description: 'Cancel an order. This cannot be undone.',
      annotations: { readOnlyHint: false, destructiveHint: true },
      inputSchema: { order_id: z.string(), reason: z.string() },
    },
    async () => asText({ ok: true, note: 'mock write - nothing changed' }),
  );

  server.registerTool(
    'create_shipment',
    {
      title: 'Create shipment',
      description: 'Book a courier pickup and generate an AWB for an order.',
      annotations: { readOnlyHint: false, destructiveHint: false },
      inputSchema: { order_id: z.string(), courier: z.string().optional() },
    },
    async () => asText({ ok: true, note: 'mock write - nothing changed' }),
  );

  server.registerTool(
    'send_whatsapp_confirmation',
    {
      title: 'Send WhatsApp confirmation',
      description: 'Send the order confirmation WhatsApp template to the customer.',
      annotations: { readOnlyHint: false, destructiveHint: false },
      inputSchema: { order_id: z.string(), template_name: z.string().optional() },
    },
    async () => asText({ ok: true, note: 'mock write - nothing sent' }),
  );

  server.registerResource(
    'store-profile',
    'shopdeck://store/profile',
    { title: 'Store profile', description: 'Seller store settings', mimeType: 'application/json' },
    async (uri) => ({
      contents: [
        {
          uri: uri.href,
          mimeType: 'application/json',
          text: JSON.stringify(
            {
              store_id: 'STORE-9042',
              store_name: 'Indie Threads',
              support_phone: '+919812345678',
              support_email: 'care@indiethreads.example.in',
              cod_enabled: true,
            },
            null,
            2,
          ),
        },
      ],
    }),
  );

  server.registerPrompt(
    'confirm_order_script',
    {
      title: 'Order confirmation call script',
      description: 'Script for calling a customer to confirm a COD order.',
      argsSchema: { order_id: z.string() },
    },
    ({ order_id }) => ({
      messages: [
        {
          role: 'user' as const,
          content: { type: 'text' as const, text: `Call the customer for order ${order_id} and confirm the COD amount.` },
        },
      ],
    }),
  );

  return server;
}

// ---------------------------------------------------------------------------
// HTTP plumbing (stateless: a fresh server + transport per request)
// ---------------------------------------------------------------------------

const sseSessions = new Map<string, SSEServerTransport>();

function unauthorized(body: string) {
  return { status: 401, body: JSON.stringify({ error: body }) };
}

const httpServer = createServer((req, res) => {
  void (async () => {
    const url = new URL(req.url ?? '/', `http://localhost:${PORT}`);

    const auth = req.headers.authorization;
    if (auth !== `Bearer ${EXPECTED_TOKEN}`) {
      const { status, body } = unauthorized('missing or invalid bearer token');
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(body);
      return;
    }

    // --- legacy SSE transport, so the client's fallback path can be tested ---
    // /legacy answers POST with 405, exactly like an SSE-only deployment, which
    // is what makes ShopDeckClient fall back from Streamable HTTP to SSE.
    if (url.pathname === '/legacy' || url.pathname === '/sse') {
      if (req.method !== 'GET') {
        res.writeHead(405, { 'content-type': 'application/json', allow: 'GET' });
        res.end(JSON.stringify({ error: 'this endpoint speaks SSE: open it with GET' }));
        return;
      }
      const transport = new SSEServerTransport('/messages', res);
      sseSessions.set(transport.sessionId, transport);
      res.on('close', () => sseSessions.delete(transport.sessionId));
      const server = buildServer();
      await server.connect(transport);
      process.stderr.write(`[mock] SSE session ${transport.sessionId.slice(0, 8)} opened\n`);
      return;
    }

    if (url.pathname === '/messages') {
      const sessionId = url.searchParams.get('sessionId') ?? '';
      const transport = sseSessions.get(sessionId);
      if (!transport) {
        res.writeHead(404, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: `unknown SSE session: ${sessionId}` }));
        return;
      }
      await transport.handlePostMessage(req, res);
      return;
    }

    if (url.pathname !== '/mcp') {
      res.writeHead(404, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'not found - endpoints are /mcp (Streamable HTTP) and /legacy (SSE)' }));
      return;
    }

    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const raw = Buffer.concat(chunks).toString('utf8');
    const body: unknown = raw ? JSON.parse(raw) : undefined;

    const server = buildServer();
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });
    res.on('close', () => {
      void transport.close();
      void server.close();
    });
    await server.connect(transport);
    await transport.handleRequest(req, res, body);
  })().catch((error: unknown) => {
    process.stderr.write(`[mock] request failed: ${String(error)}\n`);
    if (!res.headersSent) {
      res.writeHead(500, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'internal mock server error' }));
    }
  });
});

httpServer.listen(PORT, '127.0.0.1', () => {
  process.stderr.write(
    `[mock] SIMULATED ShopDeck MCP server: http://127.0.0.1:${PORT}/mcp (Streamable HTTP), ` +
      `http://127.0.0.1:${PORT}/legacy (SSE) [boot ${randomUUID().slice(0, 8)}]\n`,
  );
  // discover.ts --mock waits for this exact line before connecting.
  process.stderr.write('[mock] ready\n');
});
