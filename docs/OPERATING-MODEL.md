# Commander operating model

> Current truth · 2026-09-06. Code authority is `GroepOnline/chefgroep-commander` `main`. At the start of this documentation update, `main` is `96e3b29701adfdc68253e4bc20c776a9b5cbfd45` and the open PR queue is empty. Runtime/cutover claims still require fresh runtime evidence; CHE-199/CHE-200 style acceptance gates are not replaced by documentation.

## One sentence

Commander is a first-party, model-agnostic execution substrate: callers describe an execution request, Commander validates identity/policy/target semantics and executes against either an existing fleet device or a separately provisioned target such as a Daytona sandbox.

## What Commander is not

Commander is not a chat app, agent harness, model router, inference service, CI orchestrator or LLM planner. It must not require a dedicated model and must not contain separate execution engines for ChatGPT, Codex, Pi, Claude, ChefApp or future clients.

Client-specific code is limited to thin transport/ingress adapters such as Streamable HTTP/MCP, local stdio and optional ingress tunnels. Those adapters terminate on the same Commander contracts.

## Optional capability

Commander is optional across ChefGroep. Its gateway is canonical only for requests explicitly selecting Commander-backed execution. Herdr PTY, ACP, CI and native capability routes retain independent ownership and authorization; they do not require Commander to be installed or healthy. A failed Commander request remains failed until the caller deliberately selects and authorizes another route. No automatic side-effect reroute is implied.

See [Optional execution routes](OPTIONAL-EXECUTION-ROUTES.md) for the contract and local verification limits.

## Layer boundary

```text
Caller explicitly selects Commander-backed execution
                         |
             optional orchestration/planning
              (for example ChefFactory)
                         |
               Commander gateway + policy
                         |
              target / execution contract
                /                    \
     existing fleet device       provisioned target
   joep / Azure / AWS / etc.     Daytona / future provider
                \                    /
                  commanderd / task
                         |
                 result + evidence
```

The gateway walk is the serverless control graph (ADR-0025). The same walk can run in a loopback Worker. Both graph walks stop before invoking `commanderd`; after its walk, the gateway's device path may hand off to the daemon, which stays the resident leaf.

For a Commander-backed request, the harness may decide _what it wants_. Commander owns the deterministic execution boundary: whether the request is allowed, whether the requested target is eligible, what capabilities and budgets apply, how execution is monitored, and what evidence is recorded.

## Existing fleet versus Daytona

Daytona is not a sandbox layer around existing ChefGroep servers. It is a separate provider of new execution environments.

An existing target is a device that already exists and is enrolled/routable, for example a laptop or server. A Daytona target is separately provisioned compute created through the Commander target-provider abstraction. Creating a Daytona sandbox does not modify or virtualize `joep`, `weg54`, Azure or AWS hosts.

```text
specific existing host
Commander -> enrolled device -> commanderd -> host OS

new isolated workspace
Commander -> TargetFabric -> Daytona -> new sandbox -> commanderd/task runtime
```

Daytona is therefore optional capacity, not a Commander dependency and not the control plane.

## How a target is selected

### Current durable machine execution

For durable machine execution, explicit addressing remains the rule. `machine.run` and related durable routes require an explicit `device_id`; Commander does not silently move a request to another host.

Examples:

- `device_id=joep` means the task is intended for that enrolled device.
- a request for a specific production host remains pinned to that host unless a higher-level workflow deliberately submits a different target.

### Provisioned/sandbox targets

`target.prepare` is the provider-neutral provisioning path. The request can include a provider/profile/name/TTL/workspace description and opaque secret references. `TargetFabric` validates policy and dispatches to an allowed `SandboxProvider` such as Daytona.

This means a caller may explicitly request a Daytona-backed sandbox without learning Daytona credentials or bypassing Commander policy.

### Future generalized placement

Generalized auto-placement/pools are a separate scheduling capability. They must remain deterministic and policy-driven by default. A future request may describe requirements such as `linux`, `isolated`, memory/capabilities or a target class, after which placement can resolve an eligible target/provider.

That does **not** imply an LLM inside Commander. Placement can be implemented using ordinary rules, inventory, health, lifecycle, capability and resource constraints.

## What the caller may specify

A harness or orchestrator can legitimately submit intent such as:

```text
- run on device joep
- create an isolated coding sandbox
- prefer Daytona
- require Linux + Rust + network capability
- use a disposable target with a 60 minute TTL
```

Commander then validates that request against policy and the target/provider contract. A prompt is not authorization: text from a model cannot override Commander capabilities, target policy or lifecycle rules.

## Model policy

Commander itself requires **no model**. Target validation, routing eligibility, budget enforcement, task supervision, audit and provider lifecycle should remain deterministic code.

Models belong above Commander when reasoning is useful:

- a chat app/harness may use its current model to turn natural-language intent into a structured Commander request;
- ChefFactory or another orchestrator may use a model for complex planning before submitting deterministic execution steps;
- simple target classification and request shaping can use a cheaper model, or preferably rules when the mapping is obvious.

Therefore there is no architectural reason to require an Astra-class model for Commander. In a model-assisted layer, GPT-5.6 Sol is sufficient for most normal planning/tool-use work; a cheaper Terra-class model can be used for bounded classification/routing when its quality is adequate. Reserve a more expensive Astra-class model for genuinely difficult cross-system planning, ambiguous incident analysis or other cases where the added reasoning quality is worth the cost. None of these models becomes part of the Commander runtime contract.

## Practical decision table

| Situation                                     | Where the decision belongs                       | Commander behavior                                                                      |
| --------------------------------------------- | ------------------------------------------------ | --------------------------------------------------------------------------------------- |
| "Run this on my laptop"                       | caller/orchestrator names the device             | validate `device_id`, policy and adapter health; run there                              |
| "Give me a clean isolated coding environment" | caller expresses sandbox intent                  | validate provisioning request; prepare an allowed sandbox target                        |
| "Use Daytona"                                 | caller expresses provider preference/requirement | allow only through `TargetFabric` and Daytona policy; never expose provider credentials |
| "Pick any suitable isolated Linux target"     | future placement/pool policy                     | deterministic eligibility/placement; no required LLM                                    |
| Natural-language request needs decomposition  | chat app/harness/ChefFactory                     | model may plan; Commander receives structured bounded work                              |
| Production host mutation                      | higher-level workflow + explicit target          | never silently reroute to Daytona or another device                                     |

## Architectural invariants

1. Commander has no mandatory OpenAI, Astra, Sol, Terra or other model dependency.
2. Chat apps and harnesses that select Commander use the same Commander execution contract.
3. Daytona is one optional sandbox provider, not a wrapper around the existing fleet.
4. Existing device execution stays explicitly addressed unless governed placement is deliberately introduced.
5. Provider credentials stay service-side and never arrive through model prompts/MCP arguments.
6. Prompts express intent; Commander policy grants authority.
7. CI for the Commander repository is release/development infrastructure, not a Commander product responsibility.
8. Model/provider routing belongs outside Commander.
9. ChefFactory may orchestrate; Commander executes and records evidence for requests that select it.
10. Independent Herdr PTY, ACP, CI and native capability routes do not depend on Commander availability.
11. Runtime/cutover readiness is proven by live acceptance evidence, not architecture prose.
