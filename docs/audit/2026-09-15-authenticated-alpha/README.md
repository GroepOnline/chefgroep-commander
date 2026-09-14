# Isolated authenticated alpha

This operational follow-up starts from main `5435a28adcb4ee9cc0884a428a0ec40d2d1680a1`
after retirement audits #101, #102 and #103. It uses the already published
v0.2.3 release source `2a1f05861e34a6b692ada9803fd4d93a0d207406` and artifact
digest `7b21e63f9fe7dccf5860a05a217563198e3d19eb02135b58551997d311809213`.
No runtime implementation or release bump is introduced.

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

## Alpha admission and staged client testing

This deployment admits the existing internal Auth `owner` and `operator` roles.
Public-plane accounts and the `member` role cannot authorize this resource.
Read access requires `commander:read`; execution requires the optional
`commander:execute` scope and the user's consent. This is a shared trusted
operator workspace, not per-user or per-organization workload isolation.
The lead selected this existing role policy for the alpha on 2026-09-14.
No identity roles, production Auth target or client credentials were changed.

The public HTTPS route is staged specifically to perform the real ChatGPT
OAuth flow. Negative-auth, service-key and resource checks precede exposure;
a positive human grant follows the actual client connection. Route publication
alone does not establish usable-alpha or CHE-199 acceptance. Human login and
consent are not automated. Scope denial and subsequent revoke/reconnect must
be evidenced in that client flow.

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

Jan's preview, Quick Tunnel, five Herdr shells and retained vendor transports
remain protected. This separate alpha does not supply vendor-off acceptance,
CHE-199 completion, CHE-200 convergence or M5 authorization. FOUNDATION remains
parked. Public routing, user consent, full client acceptance and rollback each
require their own receipts before this alpha can be called usable. The idle
service restart above is independently proven.
