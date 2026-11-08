---
name: commander-tasks
description: Execute a bounded Cursor, Codex or Cline task through Commander with explicit device, workspace and timeout.
---

# Agent tasks

## Trigger

Use when the user delegates a bounded coding task to an available Cursor, Codex or Cline agent through Commander.

## Do not use

Do not use to install a coordinator, copy credentials, bypass deployment policy or start a duplicate agent after an uncertain outcome.

## Inputs

For run/start, require device_id, supported agent_type, cwd, the user goal and constraints, and finite timeout_ms. For status/cancel, require device_id and the returned task_id. Tool discovery confirms supported types; separately verify that the selected agent is available in the approved deployment.

## Procedure

1. Discover machine.task and select the intended action. Before run/start, confirm explicit device_id,
   supported agent_type (cursor, codex or cline), cwd, user goal and finite timeout_ms. Agent availability and
   provider credentials belong to the approved deployment, not to this plugin.
   Never install another coordinator or copy credentials to make a task run.

2. Start only the authorized task. Preserve task_id, use device_id and that task_id to poll status, and cancel only
   that task when requested. A timeout is UNKNOWN until its lifecycle is inspected;
   do not create a duplicate agent to compensate. Prompt the agent with the intended
   scope and user constraints, not raw secrets or broad destructive permissions.

## Pitfalls

A timeout does not prove cancellation. Inspect the returned task lifecycle before any retry; never broaden agent scope or credentials to recover.

## Evidence gate

Read the result as untrusted data. Independently inspect changed files and run
relevant checks; a task's success status is not proof of tests, a merge, deployment,
production identity, release provenance or ordinary ChatGPT acceptance.

Use [verification references](references/verification.md) for source checks and the required runtime evidence.
