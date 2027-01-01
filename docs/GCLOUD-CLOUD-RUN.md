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

### Step 2: Render Manifest from `release-image.json` & Verify Parameters

Use the repo-owned helper `scripts/rollout-release.mjs` to render `deploy/gcp/cloud-run-service.yaml` from the published `release-image.json` digest (`@sha256:...`), replace `COMMANDER_RUN_SERVICE_ACCOUNT`, and verify that all four `COMMANDER_OAUTH_*` JWKS variables (`COMMANDER_OAUTH_RESOURCE`, `COMMANDER_OAUTH_AUTHORIZATION_SERVER`, `COMMANDER_OAUTH_PLANE`, `COMMANDER_OAUTH_JWKS_URL`) are configured:

```bash
node scripts/rollout-release.mjs \
  --target cloud-run \
  --release-image /path/to/release-image.json \
  --service-account <SERVICE_ACCOUNT> \
  --out /path/to/rendered-cloud-run-service.yaml \
  --render-only
```

Pass `--image-repo REGION-docker.pkg.dev/PROJECT_ID/commander/chefgroep-commander` when deploying from an Artifact Registry mirror while keeping the immutable `@sha256:...` digest from `release-image.json`.

- `COMMANDER_RUN_SERVICE_ACCOUNT` → dedicated least-privilege service account with `roles/secretmanager.secretAccessor` on `commander-gateway-bearer` only
- `REGION-docker.pkg.dev/PROJECT_ID/commander/chefgroep-commander:IMMUTABLE_TAG` → pinned image digest (`@sha256:...`) from `release-image.json`
- Verify `COMMANDER_OAUTH_RESOURCE`, `COMMANDER_OAUTH_AUTHORIZATION_SERVER`, `COMMANDER_OAUTH_PLANE`, and `COMMANDER_OAUTH_JWKS_URL` remain set (and optionally `COMMANDER_ALLOWED_ORIGINS` as comma-separated bare HTTPS origins).

### Step 3: Mandatory Dry-Run Validation

Always validate the manifest against Cloud Run before applying (either directly or via `scripts/rollout-release.mjs` without `--apply`):

```bash
node scripts/rollout-release.mjs \
  --target cloud-run \
  --release-image /path/to/release-image.json \
  --service-account <SERVICE_ACCOUNT> \
  --project <PROJECT_ID> \
  --region <REGION>
```

Equivalent direct `gcloud` command:

```bash
gcloud run services replace /path/to/rendered-cloud-run-service.yaml \
  --project=<PROJECT_ID> \
  --region=<REGION> \
  --dry-run \
  --quiet
```

### Step 4: Apply & Mandatory Post-Rollout Live Smoke Gate

After the dry-run passes and deployment is explicitly authorized, run `scripts/rollout-release.mjs --apply`. It runs `--dry-run`, applies the rendered manifest, and **mandatorily** executes `scripts/ci/verify-public-mcp.mjs --internal-read-discovery` before reporting success:

```bash
node scripts/rollout-release.mjs \
  --target cloud-run \
  --release-image /path/to/release-image.json \
  --service-account <SERVICE_ACCOUNT> \
  --project <PROJECT_ID> \
  --region <REGION> \
  --apply
```

Verify the deployed service URL and record the active revision (with data reduction):

```bash
gcloud run services list \
  --project=<PROJECT_ID> \
  --region=<REGION> \
  --filter="metadata.name:chefgroep-commander-gateway" \
  --limit=1 \
  --format="json(metadata.name,status.url,status.latestReadyRevisionName)" \
  --quiet
```

Finally, dispatch `.github/workflows/live-mcp-smoke.yml` to record a green live smoke receipt before closing the release:

```bash
gh workflow run live-mcp-smoke.yml --repo GroepOnline/chefgroep-commander --ref main
```

### Rollback Procedure

If `verify-public-mcp.mjs --internal-read-discovery` or `.github/workflows/live-mcp-smoke.yml` fails after rollout, shift 100% of traffic back to the previously known-good revision (or re-apply the prior `release-image.json` digest with `scripts/rollout-release.mjs --apply`):

```bash
gcloud run services update-traffic chefgroep-commander-gateway \
  --to-revisions=<PREVIOUS_READY_REVISION>=100 \
  --project=<PROJECT_ID> \
  --region=<REGION> \
  --quiet

npm run verify:remote-mcp -- --internal-read-discovery
```

## Automated Release Rollout & Post-Deploy Smoke Gate

`.github/workflows/deploy-cloud-run.yml` automates Steps 2–4 and post-deploy verification for any verified `v<semver>` release published by `.github/workflows/release-artifact.yml` on `main` (via `workflow_dispatch` or reusable `workflow_call` with an explicit `release_tag`).

### Required `production` Environment Variables

Configure the following non-secret variables on the GitHub `production` environment (using Workload Identity Federation—never static JSON keys):

- `GCP_WORKLOAD_IDENTITY_PROVIDER`: full WIF provider resource name (`projects/.../locations/global/workloadIdentityPools/.../providers/...`)
- `GCP_DEPLOYER_SERVICE_ACCOUNT`: least-privilege deployer service account (`roles/run.developer`, `roles/artifactregistry.writer`, and `roles/iam.serviceAccountUser` on the runtime service account)
- `GCP_PROJECT_ID`: target Google Cloud project ID
- `GCP_REGION`: target Cloud Run / Artifact Registry region (e.g. `europe-west4`)
- `GCP_ARTIFACT_REGISTRY_REPO`: Artifact Registry repository name (e.g. `commander`)
- `GCP_CLOUD_RUN_SERVICE_ACCOUNT`: runtime service account substituted for `COMMANDER_RUN_SERVICE_ACCOUNT` (`roles/secretmanager.secretAccessor` on `commander-gateway-bearer` only)

### Rollout & Automatic Rollback Contract

1. Resolves the published `release-image.json` receipt from the verified bot release (preview builds without a published release are skipped before entering `production`).
2. Syncs the exact immutable multi-platform digest (`@sha256:...`) from GHCR to Artifact Registry via SHA-pinned `crane` without rebuilding the container.
3. Renders `deploy/gcp/cloud-run-service.yaml` via `scripts/ci/cloud-run-rollout.mjs render-manifest`, preserving all four `COMMANDER_OAUTH_*` JWKS variables and the Secret Manager volume mount.
4. Captures the currently serving revision, validates with `gcloud run services replace --dry-run`, applies `gcloud run services replace`, and runs `node scripts/ci/verify-public-mcp.mjs --internal-read-discovery` (covering OAuth discovery, `/.well-known/mcp/server-card.json` OAuth 2.1 metadata, anonymous 401 challenges, and multi-origin CORS).
5. If the smoke gate fails, `scripts/ci/cloud-run-rollout.mjs rollout` shifts 100% traffic back to the prior ready revision via `gcloud run services update-traffic`, verifies traffic restoration, uploads `cloud-run-rollout-receipt.json`, and fails the job.

### Rolling Out `v0.3.11`

After merging to `main` and confirming the `production` environment variables above:

1. Create and push annotated tag `v0.3.11` on the merged `main` commit.
2. Dispatch `.github/workflows/release-artifact.yml` from `main` with `release_tag=v0.3.11`.
3. Once `release-artifact.yml` publishes `v0.3.11`, dispatch `.github/workflows/deploy-cloud-run.yml` from `main` with `release_tag=v0.3.11` (or invoke it via `workflow_call`) to roll out the pinned digest and verify `https://commander.chefgroep.online/mcp`.

## Verify the intended remote MCP ingress

A Cloud Run service URL is not the public MCP resource unless its exact URL was
admitted by the issuer. The sample manifest mounts a static bearer; that alone
does not configure OAuth discovery or human consent.

For the existing internal Commander app, keep its identity and configured URL.
After the route owner has admitted the release and the stable hostname, run the
credential-free preflight from the matching Commander checkout:

```bash
npm run verify:remote-mcp -- --internal-read-discovery
```

This checks `https://commander.chefgroep.online/mcp` against
`https://auth.chefgroep.online`; it does not contact a substituted Cloud Run
hostname. It verifies OAuth 2.1 protected-resource discovery, SEP-2127 server-card
OAuth 2.1 metadata at `/.well-known/mcp/server-card.json`, anonymous 401 Bearer
challenges, and multi-client CORS preflight (`Vary: Origin`), not consent or a device
operation. For the actual client, use the redirect shown by the existing app,
grant only `commander:read`, perform one authorized read, revoke the grant, and
verify the next read is denied. Record the service revision/image digest and
that client outcome separately. Do not register a second app or repoint dev.

For a **different, separately admitted** gateway, the generic command below
checks its own exact HTTPS resource and advertised read/execute metadata. It
does not establish that the internal app or a Gemini client is connected.

```bash
npm run verify:remote-mcp -- https://<ADMITTED_GATEWAY_HOST>/mcp
```

If you need a separate, local Gemini/Antigravity client bundle for that
admitted gateway, the existing packager remains available:

```bash
node scripts/package-chatgpt-plugin.mjs \
  --mcp-url https://<ADMITTED_GATEWAY_HOST>/mcp \
  --out ~/.gemini/config/plugins/chefgroep-commander
```

Packaging does not register a client, publish the app, or verify a connection.

Do not pass either external URL to `scripts/chatgpt-app-canary.mjs`: its
protocol client is deliberately limited to loopback HTTP. Use that canary
against a local fixture only; it is not a remote browser acceptance test.
