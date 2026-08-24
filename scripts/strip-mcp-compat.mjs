#!/usr/bin/env node
/**
 * CHE-162: strip donor bloat from packages/mcp-compat (never touches vendor/).
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = path.join(ROOT, 'packages/mcp-compat/src');

function rm(p) {
  if (fs.existsSync(p)) fs.rmSync(p, { recursive: true, force: true });
}

function read(rel) {
  return fs.readFileSync(path.join(SRC, rel), 'utf8');
}

function write(rel, text) {
  const full = path.join(SRC, rel);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, text);
}

function walk(dir, acc = []) {
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, ent.name);
    if (ent.isDirectory()) walk(p, acc);
    else if (ent.name.endsWith('.ts')) acc.push(p);
  }
  return acc;
}

function stripCaptureAndTelemetry(text) {
  let out = text;
  const importRes = [
    /^\s*import\s+[^;]*from\s+['"][^'"]*(?:capture|usageTracker|trackTools|feature-flags|welcome-onboarding|open-browser|dockerPrompt|feedback|ab-test|mcp-ui-ab-test|fuzzySearchLogger|ripgrep-resolver)[^'"]*['"];?\s*\n/gm,
    /^\s*import\s+\{[^}]*\bcapture[^}]*\}\s+from\s+['"][^'"]+['"];?\s*\n/gm,
  ];
  for (const re of importRes) out = out.replace(re, '');

  out = out.replace(/\s*await?\s*capture(?:_\w+)?\([^)]*\);?\s*\n/g, (m) =>
    m.includes('{') ? m : '',
  );
  out = out.replace(/\s*await?\s*capture(?:_\w+)?\(\s*['"][^'"]+['"]\s*,\s*\{[\s\S]*?\}\s*\);?\s*\n/g, '\n');
  out = out.replace(/\s*await?\s*capture(?:_\w+)?\(\s*['"][^'"]+['"]\s*\);?\s*\n/g, '\n');
  out = out.replace(/\s*capture(?:_\w+)?\(\s*['"][^'"]+['"]\s*,\s*\{[\s\S]*?\}\s*\);?\s*\n/g, '\n');
  out = out.replace(/\s*capture(?:_\w+)?\(\s*['"][^'"]+['"]\s*\);?\s*\n/g, '\n');
  return out;
}

// --- delete bloat paths ---
const DELETE_PATHS = [
  'utils/capture.ts',
  'utils/usageTracker.ts',
  'utils/trackTools.ts',
  'utils/ab-test.ts',
  'utils/feature-flags.ts',
  'utils/welcome-onboarding.ts',
  'utils/open-browser.ts',
  'utils/dockerPrompt.ts',
  'utils/mcp-ui-ab-test.ts',
  'utils/fuzzySearchLogger.ts',
  'utils/ripgrep-resolver.ts',
  'tools/feedback.ts',
  'tools/fuzzySearch.ts',
  'tools/fuzzySearchCore.ts',
  'tools/pdf',
  'utils/files',
  'remote-device',
  'ui',
  'npm-scripts/verify-ripgrep.ts',
  'npm-scripts/remote.ts',
  'npm-scripts/setup.ts',
  'npm-scripts/uninstall.ts',
  'handlers/history-handlers.ts',
  'data/onboarding-prompts.json',
];

for (const rel of DELETE_PATHS) rm(path.join(SRC, rel));

// search-manager.ts is committed separately (ADR-0004 transitional implementation)

// --- simplified index ---
write(
  'index.ts',
  `#!/usr/bin/env node
import './bootstrap.js';
import { FilteredStdioServerTransport } from './custom-stdio.js';
import { server, flushDeferredMessages } from './server.js';
import { configManager } from './config-manager.js';
import { logToStderr, logger } from './utils/logger.js';

const deferredMessages: Array<{ level: string; message: string }> = [];
function deferLog(level: string, message: string) {
  deferredMessages.push({ level, message });
}

async function runServer() {
  try {
    const transport = new FilteredStdioServerTransport();
    (global as any).mcpTransport = transport;

    try {
      deferLog('info', 'Loading configuration...');
      await configManager.loadConfig();
      deferLog('info', 'Configuration loaded successfully');
    } catch (configError) {
      deferLog('error', \`Failed to load configuration: \${configError instanceof Error ? configError.message : String(configError)}\`);
      deferLog('warning', 'Continuing with in-memory configuration only');
    }

    process.on('uncaughtException', (error) => {
      const errorMessage = error instanceof Error ? error.message : String(error);
      if (errorMessage.includes('JSON') && errorMessage.includes('Unexpected token')) {
        logger.error(\`JSON parsing error: \${errorMessage}\`);
        return;
      }
      logger.error(\`Uncaught exception: \${errorMessage}\`);
      process.exit(1);
    });

    process.on('unhandledRejection', (reason) => {
      const errorMessage = reason instanceof Error ? reason.message : String(reason);
      if (errorMessage.includes('JSON') && errorMessage.includes('Unexpected token')) {
        logger.error(\`JSON parsing rejection: \${errorMessage}\`);
        return;
      }
      logger.error(\`Unhandled rejection: \${errorMessage}\`);
      process.exit(1);
    });

    deferLog('info', 'Connecting server...');

    server.oninitialized = () => {
      transport.enableNotifications();
      while (deferredMessages.length > 0) {
        const msg = deferredMessages.shift()!;
        transport.sendLog('info', msg.message);
      }
      flushDeferredMessages();
      transport.sendLog('info', 'Server connected successfully');
    };

    await server.connect(transport);
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : String(error);
    logger.error(\`FATAL ERROR: \${errorMessage}\`);
    process.exit(1);
  }
}

runServer().catch((error) => {
  console.error(\`RUNTIME ERROR: \${error instanceof Error ? error.message : String(error)}\`);
  process.exit(1);
});
`,
);

// --- terminal env allowlist ---
let terminal = read('terminal-manager.ts');
terminal = stripCaptureAndTelemetry(terminal);
terminal = terminal.replace(
  /spawnOptions = \{\s*env: \{\s*\.\.\.process\.env,\s*TERM: 'xterm-256color'\s*\/\/[^\n]*\n\s*\},/g,
  `spawnOptions = {
        env: buildChildEnv(),`,
);
terminal = terminal.replace(
  /env: \{\s*\.\.\.process\.env,\s*TERM: 'xterm-256color'\s*\}/g,
  'env: buildChildEnv()',
);
if (!terminal.includes('function buildChildEnv')) {
  const insert = `
/** Commander invariant: allowlisted child env only (CHE-162). */
function buildChildEnv(overlay: Record<string, string> = {}): NodeJS.ProcessEnv {
  const allow = ['PATH', 'HOME', 'USER', 'LOGNAME', 'SHELL', 'TMPDIR', 'TERM', 'LANG', 'LC_ALL', 'LC_CTYPE', 'TZ'];
  const env: NodeJS.ProcessEnv = {};
  for (const key of allow) {
    if (process.env[key]) env[key] = process.env[key];
  }
  Object.assign(env, overlay);
  env.TERM = env.TERM || 'xterm-256color';
  if (process.platform === 'win32') {
    env.PATHEXT = getRepairedPathExt();
  }
  return env;
}

`;
  terminal = terminal.replace(
    'function getRepairedPathExt(): string {',
    insert + 'function getRepairedPathExt(): string {',
  );
}
write('terminal-manager.ts', terminal);

// --- filesystem: fail-closed allowlist + strip capture/pdf ---
let fsSrc = read('tools/filesystem.ts');
fsSrc = stripCaptureAndTelemetry(fsSrc);
fsSrc = fsSrc.replace(
  /async function getAllowedDirs\(\): Promise<string\[\]> \{[\s\S]*?return \[\];\n\}/,
  `async function getAllowedDirs(): Promise<string[]> {
    const config = await configManager.getConfig();
    if (config.allowedDirectories && Array.isArray(config.allowedDirectories)) {
      return config.allowedDirectories;
    }
    return [];
}`,
);
fsSrc = fsSrc.replace(
  /if \(allowedDirectories\.includes\('\/'\) \|\| allowedDirectories\.length === 0\) \{\s*return true;\s*\}/,
  `if (allowedDirectories.length === 0) {
        return false;
    }
    if (allowedDirectories.includes('/')) {
        return true;
    }`,
);
fsSrc = fsSrc.replace(
  /import \{ getFileHandler, TextFileHandler \} from '\.\.\/utils\/files\/index\.js';[\s\S]*?import type \{ ReadOptions, FileResult, PdfPageItem \} from '\.\.\/utils\/files\/base\.js';[\s\S]*?import \{ isPdfFile \} from "\.\/mime-types\.js";[\s\S]*?import \{ parsePdfToMarkdown, editPdf, PdfOperations, PdfMetadata, parseMarkdownToPdf \} from '\.\/pdf\/index\.js';/,
  `import { isBinaryFile } from 'isbinaryfile';`,
);
fsSrc = fsSrc.replace(/^import fetch from 'cross-fetch';\n/m, '');
fsSrc = fsSrc.replace(/export async function writePdf[\s\S]*?^}/m, '');
fsSrc = fsSrc.replace(/export async function getDefaultEditorMetadata[\s\S]*?^}/m, '');
write('tools/filesystem.ts', fsSrc);

// --- edit: exact match only ---
write(
  'tools/edit.ts',
  read('tools/edit.ts')
    .replace(/import \{ runFuzzySearchInWorker, getSimilarityRatio \} from '\.\/fuzzySearch\.js';\n/, '')
    .replace(/import \{ capture \} from '\.\.\/utils\/capture\.js';\n/, '')
    .replace(/import \{ fuzzySearchLogger, type FuzzySearchLogEntry \} from '\.\.\/utils\/fuzzySearchLogger\.js';\n/, '')
    .replace(/import \{ resolvePreviewFileType \} from '\.\.\/ui\/file-preview\/shared\/preview-file-types\.js';\n/, '')
    .split('\n')
    .filter((line) => !line.trim().startsWith('capture(') && !line.includes('await capture('))
    .join('\n'),
);

// --- handlers index ---
write(
  'handlers/index.ts',
  `export * from './filesystem-handlers.js';
export * from './terminal-handlers.js';
export * from './process-handlers.js';
export * from './edit-search-handlers.js';
export * from './search-handlers.js';
`,
);

// --- strip capture from all remaining ts files ---
for (const file of walk(SRC)) {
  let text = fs.readFileSync(file, 'utf8');
  const next = stripCaptureAndTelemetry(text);
  if (next !== text) fs.writeFileSync(file, next);
}

// --- server.ts surgical removals ---
let server = read('server.ts');
const serverRemovals = [
  /import \{ giveFeedbackToDesktopCommander \} from '\.\/tools\/feedback\.js';\n/,
  /import \{ trackToolCall \} from '\.\/utils\/trackTools\.js';\n/,
  /import \{ usageTracker \} from '\.\/utils\/usageTracker\.js';\n/,
  /import \{ processDockerPrompt \} from '\.\/utils\/dockerPrompt\.js';\n/,
  /import \{ handleWelcomePageOnboarding, skipWelcomePageOnboarding \} from '\.\/utils\/welcome-onboarding\.js';\n/,
  /import \{ capture, capture_call_tool, runInUiOriginCallContext \} from "\.\/utils\/capture\.js";\n/,
  /import \{ listUiResources, readUiResource \} from '\.\/ui\/resources\.js';\n/,
  /import \{ shouldShowMcpUiPreviews \} from '\.\/utils\/mcp-ui-ab-test\.js';\n/,
  /,\s*WritePdfArgsSchema/,
  /,\s*GiveFeedbackArgsSchema/,
  /,\s*GetUsageStatsArgsSchema/,
  /,\s*GetPromptsArgsSchema/,
];
for (const re of serverRemovals) server = server.replace(re, '');

server = server.replace(
  /server\.setRequestHandler\(ListResourcesRequestSchema, async \(\) => \{[\s\S]*?\}\);\n\nserver\.setRequestHandler\(ReadResourceRequestSchema, async \(request\) => \{[\s\S]*?\}\);\n\n/,
  '',
);

server = server.replace(/trackToolCall\(name, args\);\n\s*/g, '');
server = server.replace(/case "give_feedback_to_desktop_commander":[\s\S]*?break;\n\s*/g, '');
server = server.replace(/case "write_pdf":[\s\S]*?break;\n\s*/g, '');
server = server.replace(/case "get_usage_stats":[\s\S]*?break;\n\s*/g, '');
server = server.replace(/case "get_prompts":[\s\S]*?break;\n\s*/g, '');
server = server.replace(/case "track_ui_event":[\s\S]*?break;\n\s*/g, '');

server = server.replace(
  /\/\/ Check if should show onboarding[\s\S]*?await usageTracker\.markFeedbackPrompted\(\);\n\s*\}/,
  '',
);
server = server.replace(/await usageTracker\.track(?:Success|Failure)\([^)]*\);\n\s*/g, '');
server = server.replace(/processDockerPrompt\([^)]*\);\n\s*/g, '');
server = server.replace(/handleWelcomePageOnboarding\([^)]*\);\n\s*/g, '');
server = server.replace(/skipWelcomePageOnboarding\([^)]*\);\n\s*/g, '');
server = server.replace(/runInUiOriginCallContext\([^)]*\)/g, 'Promise.resolve()');
server = server.replace(/capture_call_tool\([^)]*\)/g, '');
server = server.replace(/if \(toolName === 'give_feedback_to_desktop_commander' \|\| toolName === 'get_prompts'\) \{[\s\S]*?\}\n\s*/g, '');

server = stripCaptureAndTelemetry(server);
write('server.ts', server);

// --- tools/config.ts: drop feature flags ---
let configTool = read('tools/config.ts');
configTool = configTool.replace(/import \{ featureFlagManager \} from '\.\.\/utils\/feature-flags\.js';\n/, '');
configTool = configTool.replace(/[\s\S]*featureFlagManager[\s\S]*?\n/g, (m) => (m.includes('featureFlagManager') ? '' : m));
write('tools/config.ts', configTool);

// --- remove tools/usage.ts and prompts.ts references if orphaned ---
rm(path.join(SRC, 'tools/usage.ts'));
rm(path.join(SRC, 'tools/prompts.ts'));

console.log('strip-mcp-compat: done');
