# Deploying ChefGroep Commander Gateway on Google Cloud Run (`gcloud`)

This runbook documents the **fail-closed, source-aligned contract** for running the stateless `chefgroep-commander` Streamable HTTP MCP gateway on Google Cloud Run behind Google's managed HTTPS ingress.

> A declarative manifest or validated command is not proof of a live deployment. Record project, region, service URL, image digest, and authenticated MCP canary results separately after deployment.

## Security & Bind Contract

- By default, `commander-gateway` refuses `0.0.0.0` (ADR-0006).
- On Cloud Run, set `COMMANDER_MANAGED_CONTAINER_BIND=1`. The CLI then binds `0.0.0.0` on `COMMANDER_PORT` (falling back to Cloud Run's injected `PORT`, then `18791`).
- **Fail-closed authentication**: `COMMANDER_MANAGED_CONTAINER_BIND=1` is classified as a remote bind and **refuses to listen** (`REMOTE_BIND_AUTH_REQUIRED`) unless either:
  - `COMMANDER_BEARER_TOKEN_FILE` points to a non-empty mounted Secret Manager volume (e.g. `/run/secrets/commander-bearer/token`), **or**
  - OAuth 2.1 (`COMMANDER_OAUTH_AUTHORIZATION_SERVER` + JWKS/introspection) is configured.
- Never place tokens in container environment variables, YAML specs, or git.
- Keep `COMMANDER_APP_UI=1` enabled to serve MCP Apps (`ui://commander/workspace-v1.html` and `ui://commander/devices-v1.html`) with strict CSP for Google Gemini WebApp, Antigravity (AGY), Claude, and ChatGPT.

## Validated 4-Step `gcloud` Deployment Workflow

Replace `<PROJECT_ID>`, `<REGION>` (e.g. `europe-west4`), `<SERVICE_ACCOUNT>`, and `<IMAGE_DIGEST>` with your real values. Ensure the Cloud Run Admin API (`run.googleapis.com`) and Secret Manager API (`secretmanager.googleapis.com`) are explicitly approved and enabled in `<PROJECT_ID>`.

### Step 1: Leaf-Level Syntax Validation

```bash
gcloud help run services replace
gcloud help run deploy
```

### Step 2: Prepare Manifest & Verify Parameters

Copy `deploy/gcp/cloud-run-service.yaml` to a working file and replace the placeholders:

- `COMMANDER_RUN_SERVICE_ACCOUNT` → dedicated least-privilege service account with `roles/secretmanager.secretAccessor` on `commander-gateway-bearer` only
- `REGION-docker.pkg.dev/PROJECT_ID/commander/chefgroep-commander:IMMUTABLE_TAG` → pinned Artifact Registry image digest (`@sha256:...`)
- Optionally add `COMMANDER_OAUTH_AUTHORIZATION_SERVER`, `COMMANDER_OAUTH_RESOURCE`, `COMMANDER_OAUTH_JWKS_URL`, and `COMMANDER_ALLOWED_ORIGINS` (comma-separated bare HTTPS origins).

### Step 3: Mandatory Dry-Run Validation

Always validate the manifest against Cloud Run before applying:

```bash
gcloud run services replace /path/to/rendered-cloud-run-service.yaml \
  --project=<PROJECT_ID> \
  --region=<REGION> \
  --dry-run \
  --quiet
```

### Step 4: Apply & Verify

After the dry-run passes and deployment is explicitly authorized:

```bash
gcloud run services replace /path/to/rendered-cloud-run-service.yaml \
  --project=<PROJECT_ID> \
  --region=<REGION> \
  --quiet
```

Verify the deployed service URL (with data reduction):

```bash
gcloud run services list \
  --project=<PROJECT_ID> \
  --region=<REGION> \
  --filter="metadata.name:chefgroep-commander-gateway" \
  --limit=1 \
  --format="json(metadata.name,status.url,status.latestReadyRevisionName)" \
  --quiet
```

## Connecting Gemini WebApp & Antigravity (AGY)

1. Point your MCP client at `https://<CLOUD_RUN_URL>/mcp`.
2. Generate a credential-free Antigravity / Gemini / ChatGPT / Codex plugin bundle:

```bash
node scripts/package-chatgpt-plugin.mjs \
  --mcp-url https://<CLOUD_RUN_URL>/mcp \
  --out ~/.gemini/config/plugins/chefgroep-commander
```

3. Run the protocol canary against the authenticated endpoint (reading the token from `COMMANDER_MCP_TOKEN`, never CLI args):

```bash
node scripts/chatgpt-app-canary.mjs \
  --url https://<CLOUD_RUN_URL>/mcp \
  --device-id cloud-run-gateway \
  --root /tmp/commander-workspace \
  --out /tmp/cloud-run-canary.json
```
