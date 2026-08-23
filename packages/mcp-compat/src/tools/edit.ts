import { readFileInternal, validatePath, writeFile } from './filesystem.js';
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
      return createErrorResponse(`Expected ${expected} occurrence(s) but found ${count}`);
    }
    const next = parts.join(parsed.new_string);
    await writeFile(validatedPath, next, 'rewrite');
    const resolved = resolveAbsolutePath(parsed.file_path);
    return {
      content: [{
        type: 'text',
        text: `Successfully replaced ${expected} occurrence(s) in ${parsed.file_path}`,
      }],
    };
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : String(error);
    return createErrorResponse(errorMessage);
  }
}
