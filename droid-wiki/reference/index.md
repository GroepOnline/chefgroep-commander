# Reference

Use these pages for configuration, persistent/transport shapes and dependency boundaries. The source constructors and schemas remain authoritative for validation.

- [Configuration](configuration.md): gateway, runtime, provider, ingress and diagnostics settings.
- [Data models](data-models.md): identities, results, ledgers, leases and evidence.
- [Dependencies](dependencies.md): Node/Rust dependencies, optional SDKs and donor licensing.

For request framing and available tools, see [API](../api.md). For operating constraints, see [deployment](../deployment.md) and [security](../security.md).

Version sources are `package.json`, first-party package manifests and `Cargo.toml`; `scripts/check-version-sync.mjs` checks alignment. This wiki describes branch `add-release-workflow` at the commit recorded in its metadata, not an inferred published version.
