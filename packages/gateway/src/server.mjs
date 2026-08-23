import http from 'node:http';
import crypto from 'node:crypto';
import { requireDeviceAddress, boundWindow } from './address.mjs';
import { runCommand } from './exec.mjs';

const PROTOCOL_VERSION = '2025-06-18';
const MAX_BODY = 1_000_000;
const CHATGPT_ORIGINS = ['https://chatgpt.com', 'https://chat.openai.com'];

function isLoopback(host) {
  return host === '127.0.0.1' || host === '::1' || host === 'localhost';
}

function jsonRpcResult(id, result) {
  return { jsonrpc: '2.0', id, result };
}

function jsonRpcError(id, code, message, data) {
  const err = { jsonrpc: '2.0', id, error: { code, message } };
  if (data !== undefined) err.error.data = data;
  return err;
}

function corsHeaders(origin) {
  const allow = CHATGPT_ORIGINS.includes(origin) ? origin : CHATGPT_ORIGINS[0];
  return {
    'Access-Control-Allow-Origin': allow,
    'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
    'Access-Control-Allow-Headers':
      'Content-Type, Accept, Mcp-Session-Id, MCP-Protocol-Version, Authorization',
    'Access-Control-Expose-Headers': 'Mcp-Session-Id, MCP-Protocol-Version',
  };
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_BODY) {
        reject(Object.assign(new Error('body too large'), { statusCode: 413 }));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function toolsList() {
  return {
    tools: [
      {
        name: 'machine.run',
        description:
          'Run a command on an explicit Commander device. Requires device_id. Returns a structured envelope (not raw terminal dump). PID is not a route key.',
        inputSchema: {
          type: 'object',
          properties: {
            device_id: { type: 'string' },
            session_id: { type: 'string' },
            command: { type: 'string' },
            timeout_ms: { type: 'number' },
          },
          required: ['device_id', 'command'],
        },
      },
    ],
  };
}

export function createGateway(options) {
  const deviceId = options.deviceId;
  const cwd = options.cwd;
  const host = options.host || '127.0.0.1';
  if (!deviceId) throw new Error('createGateway requires deviceId');
  if (!isLoopback(host)) {
    throw new Error(`gateway bind refused: ${host} is not loopback (ADR-0006)`);
  }

  const mcpSessions = new Map();
  let nextJob = 1;

  async function handleRpc(msg, session) {
    const { id, method, params } = msg;
    if (method === 'initialize') {
      return jsonRpcResult(id, {
        protocolVersion: PROTOCOL_VERSION,
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: 'chefgroep-commander-gateway', version: '0.0.0' },
        instructions:
          'ChefGroep Commander. Pass device_id on every machine.run. ChatGPT uses this Streamable HTTP endpoint; stdio is local-only.',
      });
    }
    if (method === 'notifications/initialized' || method === 'initialized') {
      return { notification: true };
    }
    if (method === 'ping') {
      return jsonRpcResult(id, {});
    }
    if (method === 'tools/list') {
      return jsonRpcResult(id, toolsList());
    }
    if (method === 'tools/call') {
      const name = params?.name;
      const args = params?.arguments || {};
      if (name !== 'machine.run') {
        return jsonRpcError(id, -32601, `Unknown tool: ${name}`);
      }
      let addr;
      try {
        addr = requireDeviceAddress(args);
      } catch (err) {
        return jsonRpcError(id, -32602, err.message, { code: err.code });
      }
      if (addr.device_id !== deviceId) {
        return jsonRpcError(id, -32001, `unknown device_id: ${addr.device_id}`, {
          code: 'UNKNOWN_DEVICE',
        });
      }
      const command = typeof args.command === 'string' ? args.command : '';
      if (!command) {
        return jsonRpcError(id, -32602, 'command is required');
      }
      const jobId = String(nextJob++);
      const exec = await runCommand({
        command,
        cwd,
        timeoutMs: Number(args.timeout_ms) > 0 ? Number(args.timeout_ms) : 10_000,
      });
      const stdout = boundWindow(exec.stdout);
      const stderr = boundWindow(exec.stderr);
      const envelope = {
        status: exec.status,
        exit_code: exec.exit_code,
        stdout: stdout.text,
        stderr: stderr.text,
        stdout_cursor: stdout.cursor,
        stderr_cursor: stderr.cursor,
        stdout_truncated: stdout.truncated,
        stderr_truncated: stderr.truncated,
        duration_ms: exec.duration_ms,
        cwd: exec.cwd,
        device_id: addr.device_id,
        session_id: addr.session_id,
        job_id: jobId,
        pid: exec.pid,
        files_changed: [],
        snapshot_id: null,
        audit_id: null,
        mcp_session_id: session,
      };
      return jsonRpcResult(id, {
        content: [{ type: 'text', text: JSON.stringify(envelope) }],
        structuredContent: envelope,
        isError: exec.status !== 'exited' || exec.exit_code !== 0,
      });
    }
    if (id === undefined) return { notification: true };
    return jsonRpcError(id, -32601, `Method not found: ${method}`);
  }

  const server = http.createServer(async (req, res) => {
    const origin = req.headers.origin || '';
    const headers = {
      ...corsHeaders(origin),
      'MCP-Protocol-Version': PROTOCOL_VERSION,
    };
    const url = new URL(req.url || '/', `http://${host}`);

    if (req.method === 'OPTIONS') {
      res.writeHead(204, headers);
      res.end();
      return;
    }

    if (url.pathname !== '/mcp') {
      res.writeHead(404, { ...headers, 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'not found' }));
      return;
    }

    if (req.method === 'GET') {
      res.writeHead(200, { ...headers, 'Content-Type': 'text/event-stream' });
      res.end(': connected\n\n');
      return;
    }

    if (req.method === 'DELETE') {
      const sid = req.headers['mcp-session-id'];
      if (sid) mcpSessions.delete(String(sid));
      res.writeHead(204, headers);
      res.end();
      return;
    }

    if (req.method !== 'POST') {
      res.writeHead(405, headers);
      res.end();
      return;
    }

    let raw;
    try {
      raw = await readBody(req);
    } catch (err) {
      res.writeHead(err.statusCode || 400, headers);
      res.end();
      return;
    }

    let msg;
    try {
      msg = JSON.parse(raw || '{}');
    } catch {
      res.writeHead(400, { ...headers, 'Content-Type': 'application/json' });
      res.end(JSON.stringify(jsonRpcError(null, -32700, 'Parse error')));
      return;
    }

    const isInitialize = msg.method === 'initialize';
    const sessionHeader = req.headers['mcp-session-id'];
    let sessionId = sessionHeader ? String(sessionHeader) : null;

    if (!isInitialize) {
      if (!sessionId || !mcpSessions.has(sessionId)) {
        const status = sessionId ? 404 : 400;
        res.writeHead(status, { ...headers, 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: sessionId ? 'unknown session' : 'missing Mcp-Session-Id' }));
        return;
      }
    } else {
      sessionId = crypto.randomUUID();
      mcpSessions.set(sessionId, { created: Date.now() });
    }

    let body;
    try {
      body = await handleRpc(msg, sessionId);
    } catch (err) {
      body = jsonRpcError(msg.id ?? null, -32603, err.message);
    }

    if (body?.notification) {
      res.writeHead(202, { ...headers, 'Mcp-Session-Id': sessionId });
      res.end();
      return;
    }

    res.writeHead(200, {
      ...headers,
      'Content-Type': 'application/json',
      'Mcp-Session-Id': sessionId,
    });
    res.end(JSON.stringify(body));
  });

  return {
    server,
    deviceId,
    listen() {
      return new Promise((resolve) => {
        server.listen(0, host, () => {
          const addr = server.address();
          resolve({ host: addr.address, port: addr.port, url: `http://${addr.address}:${addr.port}/mcp` });
        });
      });
    },
    close() {
      return new Promise((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      });
    },
  };
}
