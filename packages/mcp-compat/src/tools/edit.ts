import { editFile, peekMutationFlags, validatePath } from './filesystem.js';
import { ServerResult } from '../types.js';
import { createErrorResponse } from '../error-handlers.js';
import { EditBlockArgsSchema } from './schemas.js';
import { wrapFileEdit } from '../protocol-adapter.js';

export async function handleEditBlock(args: unknown): Promise<ServerResult> {
  const parsed = EditBlockArgsSchema.parse(args);

  if (parsed.old_string === undefined || parsed.new_string === undefined) {
    return createErrorResponse('Text replacement requires both old_string and new_string parameters');
  }

  try {
    await validatePath(parsed.file_path);
    const flags = peekMutationFlags(args);
    const mutation = await editFile(parsed.file_path, parsed.old_string, parsed.new_string, {
      expectedCount: parsed.expected_replacements ?? 1,
      expectedHash: flags.expectedHash,
      dryRun: flags.dryRun,
    });
    const text = mutation.dryRun
      ? (mutation.diff || `Dry-run edit of ${parsed.file_path}`)
      : `Successfully replaced ${mutation.replacements ?? parsed.expected_replacements ?? 1} occurrence(s) in ${parsed.file_path}`;
    return wrapFileEdit({
      path: parsed.file_path,
      snapshot_id: mutation.snapshot_id,
      hash: mutation.hash,
      files_changed: mutation.files_changed,
      text,
    });
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : String(error);
    return createErrorResponse(errorMessage);
  }
}
