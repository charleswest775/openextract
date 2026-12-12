"""Verify the pinned add-on on the target OS before packaging. No customer data needed."""

import hashlib
import json
import os
import platform
import subprocess
import sys
import tempfile
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def verify_signature(exe):
    if sys.platform == "darwin":
        subprocess.run(["/usr/bin/codesign", "--verify", "--strict", "--check-notarization",
                        "-R=notarized", "--verbose=2", exe], check=True, timeout=120)
    else:
        # The outer app's authenticode step cannot see PE files inside a zip.
        subprocess.run(["pwsh", "-NoProfile", "-NonInteractive", "-Command", """
            $ErrorActionPreference = "Stop"
            . ./scripts/app-control/common.ps1
            $files = @(Get-PeFiles $env:AI_SERVER_DIR)
            if (!$files.Count) { throw "No binaries in the add-on" }
            foreach ($file in $files) {
                $sig = Get-AuthenticodeSignature -LiteralPath $file.FullName
                if ($sig.Status -ne "Valid") { throw "$file signature: $($sig.Status)" }
            }
            Write-Output "Verified $($files.Count) add-on binaries"
        """], check=True, cwd=ROOT, env={**os.environ, "AI_SERVER_DIR": str(exe.parent)}, timeout=300)


def smoke(exe, version, home):
    # Start with a fresh trial, no key or configured backup, and no inherited CI tokens.
    env = {k: v for k, v in os.environ.items()
           if k.upper() in {"PATH", "TEMP", "TMP", "TMPDIR", "SYSTEMROOT", "WINDIR", "LANG"}}
    env.update(HOME=str(home), USERPROFILE=str(home), OPENEXTRACT_AI_HOME=str(home))

    def call(*args, stdin=""):
        return subprocess.run([exe, *args], cwd=home, env=env, check=True, input=stdin,
                              capture_output=True, text=True, timeout=120).stdout

    if not json.loads(call("--check-libraries")).get("ok"):
        raise SystemExit("The add-on cannot load its bundled libraries")
    status = json.loads(call("--status"))
    if status.get("version") != version or status.get("free_questions_left") != 3 or status.get("key"):
        raise SystemExit("Unexpected version, trial count or key on a clean install")
    requests = [
        {"id": 1, "method": "initialize", "params": {"protocolVersion": "2025-06-18",
          "capabilities": {}, "clientInfo": {"name": "release-test", "version": "1"}}},
        {"method": "notifications/initialized"},
        {"id": 2, "method": "tools/list"},
        {"id": 3, "method": "resources/read", "params": {"uri": "ui://openextract/photo-viewer.html"}},
    ]
    out = call(stdin="".join(json.dumps({"jsonrpc": "2.0", **r}) + "\n" for r in requests))
    results = {r["id"]: r["result"] for r in map(json.loads, out.splitlines()) if "id" in r}
    tools = {t["name"] for t in results[2]["tools"]}
    if not results[1]["serverInfo"] or not {"list_backups", "open_backup", "search", "activate"} <= tools:
        raise SystemExit("The add-on did not initialize with its required tools")
    if "<html" not in results[3]["contents"][0]["text"]:
        raise SystemExit("Missing bundled photo viewer")
    print(f"OpenExtract AI {version}: libraries, trial, {len(tools)} tools and viewer passed")


def main():
    key = {("darwin", "arm64"): "mac-arm64", ("win32", "amd64"): "win-x64"}.get(
        (sys.platform, platform.machine().lower()))
    if not key:
        raise SystemExit("Use an Apple Silicon Mac or Windows x64 runner")
    pin = json.loads((ROOT / "ai-addon.json").read_text())
    entry = pin["files"][key]
    archive = ROOT / "build" / "ai-addon" / entry["file"]
    if archive.stat().st_size != entry["size"] or hashlib.sha256(archive.read_bytes()).hexdigest() != entry["sha256"]:
        raise SystemExit("Staged file differs from the pinned add-on")
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)
        binary = "server/openextract-ai" + (".exe" if sys.platform == "win32" else "")
        with zipfile.ZipFile(archive) as z:
            manifest = json.loads(z.read("manifest.json"))
            if (manifest["version"] != pin["version"] or manifest["server"]["entry_point"] != binary
                    or manifest["server"]["mcp_config"]["command"] != "${__dirname}/" + binary
                    or sys.platform not in manifest["compatibility"]["platforms"]):
                raise SystemExit("Manifest does not match the pinned version and platform")
            z.extractall(root)
            exe = root / binary
            if sys.platform == "darwin":
                exe.chmod((z.getinfo(binary).external_attr >> 16) & 0o777)
        verify_signature(exe)
        home = root / "trial"
        home.mkdir()
        smoke(exe, pin["version"], home)


if __name__ == "__main__":
    main()
