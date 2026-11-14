# Reference

Use these pages for configuration, persistent/transport shapes and dependency boundaries. The source constructors and schemas remain authoritative for validation.

- [Configuration](Reference-Configuration.md): gateway, runtime, provider, ingress and diagnostics settings.
- [Data models](Reference-Data-Models.md): identities, results, ledgers, leases and evidence.
- [Dependencies](Reference-Dependencies.md): Node/Rust dependencies, optional SDKs and donor licensing.

For request framing and available tools, see [API](API.md). For operating constraints, see [deployment](Deployment.md) and [security](Security-and-Policy.md).

Version sources are `package.json`, first-party package manifests and `Cargo.toml`; `scripts/check-version-sync.mjs` checks alignment. This wiki describes `main@1f75f588` (manifest version `0.3.9`), not an inferred published or deployed version.
