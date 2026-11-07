# Upstream pin — Desktop Commander 0.2.47

Status: pinned 2026-08-23 for CHE-161. Machine-readable copy: `upstream.lock.json`.

## Primary donor

| Field            | Value                                                                                     |
| ---------------- | ----------------------------------------------------------------------------------------- |
| Repository       | [`wonderwhy-er/DesktopCommanderMCP`](https://github.com/wonderwhy-er/DesktopCommanderMCP) |
| Tag              | `v0.2.47`                                                                                 |
| Commit SHA       | `9bd8422dd676d5ab93d977bcdcafb3ec58788bd3`                                                |
| Commit date      | 2026-08-04T07:30:34Z                                                                      |
| Commit message   | `Release v0.2.47`                                                                         |
| npm package      | `@wonderwhy-er/desktop-commander@0.2.47`                                                  |
| npm `gitHead`    | `9bd8422dd676d5ab93d977bcdcafb3ec58788bd3` (matches tag)                                  |
| npm published    | 2026-08-04T07:31:24.678Z                                                                  |
| License          | MIT                                                                                       |
| Copyright        | Copyright (c) 2024-2025 Eduard Ruzga and Desktop Commander Contributors                   |
| License snapshot | [`LICENSES/DesktopCommanderMCP-MIT.txt`](../../LICENSES/DesktopCommanderMCP-MIT.txt)      |
| Vendor snapshot  | [`vendor/upstream-desktop-commander/`](../../vendor/upstream-desktop-commander/)          |

Evidence:

```text
git ls-remote / GitHub git ref
  refs/tags/v0.2.47 -> 9bd8422dd676d5ab93d977bcdcafb3ec58788bd3

npm view @wonderwhy-er/desktop-commander@0.2.47
  version = 0.2.47
  gitHead = 9bd8422dd676d5ab93d977bcdcafb3ec58788bd3
```

The GitHub Releases API first page on 2026-08-23 listed through `v0.2.44` and did not show a Release _object_ for `v0.2.47`. The git tag and npm package are the reproducible pin. Do not treat “missing GitHub Release page” as a different SHA.

## Fleet note (read-only)

The currently installed laptop package at `~/.local/lib/node_modules/@wonderwhy-er/desktop-commander` reports **0.2.47**. That matches this pin. CHE-161 does **not** uninstall, restart, reconfigure, or replace that process. Golden tests use the vendored snapshot plus an isolated `HOME`.

## Snapshot policy

`scripts/import-upstream.sh` re-fetches the tag, verifies the SHA, and copies a source snapshot. Omitted from the tree (still present in the upstream git object):

- `.git/`
- `node_modules/`, `dist/`
- `package-lock.json` (the snapshot is not an installable production package; a
  lockfile would only pin vulnerable transitive dev dependencies of donor code
  that this repository never runs)
- promotional media: `1080_60.mp4`, `screenshots/`, `testemonials/`, `header.png`, `logo.png`, `icon.png`

Those omissions are not a license strip. Full provenance remains the commit SHA above. `prepare`/`postinstall` must never be run against a production prefix from this repo.

## Privacy research reference

| Field              | Value                                                                                                   |
| ------------------ | ------------------------------------------------------------------------------------------------------- |
| Repository         | [`delano/DesktopCommanderMCP-with-privacy`](https://github.com/delano/DesktopCommanderMCP-with-privacy) |
| License            | MIT (same upstream copyright notice)                                                                    |
| Last push observed | 2025-11-18T14:43:13Z                                                                                    |
| Role               | research/diff only                                                                                      |

The fork is MIT, so copying would be legally possible with attribution. Policy still forbids blind merges. It is **0.2.6** (`ae0cb827`, 2026-07-21) versus donor **0.2.47**. Use it as a privacy-removal checklist, then strip the pinned donor. Details: `docs/audit/PRIVACY-FORK-DIFF.md`.

## Attribution

Copied or substantially derived donor code keeps the upstream MIT notice. Do not imply ChefGroep owns that code. First-party Commander code is introduced beside it, not by deleting `LICENSES/DesktopCommanderMCP-MIT.txt`.

## Production boundary

No bootstrap commit may modify the live Desktop Commander service, its ports, Cloudflare/Tailscale production config, Kater routing, ChefShare, or Brain.
