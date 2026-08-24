import { 
    startProcess, 
    readProcessOutput, 
    interactWithProcess,
    forceTerminate, 
    listSessions 
} from '../tools/improved-process-tools.js';

import { 
    StartProcessArgsSchema,
    ReadProcessOutputArgsSchema,
    InteractWithProcessArgsSchema,
    ForceTerminateArgsSchema,
    ListSessionsArgsSchema
} from '../tools/schemas.js';

import { ServerResult } from '../types.js';
import { wrapStartProcess } from '../protocol-adapter.js';
import { createRunResult, formatAddress } from '../../../protocol/src/index.js';
import { pickAddress } from '../../../jobs/src/index.js';

/**
 * Handle start_process command (improved execute_command)
 */
export async function handleStartProcess(args: unknown): Promise<ServerResult> {
    const parsed = StartProcessArgsSchema.parse(args);
    const raw = await startProcess(args);
    const wrapped = wrapStartProcess(raw, { command: parsed.command, cwd: parsed.cwd });
    const meta = (raw as { _meta?: { job_id?: string; device_id?: string; session_id?: string; pid?: number } })._meta;
    if (meta?.job_id && wrapped.structuredContent) {
        const result = createRunResult({
            ...wrapped.structuredContent,
            device_id: meta.device_id || wrapped.structuredContent.device_id,
            session_id: meta.session_id || wrapped.structuredContent.session_id,
            job_id: meta.job_id,
            pid: meta.pid ?? wrapped.structuredContent.pid,
        });
        return {
            ...wrapped,
            structuredContent: result,
            _meta: {
                ...wrapped._meta,
                address: formatAddress(result),
                pid: result.pid,
            },
        };
    }
    return wrapped;
}

/**
 * Handle read_process_output command (improved read_output)
 */
export async function handleReadProcessOutput(args: unknown): Promise<ServerResult> {
    const address = pickAddress(args);
    if (typeof (args as { pid?: number })?.pid === 'number') {
        ReadProcessOutputArgsSchema.parse(args);
    } else if (!address.job_id) {
        ReadProcessOutputArgsSchema.parse(args);
    }
    return readProcessOutput(args);
}

/**
 * Handle interact_with_process command (improved send_input)
 */
export async function handleInteractWithProcess(args: unknown): Promise<ServerResult> {
    return interactWithProcess(args);
}

/**
 * Handle force_terminate command
 */
export async function handleForceTerminate(args: unknown): Promise<ServerResult> {
    const address = pickAddress(args);
    if (typeof (args as { pid?: number })?.pid === 'number' || !address.job_id) {
        ForceTerminateArgsSchema.parse(args);
    }
    return forceTerminate(args);
}

/**
 * Handle list_sessions command
 */
export async function handleListSessions(): Promise<ServerResult> {
    ListSessionsArgsSchema.parse({});
    return listSessions();
}
