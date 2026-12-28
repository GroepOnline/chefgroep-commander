import { assembleMcpUiView } from './mcp-ui-shell.mjs';
import { createOperatorWeb, operatorSnapshot } from './web-app.mjs';

export const WORKSPACE_UI_URI = 'ui://commander/workspace-v1.html';
export const DEVICES_UI_URI = 'ui://commander/devices-v1.html';
export const WORKSPACE_INSPECT_TOOL = 'machine.workspace.inspect';

export function annotateTool(tool) {
  const inventory = tool.name === 'machine.devices';
  const bounded =
    inventory || ['machine.workspace', 'machine.lease', 'machine.screenshot'].includes(tool.name);
  return {
    ...tool,
    annotations: {
      readOnlyHint: inventory,
      destructiveHint: !inventory && !['machine.lease', 'machine.screenshot'].includes(tool.name),
      openWorldHint: !bounded,
      idempotentHint: inventory,
    },
  };
}

export function createAppSurface({ bearerToken, authConfigured = false, domain } = {}) {
  if (!authConfigured && (typeof bearerToken !== 'string' || !bearerToken.trim())) {
    throw new Error('Commander app UI requires gateway bearer authentication');
  }
  let origin;
  if (domain != null && domain !== '') {
    let url;
    try {
      url = new URL(domain);
    } catch {
      throw new Error('Commander app domain must be an HTTPS origin without credentials or a path');
    }
    if (
      url.protocol !== 'https:' ||
      url.username ||
      url.password ||
      url.search ||
      url.hash ||
      url.pathname !== '/'
    ) {
      throw new Error('Commander app domain must be an HTTPS origin without credentials or a path');
    }
    origin = url.origin;
  }
  const html = assembleMcpUiView({
    fragmentUrl: new URL('../ui/workspace.html', import.meta.url),
    title: 'Commander workspace',
    initialStatus: 'Waiting for workspace data…',
  });
  const devicesHtml = assembleMcpUiView({
    fragmentUrl: new URL('../ui/devices.html', import.meta.url),
    title: 'Commander devices',
    initialStatus: 'Waiting for gateway inventory…',
  });
  const resource = {
    uri: WORKSPACE_UI_URI,
    name: 'commander-workspace',
    title: 'Commander workspace',
    description: 'Read-only workspace identity and change state on an explicitly selected device.',
    mimeType: 'text/html;profile=mcp-app',
  };
  const devicesResource = {
    uri: DEVICES_UI_URI,
    name: 'commander-devices',
    title: 'Commander devices',
    description:
      'Read-only fleet device inventory and route eligibility known to this central Commander gateway.',
    mimeType: 'text/html;profile=mcp-app',
  };
  const devicesMeta = {
    ui: { resourceUri: DEVICES_UI_URI, visibility: ['model', 'app'] },
    'ui/resourceUri': DEVICES_UI_URI,
    'com.google.antigravity/ui': {
      entrypoints: [
        { type: 'aux_pane', title: 'Commander Devices' },
        { type: 'global', title: 'Commander Devices' },
      ],
    },
    'openai/toolInvocation/invoking': 'Loading Commander devices',
    'openai/toolInvocation/invoked': 'Commander devices loaded',
  };
  const tool = {
    name: WORKSPACE_INSPECT_TOOL,
    title: 'Inspect Commander workspace',
    description:
      'Use this when the user wants to inspect a git workspace on a known Commander device. Shows its commit, dirty state and fingerprint without claiming a lease or editing files. Supply the explicit device_id and workspace root.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['device_id', 'root'],
      properties: {
        device_id: { type: 'string', minLength: 1 },
        root: { type: 'string', minLength: 1 },
      },
    },
    outputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['device_id', 'workspace'],
      properties: {
        device_id: { type: 'string' },
        workspace: {
          type: 'object',
          additionalProperties: false,
          required: ['workspace_id', 'root', 'head_sha', 'dirty', 'fingerprint'],
          properties: {
            workspace_id: { type: 'string' },
            root: { type: 'string' },
            head_sha: { type: ['string', 'null'] },
            dirty: { type: 'boolean' },
            fingerprint: { type: 'string' },
          },
        },
      },
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      openWorldHint: false,
      idempotentHint: true,
    },
    _meta: {
      ui: { resourceUri: WORKSPACE_UI_URI, visibility: ['model', 'app'] },
      'ui/resourceUri': WORKSPACE_UI_URI,
      'openai/toolInvocation/invoking': 'Inspecting workspace',
      'openai/toolInvocation/invoked': 'Workspace inspected',
    },
  };
  return {
    tool,
    devicesMeta,
    resources: [resource, devicesResource],
    read(uri) {
      if (uri === WORKSPACE_UI_URI) {
        return {
          contents: [
            {
              ...resource,
              text: html,
              _meta: {
                ui: {
                  prefersBorder: true,
                  csp: { connectDomains: [], resourceDomains: [] },
                  ...(origin ? { domain: origin } : {}),
                },
                'openai/widgetDescription':
                  'Commander workspace identity and change state. Refresh is read-only and requires the same device and workspace.',
              },
            },
          ],
        };
      }
      if (uri === DEVICES_UI_URI) {
        return {
          contents: [
            {
              ...devicesResource,
              text: devicesHtml,
              _meta: {
                ui: {
                  prefersBorder: false,
                  csp: { connectDomains: [], resourceDomains: [] },
                  ...(origin ? { domain: origin } : {}),
                },
                'openai/widgetDescription':
                  'Read-only Commander device inventory and route eligibility. Refresh reads gateway inventory without probing hosts.',
              },
            },
          ],
        };
      }
      return null;
    },
  };
}

export function validateInspectArguments(args) {
  return Boolean(
    args &&
    typeof args === 'object' &&
    !Array.isArray(args) &&
    Object.keys(args).every((key) => ['device_id', 'root'].includes(key)) &&
    typeof args.device_id === 'string' &&
    args.device_id.trim() &&
    typeof args.root === 'string' &&
    args.root.trim()
  );
}

export { createOperatorWeb, operatorSnapshot };

export function workspaceView(workspace, deviceId) {
  if (
    !workspace ||
    typeof workspace !== 'object' ||
    typeof workspace.workspace_id !== 'string' ||
    !/^ws_[0-9a-f]{32}$/.test(workspace.workspace_id) ||
    typeof workspace.root !== 'string' ||
    !workspace.root ||
    typeof workspace.dirty !== 'boolean' ||
    (workspace.head_sha !== null &&
      (typeof workspace.head_sha !== 'string' || !/^[0-9a-f]{40}$/.test(workspace.head_sha))) ||
    typeof workspace.fingerprint !== 'string' ||
    !/^[0-9a-f]{64}$/.test(workspace.fingerprint)
  )
    return null;
  const { workspace_id, root, head_sha, dirty, fingerprint } = workspace;
  return { device_id: deviceId, workspace: { workspace_id, root, head_sha, dirty, fingerprint } };
}
