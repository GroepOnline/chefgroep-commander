import {
  readFile,
  readMultipleFiles,
  writeFile,
  peekMutationFlags,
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
import { wrapFileWrite } from '../protocol-adapter.js';

function expandHome(filePath: string): string {
  if (filePath === '~' || filePath.startsWith('~/') || filePath.startsWith(`~${path.sep}`)) {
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
      .map((r) => (r.error ? `${r.path}: ERROR ${r.error}` : `${r.path}:\n${r.content ?? ''}`))
      .join('\n\n---\n\n');
    return { content: [{ type: 'text', text }] };
  } catch (error) {
    return createErrorResponse(error instanceof Error ? error.message : String(error));
  }
}

export async function handleWriteFile(args: unknown): Promise<ServerResult> {
  const parsed = WriteFileArgsSchema.parse(args);
  try {
    const flags = peekMutationFlags(args);
    const mutation = await writeFile(parsed.path, parsed.content, parsed.mode ?? 'rewrite', flags);
    const text = mutation.dryRun
      ? (mutation.diff || `Dry-run write to ${parsed.path}`)
      : `Successfully wrote to ${parsed.path}`;
    return wrapFileWrite({
      path: parsed.path,
      mode: parsed.mode ?? 'rewrite',
      snapshot_id: mutation.snapshot_id,
      hash: mutation.hash,
      files_changed: mutation.files_changed,
      text,
    });
  } catch (error) {
    return createErrorResponse(error instanceof Error ? error.message : String(error));
  }
}

export async function handleCreateDirectory(args: unknown): Promise<ServerResult> {
  const parsed = CreateDirectoryArgsSchema.parse(args);
  try {
    await createDirectory(parsed.path);
    return { content: [{ type: 'text', text: `Created directory ${parsed.path}` }] };
  } catch (error) {
    return createErrorResponse(error instanceof Error ? error.message : String(error));
  }
}

export async function handleListDirectory(args: unknown): Promise<ServerResult> {
  const parsed = ListDirectoryArgsSchema.parse(args);
  try {
    const entries = await listDirectory(parsed.path, parsed.depth ?? 2);
    return { content: [{ type: 'text', text: entries.join('\n') }] };
  } catch (error) {
    return createErrorResponse(error instanceof Error ? error.message : String(error));
  }
}

export async function handleMoveFile(args: unknown): Promise<ServerResult> {
  const parsed = MoveFileArgsSchema.parse(args);
  try {
    await moveFile(parsed.source, parsed.destination);
    return { content: [{ type: 'text', text: `Moved ${parsed.source} -> ${parsed.destination}` }] };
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
