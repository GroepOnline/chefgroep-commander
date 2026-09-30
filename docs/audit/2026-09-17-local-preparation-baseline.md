# CHE-199 historical local preparation baseline

Recorded: 2026-09-17 15:22 UTC, laptop `joep`. Reclassified during recovery on
2026-09-26. This is a historical observation, not current infrastructure evidence
or authority to stop services.

The original preparation reported no local Commander/vendor processes or relevant
listeners, and unavailable `chef-ssh`/Kater access in that session. It did not prove
fleet availability, installed release identity, vendor-off acceptance or ChatGPT
attachment. Those tool/access observations must not be reused as present blockers.

The September 17 plan referred to Jan/AWS and an older release. A September 24 edit
substituted `bc-scan-arm`/`bc-scan-2`; that substitution did not verify either host
for execution. Issue [#136](https://github.com/GroepOnline/chefgroep-commander/issues/136)
contains a dated inventory, including unrelated live runners and a privileged
legacy runner on `bc-scan-2`. It is a source for follow-up, not canary admission.
A failed ping alone does not establish that a host is offline.

Current host selection requires fresh Tailscale plus SSH identity, architecture,
service and installed-artifact evidence, with unrelated workloads preserved.
`chef-control-az-01` is permanently retired and must never be used as fallback.
The 2026-09-26 recovery authorizes read-only verification and source fixes only;
no deployment, vendor stop, runner start or registration change is authorized.

See the [CHE-199 procedure](../plans/2026-09-17-che-199-vendor-off-execution.md)
for the evidence needed for a future separately approved canary.
