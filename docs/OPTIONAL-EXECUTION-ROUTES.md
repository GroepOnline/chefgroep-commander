# Optional execution routes

Commander is an optional capability in the ChefGroep capability graph. The Commander gateway is canonical for Commander-backed requests. It does not become a prerequisite for other owners' execution routes.

| Selected route | Execution owner | Commander absent or unhealthy |
| --- | --- | --- |
| Commander gateway / `machine.task` / `machine.run` | Commander policy, task/job contracts and selected device | Return an explicit failure for this request |
| Herdr PTY | Herdr session and process lifecycle | Retains independent routing and authorization |
| ACP | Selected ACP client/agent contract | Retains independent routing and authorization |
| CI | Repository workflow and runner contract | Retains independent routing and authorization |
| Native capability | The capability's owning runtime | Retains independent routing and authorization |

Selecting a route is explicit. Availability does not grant authority: failure of one route must not automatically replay side-effecting work through another route, device or provider. A caller may submit a new request to another owner after checking the previous outcome and authorizing that route. Commander does not implement global failover for these capabilities.

Within Commander, ChefFactory, Brain, ChefShare, Kater, Herdr, OpenAI ingress and Daytona are optional integrations. Provider provisioning is exposed only when a target fabric is injected. A configured provider failure returns an error and must not launch local work or select another provider. Local tasks remain usable without provisioning.

## Executable evidence

Run:

```sh
node scripts/local-verify.mjs tests/gateway/standalone-composition.test.mjs tests/targets/standalone-boundary.test.mjs tests/ingress/isolation.test.mjs
npm run check:convergence
```

The standalone composition test blocks optional integration imports and third-party packages in a child with no inherited credentials or provider configuration. It sends real loopback MCP requests through the gateway, TaskRunner and JobSupervisor to a local fixture executable. It verifies successful output and task/job/session evidence, timeout enforcement, absent provisioning, and configured-provider failure without fallback or accidental local execution.

These tests establish Commander-side independence. The Herdr PTY, ACP, CI and other native routes belong to their own repositories; their runtime availability is not certified by this test. Native daemon builds, deployed providers and fleet acceptance remain separate gates.
