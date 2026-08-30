# Changelog

## 0.1.0

First cuttable Commander release line. Semver is now a product field, not a placeholder.

- Native `commanderd` ships inside a content-addressed schema-v2 tarball (CHE-215).
- Runtime health and doctor expose cutover diagnostics (CHE-214).
- Foundation through `machine.run`, `machine.task`, Tailscale routing, and edge auth is on `main`.
- Vendor Desktop Commander remains the production rollback path until CHE-199.
