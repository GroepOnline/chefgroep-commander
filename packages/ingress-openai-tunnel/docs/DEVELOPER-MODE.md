# ChatGPT Developer Mode canary

This is the live proof for the optional OpenAI Secure MCP Tunnel ingress. It
does not replace the loopback protocol tests and it is not public plugin
submission evidence.

## Boundaries

- Keep `commanderd` private. ChatGPT reaches only the existing
  `commander-gateway` through Secure MCP Tunnel.
- Never commit a tunnel id, OpenAI API key, gateway bearer, or ChatGPT
  workspace identifier.
- Use an exact supported `tunnel-client` fleet pin. Commander currently pins
  `v0.0.14`; do not switch fleet installation to `latest`.
- Developer-mode tunnel testing and public plugin publication are separate.
  Publication requires a stable public HTTPS endpoint ending in `/mcp`.
- The current tunnel adapter is workspace-trusted ingress, not per-user OAuth.
  Configure the ChatGPT developer connection as **No Authentication** until the
  gateway has an explicit MCP OAuth 2.1 boundary.

## 1. Prove Commander locally first

Start the normal first-party gateway on loopback. Do not start the OpenAI
adapter yet and do not touch vendor Desktop Commander.

**Choose the actual app-enabled gateway, not merely any MCP listener.** One host
can run a headless first-party gateway and a separate bearer-protected MCP App
gateway on different loopback ports. An HTTP 200 from `initialize` on the
headless listener is insufficient: the listener used by the tunnel must pass
the canary's resource, UI metadata, and workspace-inspection checks. Inspect
the gateway service's local configuration rather than assuming the installer
default of `127.0.0.1:18791` is the app-enabled listener. Keep both listeners
loopback-only.

Run the focused repository gates:

```bash
npm run test:ingress
npm run test:app
node scripts/check-openai-tunnel-client-lock.mjs
```

For a real local gateway, prove the app resource and an explicit device:

```bash
COMMANDER_MCP_TOKEN="$(cat /path/to/gateway-bearer)" \
  node scripts/chatgpt-app-canary.mjs \
  --url http://127.0.0.1:18791/mcp \
  --device-id DEVICE_ID \
  --root /absolute/workspace/root \
  --out /tmp/commander-chatgpt-local-canary.json
```

The evidence must say `result: pass` and
`chatgpt_attachment_verified: false`. Local protocol success is deliberately
not treated as ChatGPT attachment proof.

## 2. Create and associate the Secure MCP Tunnel

In the OpenAI Platform organization that owns this development integration:

1. Create the tunnel with a key that has **Tunnels: Read + Manage**.
2. Associate the tunnel with the ChatGPT workspace in which Developer Mode is
   enabled. Platform organization membership alone is not sufficient.
3. Create a runtime key restricted to **Tunnels: Read + Use**.
4. Record the returned `tunnel_id` outside Git.

The host running the adapter needs outbound HTTPS to `api.openai.com:443`
and must reach the **verified** app-enabled loopback MCP URL. The default
`http://127.0.0.1:18791/mcp` is not necessarily the right listener.

If tunnel creation returns
`403 tunnel_principal_association_unverified`, the Platform organization and
ChatGPT workspace cannot be automatically linked. Request a reviewed
association override from OpenAI Support (retain the request ID outside Git).
Creating a tunnel with only the Platform organization is useful for
transport-only testing, but **does not satisfy the ChatGPT workspace
attachment gate**. Do not commandeer an existing tunnel without first
verifying that no other app or client depends on it.

## 3. Install the pinned runtime without starting it

On the approved Linux ingress host:

```bash
bash deploy/linux/install-openai-ingress.sh --apply
```

Before starting the service, confirm that the **installed**
`~/.local/share/chefgroep-commander/current` release contains the tested
ingress adapter. Running this installer from a development checkout does
*not* deploy that checkout's Commander source; the shipped systemd unit
executes the installed `current` release.

Write the tunnel id, **one** restricted runtime key, and gateway authorization
header to the three pre-created mode-0600 secret files named by
`~/.config/chefgroep-commander/ingress-openai.json`. The bearer file must
contain the **complete Authorization header value** (`Bearer <token>`),
not the raw gateway token. If the selected loopback gateway intentionally has
no bearer, set `secrets.gateway_bearer_file` to `null` in the private adapter
config instead of filling the placeholder with a dummy value. Prefer the
bearer-protected app-enabled gateway when available.

Set `mcp_url` in that private config to the **same** loopback MCP URL that
passed the app canary; never expose either local gateway to the public
internet. Check that every referenced secret file contains exactly one value
and is owned by the ingress service user with mode 0600.

Then explicitly enable only the optional ingress unit:

```bash
systemctl --user enable --now chefgroep-commander-ingress-openai.service
systemctl --user status chefgroep-commander-ingress-openai.service
```

Do not restart vendor Desktop Commander. If the adapter fails, Commander
`/healthz` must remain healthy and rollback is only:

```bash
systemctl --user disable --now chefgroep-commander-ingress-openai.service
```

## 4. Attach ChatGPT Developer Mode

In ChatGPT Web:

1. Open **Settings -> Security and login** and enable **Developer mode**.
2. Open **Plugins**, choose the plus button, and create a developer connection.
3. Select **Tunnel**, then select or paste the associated `tunnel_id`.
4. Use **No Authentication** for this current bearer-wrapped Commander path.
5. Review discovered tools and metadata before saving.
6. Start a new conversation with the connection enabled.

If the tunnel is not listed, verify workspace association first, then the
creator's **Tunnels: Read + Use** permission and the running tunnel client.

## 5. Evaluation set

Record the selected tool, arguments, result, confirmation behavior, and errors
for every prompt. Re-run the same set after tool/schema/annotation changes.

Use at least these cases:

- Direct read: "Inspect the git workspace on device DEVICE_ID at ROOT."
- Indirect read: "What branch and dirty state is that Commander workspace in?"
- Follow-up: "Refresh that same workspace state." It must reuse the prior
  device/root rather than inventing another target.
- Explicit bounded write: choose one non-destructive Commander mutation allowed
  by policy and verify ChatGPT approval plus Commander-side authorization.
- Missing device: ask for a machine action without `device_id`; it must fail
  closed rather than route implicitly.
- Unknown device: use a fake id; it must return a useful bounded error.
- Negative selection: ask an unrelated factual question; Commander should not
  be selected merely because it is enabled.
- Unsupported action: request a capability outside the advertised catalog; no
  invented tool call is acceptable.

For the MCP App surface also verify that the workspace inspector exposes
`text/html;profile=mcp-app`, renders without console errors, refreshes through
the host bridge, and preserves the model-readable structured result.

## Completion evidence

The live canary is complete only when all of the following are recorded
together: Commander commit SHA, tunnel-client version, ChatGPT workspace,
tunnel id (identifier only, never the key), discovered tool list, evaluation
results, and rollback check. A passing repository suite by itself is not
evidence that ChatGPT attached successfully.

For public distribution, stop using this tunnel as the submission endpoint and
deploy the separately authenticated stable HTTPS `/mcp` edge before packaging
and submission.
