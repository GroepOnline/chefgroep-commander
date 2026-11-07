#!/usr/bin/env python3
import json
import re
import shlex
import subprocess
import sys

BASELINE = "benchmarks/commanderd-baseline.json"
DAEMON = "crates/commanderd/"
COMMIT = re.compile(r"(?:^|[;&|]\s*)git(?:\s+-C\s+\S+)?\s+commit\b")


def allow():
    print(json.dumps({"permission": "allow"}))


def pathspecs(command):
    if " -- " not in command:
        return None
    return shlex.split(command.split(" -- ", 1)[1])


def selected(staged, specs):
    if specs is None:
        return staged
    chosen = []
    for path in staged:
        for spec in specs:
            spec = spec.rstrip("/")
            if path == spec or path.startswith(spec + "/") or spec.startswith(path + "/"):
                chosen.append(path)
                break
    return chosen


def main():
    payload = json.load(sys.stdin)
    command = payload.get("command") or ""
    cwd = payload.get("cwd") or "."
    if COMMIT.search(command) is None:
        allow()
        return
    try:
        staged = subprocess.check_output(
            ["git", "diff", "--cached", "--name-only"],
            cwd=cwd,
            text=True,
        ).splitlines()
    except (OSError, subprocess.CalledProcessError) as error:
        print(json.dumps({
            "permission": "allow",
            "agent_message": f"pre-commit bench hook could not read the index ({error}).",
        }))
        return
    recording = selected(staged, pathspecs(command))
    touches_daemon = any(path.startswith(DAEMON) for path in recording)
    if touches_daemon and BASELINE not in recording:
        print(json.dumps({
            "permission": "deny",
            "user_message": "commanderd changed without a new idle/run baseline.",
            "agent_message": (
                "Staged crates/commanderd without benchmarks/commanderd-baseline.json. "
                "Rebuild the release binary and run "
                "node scripts/bench-commanderd.mjs --write benchmarks/commanderd-baseline.json, "
                "then stage that file with the daemon change."
            ),
        }))
        return
    allow()


if __name__ == "__main__":
    try:
        main()
    except Exception as error:
        print(json.dumps({
            "permission": "allow",
            "agent_message": f"pre-commit bench hook failed open: {error}",
        }))
