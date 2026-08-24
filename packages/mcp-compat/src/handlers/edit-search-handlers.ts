import {
    EditBlockArgsSchema
} from '../tools/schemas.js';

import { handleEditBlock } from '../tools/edit.js';

import { ServerResult } from '../types.js';

/**
 * Handle edit_block. CHE-165: protocol wrapping (snapshot_id / files_changed) happens in tools/edit.ts.
 */
export { handleEditBlock };