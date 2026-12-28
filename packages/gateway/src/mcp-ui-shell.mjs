import { readFileSync } from 'node:fs';

const BASE_CSS = readFileSync(new URL('../ui/shell.css', import.meta.url), 'utf8').trim();
const BRIDGE_JS = readFileSync(new URL('../ui/bridge.js', import.meta.url), 'utf8').trim();

function escapeHtml(text) {
  return String(text)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function extractTag(fragment, tag) {
  const open = `<${tag}>`;
  const close = `</${tag}>`;
  const start = fragment.indexOf(open);
  if (start < 0) return { content: '', rest: fragment };
  const end = fragment.indexOf(close, start + open.length);
  if (end < 0) {
    throw new Error(`Malformed MCP UI fragment: missing closing </${tag}>`);
  }
  const content = fragment.slice(start + open.length, end).trim();
  const rest = `${fragment.slice(0, start)}${fragment.slice(end + close.length)}`.trim();
  return { content, rest };
}

export function assembleMcpUiDocument({
  title,
  heading = title,
  initialStatus,
  viewCss = '',
  mainContent = '',
  viewScript = '',
}) {
  const combinedCss = viewCss ? `${BASE_CSS}\n${viewCss}` : BASE_CSS;
  const combinedScript = viewScript ? `${BRIDGE_JS}\n${viewScript}` : BRIDGE_JS;
  return [
    '<!doctype html>',
    '<html lang="en">',
    '  <head>',
    '    <meta charset="utf-8" />',
    '    <meta name="viewport" content="width=device-width,initial-scale=1" />',
    `    <title>${escapeHtml(title)}</title>`,
    '    <style>',
    combinedCss,
    '    </style>',
    '  </head>',
    '  <body>',
    '    <header>',
    `      <h1>${escapeHtml(heading)}</h1>`,
    '      <button id="refresh" type="button" disabled>Refresh</button>',
    '    </header>',
    '    <main>',
    `      <p id="status" role="status" aria-live="polite">${escapeHtml(initialStatus)}</p>`,
    mainContent,
    '    </main>',
    '    <script>',
    '      (() => {',
    combinedScript,
    '      })();',
    '    </script>',
    '  </body>',
    '</html>',
    '',
  ].join('\n');
}

export function assembleMcpUiView({ fragmentUrl, title, heading = title, initialStatus }) {
  const raw = readFileSync(fragmentUrl, 'utf8');
  const { content: viewCss, rest: afterStyle } = extractTag(raw, 'style');
  const { content: viewScript, rest: mainContent } = extractTag(afterStyle, 'script');
  return assembleMcpUiDocument({
    title,
    heading,
    initialStatus,
    viewCss,
    mainContent,
    viewScript,
  });
}
