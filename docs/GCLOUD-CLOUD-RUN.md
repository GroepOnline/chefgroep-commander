# Commander Gateway on Google Cloud Run

[The Cloud Run manifest](../deploy/gcp/cloud-run-service.yaml) is an isolated
deployment reference, not evidence of a running service. It uses the verified
[release OCI image](CONTAINERS.md), not the development container or an enrolled
device. Cloud Run supports Linux x86_64; confirm `linux/amd64` in the release index.
Use an approved project, region and disposable workspace.

## Bind, identity and state

- The gateway defaults to loopback elsewhere. On managed Cloud Run,
  `COMMANDER_MANAGED_CONTAINER_BIND=1` permits the container to listen on the
  configured port (`COMMANDER_PORT`, then injected `PORT`, then 18791).
  The managed bind refuses to listen without a configured auth path.
- Choose either a non-empty Secret Manager token mounted at
  `COMMANDER_BEARER_TOKEN_FILE` for a service-to-service pilot, or validated
  OAuth configuration for per-user MCP access. Review issuer, resource, JWKS
  or introspection and allowed scopes. Do not put credential values in YAML,
  client ZIPs, command-line arguments or chat.
- Cloud Run ingress, Cloud Run invoker IAM and Commander auth are distinct
  layers. The template's `ingress: all` and mounted bearer are examples to review,
  not permission to grant anonymous invocation. Choose the least permissive
  ingress/IAM combination the approved client can actually use. A service
  bearer is not evidence of per-user OAuth.
- The gateway is not the owner of durable device process state, but legacy
  MCP session IDs are held in process memory. Request routing, restart and
  scale events can lose a session. [Cloud Run session affinity](https://docs.cloud.google.com/run/docs/configuring/session-affinity)
  is best-effort, not correctness or durability. The template permits multiple
  instances. For a bounded pilot render a single-instance maximum, verify
  reconnect/reinitialize across replacement, and do not claim HA or endorse
  scaling the legacy route before a multi-instance acceptance run.
- Cloud Run's local filesystem, including `/tmp`, is ephemeral. Check that
  `COMMANDER_CWD` actually exists and is writable by the image's non-root
  account for the intended disposable test. Do not claim persistent workspace,
  job or fleet state from that directory.

## Prepare and validate the rendered service

1. Use a dedicated service account and minimum IAM. For mounted credentials,
   scope Secret Manager access to the approved secret and pin an explicit
   secret version instead of the template's `latest`. Keep reader identity, OAuth
   policy and image pull authorization separate.
2. Set the image to the verified Artifact Registry reference by `@sha256:…`.
   Check its recorded source identity and attestations against the approved
   release, not merely the image name.
3. Verify project, service, region, invoker, ingress, scale, rollback revision
   and previous digest with the authorized owner. Run the Cloud Run validation
   command for the rendered file. Dry-run is not approval or deployment.

With `RENDERED_MANIFEST`, `PROJECT_ID`, and `REGION` set to the verified values:

```bash
gcloud run services replace "$RENDERED_MANIFEST" \
  --project="$PROJECT_ID" --region="$REGION" --dry-run
```

Apply the same reviewed manifest without `--dry-run` only under explicit
deployment authorization for that target. Read back the active revision,
its digest and the access policy before starting acceptance. Keep the old
revision/digest and rollback procedure available.

## Acceptance from the intended client

1. Record the exact service URL, authorized ingress/IAM route, active revision,
   source SHA and image digest. A health response is only a health check.
2. For the public-facing OAuth protocol contract **on an approved test route**,
   the repository's `scripts/ci/verify-public-mcp.mjs` can verify discovery
   and, with the authorized test credential file, tool listing. It does not
   prove your actual client consent, transport selection, device authorization
   or UI widget. For routes with an additional Cloud Run invoker boundary,
   validate that boundary separately rather than changing IAM for the probe.

   Set `COMMANDER_MCP_URL` to the approved full HTTPS MCP URL. For discovery
   and authenticated tool listing, set `COMMANDER_MCP_TOKEN_FILE` to a private
   file containing a short-lived test credential with only the required scopes:

   ```bash
   node scripts/ci/verify-public-mcp.mjs "$COMMANDER_MCP_URL" \
     --token-file "$COMMANDER_MCP_TOKEN_FILE"
   ```

   Omit `--token-file` and its value for discovery-only verification.
3. Test authenticated read-only tool discovery and explicit workspace inspection
   from the actual authorized client. Check rejection without the applicable
   grant, reinitialize after replacement, and verify rollback before promotion.
   Any later write requires separate approval and policy.
4. Accept Gemini/Antigravity or ChatGPT separately in the intended client; [ChatGPT
   App](CHATGPT-APP.md) and [Operations](COMMANDER-OPERATIONS.md#5-client-acceptance-ladder)
   define evidence. The repository's `chatgpt-app-canary.mjs` is **loopback-only**;
   do not point it at a Cloud Run URL or claim it proves actual ChatGPT attachment.

References: [gcloud services replace](https://docs.cloud.google.com/sdk/gcloud/reference/run/services/replace),
[Cloud Run secrets](https://docs.cloud.google.com/run/docs/configuring/services/secrets),
[Cloud Run container runtime contract](https://docs.cloud.google.com/run/docs/container-contract).
