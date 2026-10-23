# Generated code graph

<<<<<<< HEAD
<<<<<<< HEAD
<<<<<<< HEAD
<<<<<<< HEAD
> Source-generated; edit source, not this file. Run `node scripts/generate-agent-graph.mjs`. Fingerprint: `57662051d81fc8e56c457a7ff94b558038c9dab5fe215ba2f51a35d915ab3201`. Inputs: 398 tracked files.
||||||| parent of 1e12c527 (docs(graph): regenerate after OCI fallback workflow)
> Source-generated; edit source, not this file. Run `node scripts/generate-agent-graph.mjs`. Fingerprint: `d155ef4c4e668072d6c99c41d4da41e7e64b00bf5660e739b1b293e331d45009`. Inputs: 395 tracked files.
=======
> Source-generated; edit source, not this file. Run `node scripts/generate-agent-graph.mjs`. Fingerprint: `baaf738cf4497b54d32096490a3e237d0f10a5aca56f8d0da442337cb845a4ad`. Inputs: 396 tracked files.
>>>>>>> 1e12c527 (docs(graph): regenerate after OCI fallback workflow)
||||||| parent of 94bd70ef (fix(deps): carry security locks for the OCI fallback canary)
> Source-generated; edit source, not this file. Run `node scripts/generate-agent-graph.mjs`. Fingerprint: `baaf738cf4497b54d32096490a3e237d0f10a5aca56f8d0da442337cb845a4ad`. Inputs: 396 tracked files.
=======
> Source-generated; edit source, not this file. Run `node scripts/generate-agent-graph.mjs`. Fingerprint: `7cdf5a137df47af5786686ae22704df2c213a54b4f24d551c33e4473432385d8`. Inputs: 396 tracked files.
>>>>>>> 94bd70ef (fix(deps): carry security locks for the OCI fallback canary)
||||||| parent of 91fe4f8c (fix(ci): select the shared OCI fallback by repository variable)
> Source-generated; edit source, not this file. Run `node scripts/generate-agent-graph.mjs`. Fingerprint: `7cdf5a137df47af5786686ae22704df2c213a54b4f24d551c33e4473432385d8`. Inputs: 396 tracked files.
=======
> Source-generated; edit source, not this file. Run `node scripts/generate-agent-graph.mjs`. Fingerprint: `6aae1fd601ba3636ba4def4ef27c49490005e16d8e5d5721542ed9e002604ba0`. Inputs: 396 tracked files.
>>>>>>> 91fe4f8c (fix(ci): select the shared OCI fallback by repository variable)
||||||| parent of 268249ef (docs(graph): regenerate after rebase onto main@6ed3512)
> Source-generated; edit source, not this file. Run `node scripts/generate-agent-graph.mjs`. Fingerprint: `6aae1fd601ba3636ba4def4ef27c49490005e16d8e5d5721542ed9e002604ba0`. Inputs: 396 tracked files.
=======
> Source-generated; edit source, not this file. Run `node scripts/generate-agent-graph.mjs`. Fingerprint: `9d87e0015659e8dcd43e2b24d40166c9bc3a857c45051521a38905564e226731`. Inputs: 396 tracked files.
>>>>>>> 268249ef (docs(graph): regenerate after rebase onto main@6ed3512)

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
