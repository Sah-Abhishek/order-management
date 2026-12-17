/**
 * Renders discovery/REPORT.md into a self-contained HTML page you can open in a
 * browser, with the saved samples linked from an index.
 *
 *   npm run report          # render and print the file:// URL
 *   npm run report -- --serve   # also serve it on http://127.0.0.1:4173
 *
 * This is a viewer for the Phase 1 output, not the Phase 2 dashboard.
 */
import { readdir, readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, join, resolve } from 'node:path';
import process from 'node:process';
import { marked } from 'marked';

const OUT_DIR = process.env['DISCOVERY_DIR'] ?? 'discovery';
const PORT = Number(process.env['REPORT_PORT'] ?? 4173);

const STYLE = `
  :root {
    color-scheme: light dark;
    --bg: #ffffff; --fg: #1a1d21; --muted: #5c6370; --line: #e3e6ea;
    --accent: #1f6feb; --code-bg: #f5f7f9; --warn-bg: #fff8e6; --warn-line: #e6a700;
  }
  @media (prefers-color-scheme: dark) {
    :root {
      --bg: #0f1216; --fg: #e6e9ee; --muted: #9aa3af; --line: #262b33;
      --accent: #5b9dff; --code-bg: #161a20; --warn-bg: #2a2310; --warn-line: #b88700;
    }
  }
  * { box-sizing: border-box; }
  body {
    margin: 0; background: var(--bg); color: var(--fg);
    font: 16px/1.65 ui-sans-serif, -apple-system, "Segoe UI", Roboto, sans-serif;
  }
  .wrap { max-width: 68rem; margin: 0 auto; padding: 2.5rem 1.5rem 6rem; }
  h1 { font-size: 2rem; letter-spacing: -0.02em; margin: 0 0 .5rem; }
  h2 {
    font-size: 1.3rem; margin: 2.75rem 0 .75rem;
    padding-top: 1.25rem; border-top: 1px solid var(--line);
  }
  h3 { font-size: 1.05rem; margin: 1.75rem 0 .5rem; }
  a { color: var(--accent); }
  table { border-collapse: collapse; width: 100%; margin: 1rem 0; font-size: .9rem; display: block; overflow-x: auto; }
  th, td { border: 1px solid var(--line); padding: .45rem .7rem; text-align: left; vertical-align: top; }
  th { background: var(--code-bg); font-weight: 600; white-space: nowrap; }
  code { background: var(--code-bg); padding: .12em .4em; border-radius: 4px; font-size: .875em; }
  pre { background: var(--code-bg); padding: 1rem; border-radius: 8px; overflow-x: auto; border: 1px solid var(--line); }
  pre code { background: none; padding: 0; }
  blockquote {
    margin: 1.5rem 0; padding: 1rem 1.25rem; background: var(--warn-bg);
    border-left: 4px solid var(--warn-line); border-radius: 0 8px 8px 0;
  }
  blockquote h2 { border: 0; padding: 0; margin: 0 0 .5rem; font-size: 1.1rem; }
  details { margin: .75rem 0; border: 1px solid var(--line); border-radius: 8px; padding: .6rem .9rem; }
  summary { cursor: pointer; color: var(--muted); font-size: .9rem; }
  .meta { color: var(--muted); font-size: .9rem; margin-bottom: 2rem; }
  .files { display: flex; flex-wrap: wrap; gap: .5rem; margin: 1rem 0 0; padding: 0; list-style: none; }
  .files a {
    display: inline-block; padding: .35rem .7rem; border: 1px solid var(--line);
    border-radius: 999px; text-decoration: none; font-size: .85rem; background: var(--code-bg);
  }
`;

function page(title: string, body: string, extra = ''): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
<style>${STYLE}</style>
</head>
<body><div class="wrap">${extra}${body}</div></body>
</html>
`;
}

async function render(): Promise<string[]> {
  const written: string[] = [];
  const reportPath = join(OUT_DIR, 'REPORT.md');

  let markdown: string;
  try {
    markdown = await readFile(reportPath, 'utf8');
  } catch {
    throw new Error(
      `${reportPath} does not exist yet.\n` +
        '  Run discovery first:  npm run discover        (live)\n' +
        '                        npm run discover:mock   (local fake)',
    );
  }

  const samples = (await readdir(join(OUT_DIR, 'samples')).catch(() => [])).filter(
    (name) => extname(name) === '.json',
  );
  const links = samples
    .map((name) => `<li><a href="samples/${name}">${name}</a></li>`)
    .join('');

  const html = page(
    'ShopDeck MCP discovery report',
    await marked.parse(markdown),
    links
      ? `<p class="meta">Saved samples (raw JSON, PII masked):</p><ul class="files">${links}</ul>`
      : '',
  );

  const htmlPath = join(OUT_DIR, 'index.html');
  await writeFile(htmlPath, html, 'utf8');
  written.push(htmlPath);
  return written;
}

async function serve(): Promise<void> {
  const root = resolve(OUT_DIR);
  const types: Record<string, string> = {
    '.html': 'text/html; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.md': 'text/plain; charset=utf-8',
  };

  const server = createServer((req, res) => {
    void (async () => {
      const requested = decodeURIComponent((req.url ?? '/').split('?')[0] ?? '/');
      const relative = requested === '/' ? 'index.html' : requested.replace(/^\/+/, '');
      const target = resolve(root, relative);
      // Never serve outside the discovery directory.
      if (!target.startsWith(root)) {
        res.writeHead(403).end('forbidden');
        return;
      }
      try {
        const body = await readFile(target);
        res.writeHead(200, { 'content-type': types[extname(target)] ?? 'application/octet-stream' });
        res.end(body);
      } catch {
        res.writeHead(404, { 'content-type': 'text/plain' }).end(`not found: ${relative}`);
      }
    })();
  });

  await new Promise<void>((ready) => server.listen(PORT, '127.0.0.1', ready));
  process.stdout.write(
    `\nServing ${root}\n  →  http://127.0.0.1:${PORT}\n\nPress Ctrl+C to stop.\n`,
  );
}

async function main(): Promise<void> {
  const written = await render();
  for (const file of written) {
    process.stdout.write(`Wrote ${file}\n  →  file://${resolve(file)}\n`);
  }
  if (process.argv.includes('--serve')) await serve();
}

main().catch((error: unknown) => {
  process.stderr.write(`\n${error instanceof Error ? error.message : String(error)}\n\n`);
  process.exit(1);
});
