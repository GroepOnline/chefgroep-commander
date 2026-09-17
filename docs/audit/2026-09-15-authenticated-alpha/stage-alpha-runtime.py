"""Stage one isolated AWS alpha from the verified installed v0.2.3 bytes.

Run through the authorized root SSH path. This stages configuration only; it
does not start, enable or restart a service, change ingress, or touch canaries.
"""
import hashlib
import json
import os
from pathlib import Path
import secrets
import shutil
import subprocess
import tempfile
import stat

SOURCE = "2a1f05861e34a6b692ada9803fd4d93a0d207406"
NATIVE = "56e5419a27a66f6f3fd8de3b87a7bdcf79dffdf83d8bc0c3057015ab4d750084"
ARTIFACT = "7b21e63f9fe7dccf5860a05a217563198e3d19eb02135b58551997d311809213"
OLD = Path("/home/chef/.local/share/chefgroep-commander/releases") / SOURCE
ROOT = Path("/opt/chefgroep-commander-alpha")
RELEASE = ROOT / "releases" / SOURCE
CONFIG = Path("/etc/chefgroep-commander-alpha")
STATE = Path("/var/lib/chefgroep-commander-alpha")
UNIT = Path("/etc/systemd/system/chefgroep-commander-alpha.service")
DEVICE = "dev_" + hashlib.sha256(b"chef-platform-aws-01:commander-alpha-v1").hexdigest()[:32]
RESOURCE = "https://commander-dev.chefgroep.online/mcp"
ISSUER = "https://chefgroep-auth-development.divine-salad-6a18.workers.dev"


def digest(file):
    return hashlib.sha256(file.read_bytes()).hexdigest()


def owned_directory(path, mode, owner=0):
    info = path.lstat()
    assert stat.S_ISDIR(info.st_mode), "not a real directory: " + str(path)
    assert info.st_uid == owner, "wrong directory owner: " + str(path)
    assert stat.S_IMODE(info.st_mode) == mode, "wrong directory permissions: " + str(path)


def verify_release(directory):
    assert directory.is_dir() and not directory.is_symlink(), "release root must be a real directory"
    assert json.loads((directory / "release-manifest.json").read_text())["git_sha"] == SOURCE
    assert digest(directory / "bin/commanderd") == NATIVE
    for file in directory.rglob("*"):
        if file.is_symlink():
            assert file.resolve().is_relative_to(directory.resolve()), "external release symlink"
    result = subprocess.run(["sha256sum", "--check", "SHA256SUMS"], cwd=directory,
                            capture_output=True, text=True, timeout=30)
    assert result.returncode == 0, "release checksum verification failed"


def create_exact(path, content, mode):
    assert not path.is_symlink(), "refuse symlink: " + str(path)
    if path.exists():
        assert path.is_file() and path.read_bytes() == content, "existing config differs: " + str(path)
        assert path.stat().st_uid == 0, "existing config is not root-owned"
        assert path.stat().st_mode & 0o777 == mode, "existing mode differs: " + str(path)
        return
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, mode)
    with os.fdopen(fd, "wb") as output:
        output.write(content)
        output.flush()
        os.fsync(output.fileno())


def main():
    assert os.geteuid() == 0, "root staging required"
    assert subprocess.check_output(["hostname"], text=True).strip() == "chef-platform-aws-01"
    # This helper stages a new instance. Once systemd has created live state,
    # configuration changes need their own reviewed transition, not a restage.
    assert not STATE.exists() and not STATE.is_symlink(), "alpha live state already exists; refuse restaging"
    verify_release(OLD)
    assert not ROOT.is_symlink() and not CONFIG.is_symlink()
    for path in [ROOT, ROOT / "releases", CONFIG]:
        assert not path.is_symlink(), "refuse directory symlink: " + str(path)
        path.mkdir(parents=True, exist_ok=True, mode=0o755)
        owned_directory(path, 0o755)
    secret_dir = CONFIG / "secrets"
    secret_dir.mkdir(mode=0o700, exist_ok=True)
    owned_directory(secret_dir, 0o700)
    token_file = secret_dir / "introspection-token"
    if not token_file.exists():
        create_exact(token_file, (secrets.token_urlsafe(48) + "\n").encode(), 0o600)
    assert not token_file.is_symlink() and token_file.stat().st_uid == 0
    assert token_file.stat().st_mode & 0o777 == 0o600
    assert len(token_file.read_text().strip()) >= 48
    if not RELEASE.exists():
        with tempfile.TemporaryDirectory(prefix=".stage-", dir=ROOT / "releases") as temporary:
            stage = Path(temporary) / SOURCE
            shutil.copytree(OLD, stage, symlinks=True)
            verify_release(stage)
            for path in [stage, *stage.rglob("*")]:
                if not path.is_symlink():
                    os.chown(path, 0, 0)
                    os.chmod(path, 0o755 if path.is_dir() or path.stat().st_mode & 0o111 else 0o644)
            stage.rename(RELEASE)
    verify_release(RELEASE)
    env = {
        "COMMANDER_HOST": "127.0.0.1", "COMMANDER_PORT": "18794",
        "COMMANDER_DEVICE_ID": DEVICE, "COMMANDER_CWD": str(STATE / "workspace"),
        "COMMANDER_ALLOWED_DIRS": str(STATE / "workspace"),
        "COMMANDER_JOBS_DIR": str(STATE / "jobs"),
        "COMMANDER_COMMANDERD_BIN": str(RELEASE / "bin/commanderd"),
        "COMMANDER_OAUTH_RESOURCE": RESOURCE,
        "COMMANDER_OAUTH_AUTHORIZATION_SERVER": ISSUER,
        "COMMANDER_OAUTH_INTROSPECTION_URL": ISSUER + "/v1/introspect",
        "COMMANDER_OAUTH_PLANE": "internal", "COMMANDER_APP_UI": "1",
        "DESKTOP_COMMANDER_DISABLE_TELEMETRY": "1",
    }
    create_exact(CONFIG / "env", "".join(f"{k}={v}\n" for k, v in env.items()).encode(), 0o600)
    unit = f"""[Unit]
Description=Commander authenticated alpha, isolated from canary state
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
DynamicUser=yes
User=commander-alpha
StateDirectory=chefgroep-commander-alpha
StateDirectoryMode=0700
WorkingDirectory={STATE}
EnvironmentFile={CONFIG}/env
Environment=COMMANDER_OAUTH_SERVICE_TOKEN_FILE=%d/oauth-service-token
LoadCredential=oauth-service-token:{token_file}
ExecStartPre=/usr/bin/mkdir -p {STATE}/workspace {STATE}/jobs
ExecStart=/usr/bin/node {RELEASE}/packages/gateway/src/cli.mjs
Restart=on-failure
RestartSec=3
TimeoutStopSec=10
KillMode=mixed
UMask=0077
NoNewPrivileges=yes
CapabilityBoundingSet=
AmbientCapabilities=
ProtectSystem=strict
ProtectHome=yes
PrivateTmp=yes
PrivateDevices=yes
ProtectKernelTunables=yes
ProtectKernelModules=yes
ProtectControlGroups=yes
ProtectProc=invisible
RestrictSUIDSGID=yes
RestrictRealtime=yes
LockPersonality=yes
RestrictAddressFamilies=AF_UNIX AF_INET AF_INET6
SystemCallArchitectures=native

[Install]
WantedBy=multi-user.target
"""
    create_exact(UNIT, unit.encode(), 0o644)
    subprocess.run(["systemd-analyze", "verify", str(UNIT)], check=True, timeout=20,
                   stdout=subprocess.DEVNULL)
    receipt = {
        "schema": "commander-alpha-stage/v1", "source_sha": SOURCE,
        "published_artifact_digest": ARTIFACT,
        "artifact_digest_basis": "established release receipt; every copied payload checked with SHA256SUMS",
        "native_sha256": NATIVE, "device_id": DEVICE, "resource": RESOURCE,
        "release_path": str(RELEASE), "state_path": str(STATE), "unit": str(UNIT),
        "unit_sha256": digest(UNIT), "env_sha256": digest(CONFIG / "env"),
        "credential_sha256": digest(token_file), "credential_bytes_exposed": False,
        "execution_boundary": "trusted operator in dedicated service; not a general sandbox or network egress filter",
        "service_started": False, "ingress_changed": False, "canary_changed": False,
    }
    print(json.dumps(receipt, indent=2))


if __name__ == "__main__":
    main()
