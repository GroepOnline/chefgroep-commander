# Isolated authenticated alpha

This operational follow-up starts from main `5435a28adcb4ee9cc0884a428a0ec40d2d1680a1`
after retirement audits #101, #102 and #103. It uses the already published
v0.2.3 release source `2a1f05861e34a6b692ada9803fd4d93a0d207406` and artifact
digest `7b21e63f9fe7dccf5860a05a217563198e3d19eb02135b58551997d311809213`.
No runtime implementation or release bump is introduced.

The [machine-readable alpha result](alpha-acceptance.json) remains
`pending_real_client_acceptance`; it lists passed infrastructure checks and the
remaining real-client work separately from M4 rollback acceptance.

## Deployment boundary

The dedicated `chefgroep-commander-alpha.service` on `chef-platform-aws-01`
uses a dynamic service user, its own state under
`/var/lib/chefgroep-commander-alpha`, and loopback port 18794. It does not share
the existing canary's device identity, jobs directory or credentials. Its
resource is `https://commander-dev.chefgroep.online/mcp`; development Auth owns
the grants. The resource-server credential is delivered through systemd
`LoadCredential`, not included in a plugin or committed evidence.

The [staging helper](stage-alpha-runtime.py) is the exact bounded operational
recipe, not a portable product installer. It checks the expected host, release
payload, directory ownership and absent live state, then writes this new
instance's files. It never starts a service or changes ingress. The
[staging receipt](stage-receipt.json) records the verified identities and
configuration hashes; its credential fingerprint is omitted from this copy.

The helper was independently reviewed. Regression probes rejected directory
symlinks, release-root symlinks and wrong directory modes. The actual systemd
unit verifier returned exit 0; it also reported an existing host swap/zram
ordering cycle, which was not changed by this deployment.

At 22:48:31 UTC on 2026-09-14 the new service was healthy in native mode,
required OAuth, advertised the exact resource and scopes, and returned 401 to
an anonymous initialize request. A synthetic invalid bearer returned 503 while
the Auth resource credential was not yet registered. This is fail-closed startup
evidence, not successful user authentication or ChatGPT acceptance.

The subsequent [restart receipt](restart-receipt.json) records full health,
resource discovery and negative-auth responses before and after an actual alpha
service restart. The gateway changed from PID 1271839 to 1292932; its source,
native digest, device, configuration and demonstration workspace were unchanged.
The existing canary's PID/start identity was unchanged. Both anonymous and
synthetic-invalid-token requests returned 401 after the resource key was
registered. No live native child was present during the restart, so this does
not claim live-child recovery.

Auth PR #20 landed as `f04a6a0b73b4b4eb022600ec7cb5d1965bd4a2d0` and its
canonical development workflow completed release verification and deployment.
The [target-registry receipt](auth-target-registry-receipt.json) records the
separate host-owned registry update; production targets were unchanged.
The [resource registration](auth-resource-registration.json) added a distinct
Commander key and retained the exact existing Kater key. Each correct service
credential introspected a synthetic invalid access token as inactive; incorrect
credentials were denied. No user grant was created by this check.

The [workspace receipt](workspace-receipt.json) identifies the fresh, disposable
demonstration repository. Its initial Git add failed because systemd's state
path resolves under `/var/lib/private` and Git's per-command safe-directory
allowance used the alias. The [failed attempt](workspace-first-attempt.json)
remains separate. The corrected [provisioner](provision-alpha-workspace.py)
uses the resolved path; recovery checked the exact partial fixture and changed
no global Git configuration. The workspace owner matches its dedicated state
directory.

At 23:18:02 UTC the alpha service was [enabled for boot](boot-enablement.json).
The running process and unit bytes did not change. This proves persistent startup
configuration, not a host reboot or live-child recovery.

See the [operator alpha delivery contract](../../ALPHA-DELIVERY.md) for the
remaining client acceptance and optional Status/configuration integration.

## Public ingress and persistence

The [relay activation](relay-boot-activation.json) enabled an exact-address
systemd socket with `FreeBind=yes`. It forwards the approved lab connector
source to the alpha loopback listener. Only the relay restarted; both alpha and
original canary PID/start identities were unchanged. FreeBind prevents the
specific boot race in which the Tailscale address is assigned after socket start.
This is persistent configuration plus relay restart evidence, not a host reboot.

The [DNS receipt](dns-activation.json) records creation and readback of the exact
proxied CNAME at 23:32 UTC. The [first public attempt](public-ingress-first-attempt.json)
failed with Cloudflare 403 before Commander. Request-event inspection identified
Browser Integrity Check and a separate content-bot rule. Both failures remain
in the historical receipt.

The [edge activation](edge-activation.json) adds only two rules for the exact
alpha hostname and four paths: `/healthz`, `/mcp`,
`/.well-known/oauth-protected-resource` and
`/.well-known/oauth-protected-resource/mcp`. One disables BIC on those requests;
the other skips the SBFM phase there. No managed-WAF or rate-limit phase is skipped.
The canonical metadata suffix is derived by `packages/gateway/src/oauth.mjs` and
is advertised in the MCP authentication challenge. Every pre-existing rule
object was retained; rollback targets only the two returned new rule IDs after
an exact-content check, never a whole shared ruleset replacement.

The [23:39 public verification](public-ingress-verification.json) uses default
Python-urllib and curl clients. Both received health and both metadata aliases
with HTTP 200, plus anonymous and invalid-token MCP responses with HTTP 401.
The canonical authentication challenge resolves to the expected metadata.
An unmatched path remained edge-blocked and all five sampled existing ACP
route responses were unchanged. The [subsequent settings comparison](edge-protection-preserved.json)
confirmed that global BIC, security level and Bot Management settings were unchanged.
No positive user grant, ChatGPT action or vendor-off acceptance is inferred.

## Bounded withdrawal and restore

The rollback for this initial, separate alpha is withdrawal to its previous
absent state while retaining its durable files. This recipe has not been
executed and is not the CHE-199 release rollback drill.

Before withdrawing a used alpha, establish a coordinated quiescent checkpoint:
clients have stopped submitting work, jobs and tasks are terminal, and required
results are retained. DNS removal alone is not admission control because cached
clients may still connect. If that checkpoint cannot be established, preserve
the service and live work instead of stopping it.

At that checkpoint, compare the DNS record with [its exact receipt](dns-activation.json)
and remove only that record. Stop/disable only `commander-dev-ingress.socket`,
its relay service and `chefgroep-commander-alpha.service`. Keep the dedicated
state, workspace, configuration, credential and immutable release files. Do not
stop a shared cloudflared connector or the original Jan/AWS canaries. If removing
the two edge exceptions, first compare their contents with the activation receipt
and delete only those rule IDs; preserve every other rule and global setting.
The harmless source restriction can remain while the relay is absent.

For restoration, verify the retained source/artifact/device/configuration
identities, start/enable the alpha and its relay, and prove loopback and approved
connector-origin health and negative auth. Restore the exact edge exceptions
only if absent, then recreate the recorded DNS intent only if its name is free.
Repeat public discovery, authentication challenges and the client reconnect test.
Any changed identity or conflicting DNS/rule content requires reconciliation;
this recipe never overwrites a newer shared configuration.

## Alpha admission and staged client testing

This deployment admits the existing internal Auth `owner` and `operator` roles.
Public-plane accounts and the `member` role cannot authorize this resource.
Read access requires `commander:read`; execution requires the optional
`commander:execute` scope and the user's consent. This is a shared trusted
operator workspace, not per-user or per-organization workload isolation.
The lead selected this existing role policy for the alpha on 2026-09-14.
No identity roles, production Auth target or client credentials were changed.

The public HTTPS route is available for the real ChatGPT OAuth flow. Negative-auth, service-key and resource checks precede exposure;
a positive human grant follows the actual client connection. Route publication
alone does not establish usable-alpha or CHE-199 acceptance. Human login and
consent are not automated. Scope denial and subsequent revoke/reconnect must
be evidenced in that client flow.

## First-party routing distribution

Skills integration #75 landed at `887fa21709c833677c37797c3b491b47cd505328`.
The [installation receipt](routing-installation.json) records the one-file
portable Herdr bridge update at 23:40:49 UTC, preserving its invocation policy,
sidecar and adapter symlinks. The exact preimage was backed up. Existing clients
and transports were not reloaded; already-loaded instructions did not change.
Three ChatGPT skill packages were rebuilt from that main commit and their
contents verified, but no account upload or adoption was performed. The three
remote skills checks were still queued in the post-merge snapshot. Local package
validation does not turn those remote checks green or prove a fleet-wide drain.

## Copilot metadata correction

The installed Copilot help probe supplies stronger evidence than the earlier
static string search in #103. With a private disposable home and no network,
the [exact binary help](copilot-help.json) advertises `--resume`, `--session-id`
and `--connect`. The [process metadata](copilot-session-metadata.json) confirms
the running executable has the same digest and both protected process identities
were retained. The live process holds its own session-store files, but its
observed FD paths do not identify one session UUID. No session-store contents,
transcripts or credentials were read. The supported flags establish available
mechanisms; they do not yet prove a recoverable checkpoint for that execution.

## Preservation and completion

The [23:26 preservation receipt](protected-workload-preservation.json) confirms
25 protected process identities across both hosts, seven retained non-Herdr
groups and the same Herdr server, five shells and five PTY master descriptors.
The original canaries remained healthy. The separate named vendor service PIDs
changed since the comparison baseline; this observation did not establish why.
No service action or protected-process signal was issued by that check.

The [governance receipt](current-governance.json) binds landed audits #101–#103
to their actual merge commits. CHE-199 was found Done without its operational
acceptance and restored to In Progress at 23:34:13 UTC. That correction is
attributed separately from the earlier read-only snapshot. A partial audit or
routing PR must not close the vendor-off acceptance contract.

Jan's preview, Quick Tunnel, five Herdr shells and retained vendor transports
remain protected. This separate alpha does not supply vendor-off acceptance,
CHE-199 completion, CHE-200 convergence or M5 authorization. FOUNDATION remains
parked. User consent, full client acceptance and rollback each
require their own receipts before this alpha can be called usable. The idle
service restart above is independently proven.
