# Suggested opencode prompt — drive the desktop yourself

Once `start-tunnel.sh` is up and `opencode.mcp.json` is merged into your
opencode config, give the agent this prompt to reproduce the showcase with its
own tool calls (instead of the scripted `run-demo.mjs`):

```text
You have an MCP server named `commander` exposing these tools:
machine.devices, machine.run, machine.job, machine.lease, machine.workspace,
machine.service, machine.screenshot, machine.task.

The server runs on a VISUAL desktop host — every command executes there, and
GUI apps you launch appear on its screen.

Do these steps in order and show me each result:

1. machine.devices — list devices, remember the device_id.
2. machine.run — printenv HOME; probe which of $HOME/Desktop or
   $HOME/Bureaublad exists (argv is literal — ~ is never shell-expanded, so
   build every path from the absolute HOME value), then mkdir -p a
   commander-demo folder under the existing one, falling back to
   $HOME/commander-demo.
3. machine.run — write a file hello.txt into that folder via tee + stdin.
4. machine.run — git init the folder, then open it in a file manager
   (try dolphin, nautilus, xdg-open — env_overlay DISPLAY=":0").
5. machine.run — open a browser to
   https://auth.chefgroep.nl/.well-known/openid-configuration (same DISPLAY).
6. machine.screenshot — capture the desktop and show me the image.
7. machine.workspace — identify, claim and read the demo folder.
8. machine.lease — acquire then release a lease on your write job's job_id.
9. machine.service — status of commanderd.service (scope user).
10. machine.job — list the job ledger.
11. machine.task — if cursor/codex/cline exists on the host, run a tiny task;
    otherwise report it as skipped with that reason.

Never fake a result: if a step fails, show the real error.
```

For `devin` CLI instead of opencode:

```bash
devin mcp add commander --transport http \
  --url http://127.0.0.1:18080/mcp \
  --header "Authorization: Bearer $COMMANDER_MCP_TOKEN"
```
