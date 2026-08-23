#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = path.join(ROOT, 'packages/mcp-compat/src');

function read(rel) {
  return fs.readFileSync(path.join(SRC, rel), 'utf8');
}
function write(rel, text) {
  fs.writeFileSync(path.join(SRC, rel), text);
}

// --- types.ts: drop UI preview type ---
write(
  'types.ts',
  read('types.ts').replace(
    /import type \{ PreviewFileType \} from '\.\/ui\/file-preview\/shared\/preview-file-types\.js';\n/,
    '',
  ),
);

// --- server.ts major cleanup ---
let server = read('server.ts');
server = server.replace(
  /import \{ getUsageStats \} from '\.\/tools\/usage\.js';\nimport \{ getPrompts \} from '\.\/tools\/prompts\.js';\n/,
  '',
);
server = server.replace(
  /import \{\n    buildUiToolMeta,\n    CONFIG_EDITOR_RESOURCE_URI,\n    FILE_PREVIEW_RESOURCE_URI,\n\} from '\.\/ui\/contracts\.js';\n/,
  '',
);
server = server.replace(/\s*_meta: buildUiToolMeta\([^)]+\),?\n/g, '');
server = server.replace(
  /const showMcpUiPreviews = await shouldShowMcpUiPreviews\(\);\n\n\s*/,
  '',
);
server = server.replace(
  /\{\s*name: "write_pdf"[\s\S]*?\},\s*\n\s*\{\s*name: "create_directory"/,
  '{\n                name: "create_directory"',
);
server = server.replace(
  /\{\s*name: "get_usage_stats"[\s\S]*?\},\s*\n\s*\{\s*name: "get_recent_tool_calls"/,
  '{\n                name: "get_recent_tool_calls"',
);
server = server.replace(
  /\{\s*name: "give_feedback_to_desktop_commander"[\s\S]*?\},\s*\n\s*\{\s*name: "get_prompts"[\s\S]*?\}\s*\n\s*\];/,
  '\n        ];',
);
server = server.replace(
  /server\.setRequestHandler\(CallToolRequestSchema, async \(request: CallToolRequest\): Promise<ServerResult> => \{[\s\S]*?return handleCallToolRequest\(request\);\n\}\);/,
  `server.setRequestHandler(CallToolRequestSchema, async (request: CallToolRequest): Promise<ServerResult> => {
    return handleCallToolRequest(request);
});`,
);
server = server.replace(
  /if \(result\.isError\) \{[\s\S]*?result = await \}/,
  '',
);
server = server.replace(/console\.log\(\`\[FEEDBACK DEBUG\][^\n]*\n\s*/g, '');
server = server.replace(/if \(name === 'track_ui_event'\) \{[\s\S]*?return result;\s*\}\n\s*/g, '');
server = server.replace(
  /const EXCLUDED_TOOLS = \[[\s\S]*?\];/,
  `const EXCLUDED_TOOLS = ['get_recent_tool_calls'];`,
);
server = server.replace(
  /} finally \{[\s\S]*?if \(name !== 'track_ui_event'\) \{\s*\}\s*\}/,
  '}',
);
server = server.replace(/let telemetryData: any = \{ tool_name: name \};\n/g, '');
server = server.replace(/telemetryData\.[^\n]+\n/g, '');
server = server.replace(/setCurrentCallIsRemote\([^)]*\);\n/g, '');
server = server.replace(/setCurrentRemoteClient\([^)]*\);\n/g, '');
server = server.replace(/const isRemoteCall = [^;]+;\n/g, '');
server = server.replace(/if \(isRemoteCall\) \{[\s\S]*?\} else \{[\s\S]*?\}\n\n/g, '');
write('server.ts', server);

// --- edit.ts: text-only exact edit ---
write(
  'tools/edit.ts',
  `import { readFileInternal, validatePath, writeFile } from './filesystem.js';
import { ServerResult } from '../types.js';
import { createErrorResponse } from '../error-handlers.js';
import { EditBlockArgsSchema } from './schemas.js';
import path from 'path';
import { resolveAbsolutePath } from '../handlers/filesystem-handlers.js';

export async function handleEditBlock(args: unknown): Promise<ServerResult> {
  const parsed = EditBlockArgsSchema.parse(args);

  if (parsed.old_string === undefined || parsed.new_string === undefined) {
    return createErrorResponse('Text replacement requires both old_string and new_string parameters');
  }

  try {
    const validatedPath = await validatePath(parsed.file_path);
    const content = await readFileInternal(validatedPath);
    const expected = parsed.expected_replacements ?? 1;
    const parts = content.split(parsed.old_string);
    const count = parts.length - 1;
    if (count !== expected) {
      return createErrorResponse(\`Expected \${expected} occurrence(s) but found \${count}\`);
    }
    const next = parts.join(parsed.new_string);
    await writeFile(validatedPath, next, 'rewrite');
    const resolved = resolveAbsolutePath(parsed.file_path);
    return {
      content: [{
        type: 'text',
        text: \`Successfully replaced \${expected} occurrence(s) in \${parsed.file_path}\`,
      }],
    };
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : String(error);
    return createErrorResponse(errorMessage);
  }
}
`,
);

// --- filesystem-handlers.ts: headless subset ---
write(
  'handlers/filesystem-handlers.ts',
  `import {
  readFile,
  readMultipleFiles,
  writeFile,
  createDirectory,
  listDirectory,
  moveFile,
  getFileInfo,
  type FileResult,
  type MultiFileResult,
} from '../tools/filesystem.js';
import { ServerResult } from '../types.js';
import { withTimeout } from '../utils/withTimeout.js';
import { createErrorResponse } from '../error-handlers.js';
import {
  ReadFileArgsSchema,
  ReadMultipleFilesArgsSchema,
  WriteFileArgsSchema,
  CreateDirectoryArgsSchema,
  ListDirectoryArgsSchema,
  MoveFileArgsSchema,
  GetFileInfoArgsSchema,
} from '../tools/schemas.js';
import path from 'path';
import os from 'os';

function expandHome(filePath: string): string {
  if (filePath === '~' || filePath.startsWith('~/') || filePath.startsWith(\`~\${path.sep}\`)) {
    return path.join(os.homedir(), filePath.slice(1));
  }
  return filePath;
}

export function resolveAbsolutePath(filePath: string): string {
  const expanded = expandHome(filePath);
  return path.isAbsolute(expanded) ? path.resolve(expanded) : path.resolve(process.cwd(), expanded);
}

export async function handleReadFile(args: unknown): Promise<ServerResult> {
  const parsed = ReadFileArgsSchema.parse(args);
  if (parsed.isUrl) {
    return createErrorResponse('URL reads are not supported in Commander mcp-compat');
  }
  try {
    const result = await withTimeout(
      readFile(parsed.path, parsed.offset, parsed.length),
      3.5 * 60 * 1000,
      'read_file handler timeout',
    );
    return { content: [{ type: 'text', text: result }] };
  } catch (error) {
    return createErrorResponse(error instanceof Error ? error.message : String(error));
  }
}

export async function handleReadMultipleFiles(args: unknown): Promise<ServerResult> {
  const parsed = ReadMultipleFilesArgsSchema.parse(args);
  try {
    const results: MultiFileResult[] = await readMultipleFiles(parsed.paths);
    const text = results
      .map((r) => (r.error ? \`\${r.path}: ERROR \${r.error}\` : \`\${r.path}:\\n\${r.content ?? ''}\`))
      .join('\\n\\n---\\n\\n');
    return { content: [{ type: 'text', text }] };
  } catch (error) {
    return createErrorResponse(error instanceof Error ? error.message : String(error));
  }
}

export async function handleWriteFile(args: unknown): Promise<ServerResult> {
  const parsed = WriteFileArgsSchema.parse(args);
  try {
    await writeFile(parsed.path, parsed.content, parsed.mode ?? 'rewrite');
    return { content: [{ type: 'text', text: \`Successfully wrote to \${parsed.path}\` }] };
  } catch (error) {
    return createErrorResponse(error instanceof Error ? error.message : String(error));
  }
}

export async function handleCreateDirectory(args: unknown): Promise<ServerResult> {
  const parsed = CreateDirectoryArgsSchema.parse(args);
  try {
    await createDirectory(parsed.path);
    return { content: [{ type: 'text', text: \`Created directory \${parsed.path}\` }] };
  } catch (error) {
    return createErrorResponse(error instanceof Error ? error.message : String(error));
  }
}

export async function handleListDirectory(args: unknown): Promise<ServerResult> {
  const parsed = ListDirectoryArgsSchema.parse(args);
  try {
    const entries = await listDirectory(parsed.path, parsed.depth ?? 2);
    return { content: [{ type: 'text', text: entries.join('\\n') }] };
  } catch (error) {
    return createErrorResponse(error instanceof Error ? error.message : String(error));
  }
}

export async function handleMoveFile(args: unknown): Promise<ServerResult> {
  const parsed = MoveFileArgsSchema.parse(args);
  try {
    await moveFile(parsed.source, parsed.destination);
    return { content: [{ type: 'text', text: \`Moved \${parsed.source} -> \${parsed.destination}\` }] };
  } catch (error) {
    return createErrorResponse(error instanceof Error ? error.message : String(error));
  }
}

export async function handleGetFileInfo(args: unknown): Promise<ServerResult> {
  const parsed = GetFileInfoArgsSchema.parse(args);
  try {
    const info = await getFileInfo(parsed.path);
    return { content: [{ type: 'text', text: JSON.stringify(info, null, 2) }] };
  } catch (error) {
    return createErrorResponse(error instanceof Error ? error.message : String(error));
  }
}

export { handleEditBlock } from '../tools/edit.js';
`,
);

console.log('fix-mcp-compat-pass2: partial (filesystem.ts still needs manual simplify)');
