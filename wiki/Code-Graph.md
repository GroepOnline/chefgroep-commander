# Generated code graph

<<<<<<< HEAD
> Source-generated; edit source, not this file. Run `node scripts/generate-agent-graph.mjs`. Fingerprint: `57662051d81fc8e56c457a7ff94b558038c9dab5fe215ba2f51a35d915ab3201`. Inputs: 398 tracked files.
||||||| parent of c09128ca (chore(graph): regenerate source graph for Pendo MCP preflight)
> Source-generated; edit source, not this file. Run `node scripts/generate-agent-graph.mjs`. Fingerprint: `6079faf19ba33c1bc033ecb78da9be9451d11ef711556e2eaf62fdb22ad8c12c`. Inputs: 398 tracked files.
=======
> Source-generated; edit source, not this file. Run `node scripts/generate-agent-graph.mjs`. Fingerprint: `17f8b430bace9e82135f8a075bf57324bf1e6fbce2a71e419dfb7cf9619ab17d`. Inputs: 399 tracked files.
>>>>>>> c09128ca (chore(graph): regenerate source graph for Pendo MCP preflight)

Static dependencies: 20 modules and 32 typed inter-module edges. Imported modules are compile/source relationships, not live runtime calls. Vendor and generated artifacts are excluded.

```mermaid
flowchart LR
  module_crates_commanderd["crates/commanderd"]
  module_crates_protocol["crates/protocol"]
  module_packages_audit["packages/audit"]
  module_packages_computer["packages/computer"]
  module_packages_evidence["packages/evidence"]
  module_packages_execution["packages/execution"]
  module_packages_execution_workspace["packages/execution-workspace"]
  module_packages_files["packages/files"]
  module_packages_gateway["packages/gateway"]
  module_packages_ingress["packages/ingress"]
  module_packages_ingress_openai_tunnel["packages/ingress-openai-tunnel"]
  module_packages_jobs["packages/jobs"]
  module_packages_mcp_cloudflare["packages/mcp-cloudflare"]
  module_packages_mcp_compat["packages/mcp-compat"]
  module_packages_operator_web["packages/operator-web"]
  module_packages_policy["packages/policy"]
  module_packages_protocol["packages/protocol"]
  module_packages_screen["packages/screen"]
  module_packages_targets["packages/targets"]
  module_packages_tasks["packages/tasks"]
  module_crates_commanderd --> module_crates_protocol
  module_packages_audit --> module_packages_protocol
  module_packages_evidence --> module_packages_audit
  module_packages_evidence --> module_packages_protocol
  module_packages_execution_workspace --> module_packages_execution
  module_packages_execution_workspace --> module_packages_files
  module_packages_execution --> module_packages_protocol
  module_packages_files --> module_packages_policy
  module_packages_files --> module_packages_protocol
  module_packages_gateway --> module_packages_audit
  module_packages_gateway --> module_packages_files
  module_packages_gateway --> module_packages_jobs
  module_packages_gateway --> module_packages_operator_web
  module_packages_gateway --> module_packages_policy
  module_packages_gateway --> module_packages_protocol
  module_packages_gateway --> module_packages_screen
  module_packages_gateway --> module_packages_tasks
  module_packages_ingress_openai_tunnel --> module_packages_ingress
  module_packages_ingress_openai_tunnel --> module_packages_jobs
  module_packages_ingress_openai_tunnel --> module_packages_policy
  module_packages_jobs --> module_packages_audit
  module_packages_jobs --> module_packages_policy
  module_packages_jobs --> module_packages_protocol
  module_packages_mcp_cloudflare --> module_packages_gateway
  module_packages_mcp_compat --> module_packages_audit
  module_packages_mcp_compat --> module_packages_files
  module_packages_mcp_compat --> module_packages_jobs
  module_packages_mcp_compat --> module_packages_policy
  module_packages_mcp_compat --> module_packages_protocol
  module_packages_policy --> module_packages_audit
  module_packages_tasks --> module_packages_jobs
  module_packages_tasks --> module_packages_protocol
```

The [previous handwritten code graph](Code-Graph-2026-09-09-Archive) is preserved as a dated reference, not current authority.

See [agent and CI graph](Agent-Graph), [interactive explorer](../docs/graph/agent-graph.html), and [machine-readable JSON](../docs/graph/agent-graph.json). The interactive HTML is self-contained and can be opened as a local file, not as an executable GitHub Markdown preview.
