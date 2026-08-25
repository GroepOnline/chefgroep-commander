const AGENT_TYPES = ['cursor', 'codex', 'cline'];

export { AGENT_TYPES };

export class UnsupportedAgentError extends Error {
  constructor(agentType) {
    super(`unsupported Commander agent type: ${String(agentType)}`);
    this.name = 'UnsupportedAgentError';
  }
}

function requiredText(value, name) {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new TypeError(`${name} must be a non-empty string`);
  }
  return value.trim();
}

export function isAgentType(value) {
  return AGENT_TYPES.includes(value);
}

export function buildAgentInvocation({ agentType, prompt, cwd, binaries = {} }) {
  const taskPrompt = requiredText(prompt, 'prompt');
  const workdir = requiredText(cwd, 'cwd');

  if (!isAgentType(agentType)) throw new UnsupportedAgentError(agentType);

  if (agentType === 'cursor') {
    return {
      executable: binaries.cursor || 'cursor-agent',
      args: [
        '-p',
        '--force',
        '--trust',
        '--workspace',
        workdir,
        '--output-format',
        'text',
        taskPrompt,
      ],
    };
  }

  if (agentType === 'codex') {
    return {
      executable: binaries.codex || 'codex',
      args: [
        'exec',
        '--skip-git-repo-check',
        '--dangerously-bypass-approvals-and-sandbox',
        '-C',
        workdir,
        taskPrompt,
      ],
    };
  }

  return {
    executable: binaries.cline || 'cline',
    args: ['-c', workdir, '--auto-approve', 'true', taskPrompt],
  };
}
