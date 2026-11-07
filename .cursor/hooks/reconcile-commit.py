#!/usr/bin/env python3
import json
import re
import shlex
import subprocess
import sys

SKILL = ".cursor/skills/verify-commanderd-reconcile/SKILL.md"
MARK = "reconcile_native_orphans"
COMMIT = re.compile(r"(?:^|[;&|]\s*)git(?:\s+-C\s+\S+)?\s+commit\b")


def allow():
    print(json.dumps({"permission": "allow"}))


def pathspecs(command):
    if " -- " not in command:
        return None
    return shlex.split(command.split(" -- ", 1)[1])


def git_out(cwd, args):
    return subprocess.check_output(["git", *args], cwd=cwd, text=True)


def main():
    payload = json.load(sys.stdin)
    command = payload.get("command") or ""
    cwd = payload.get("cwd") or "."
    if COMMIT.search(command) is None:
        allow()
        return
    specs = pathspecs(command)
    names_cmd = ["diff", "--cached", "--name-only"]
    patch_cmd = ["diff", "--cached"]
    if specs is not None:
        names_cmd += ["--", *specs]
        patch_cmd += ["--", *specs]
    try:
        names = git_out(cwd, names_cmd).splitlines()
        patch = git_out(cwd, patch_cmd)
    except (OSError, subprocess.CalledProcessError) as error:
        print(json.dumps({
            "permission": "allow",
            "agent_message": f"reconcile commit hook could not read the index ({error}).",
        }))
        return
    if MARK in patch and SKILL not in names:
        print(json.dumps({
            "permission": "deny",
            "user_message": "commanderd reconcile changed without its verification skill.",
            "agent_message": (
                "This commit's staged diff names reconcile_native_orphans and does not "
                "record .cursor/skills/verify-commanderd-reconcile/SKILL.md. "
                "Run node .cursor/skills/verify-commanderd-reconcile/helpers/check.mjs, "
                "then stage the skill with sync_commit moved to the commit you checked."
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
            "agent_message": f"reconcile commit hook failed open: {error}",
        }))
