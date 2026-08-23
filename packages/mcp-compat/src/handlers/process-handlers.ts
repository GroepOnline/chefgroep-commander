import { 
    listProcesses,
    killProcess
} from '../tools/process.js';

import { 
    KillProcessArgsSchema
} from '../tools/schemas.js';

import { ServerResult } from '../types.js';
import { pickAddress } from '../../../jobs/src/index.js';

/**
 * Handle list_processes command
 */
export async function handleListProcesses(): Promise<ServerResult> {
    return listProcesses();
}

/**
 * Handle kill_process command
 */
export async function handleKillProcess(args: unknown): Promise<ServerResult> {
    const address = pickAddress(args);
    if (typeof (args as { pid?: number })?.pid === 'number' || !address.job_id) {
        KillProcessArgsSchema.parse(args);
    }
    return killProcess(args);
}
