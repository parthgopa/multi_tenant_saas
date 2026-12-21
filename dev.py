#!/usr/bin/env python3
"""One-command local development launcher for Twiggy Genie (all 4 services in 1 terminal).

Usage:
    python3 dev.py                # Starts twiggy_api, twiggy_mcp, genie_agent, and twiggy_web
    python3 dev.py --backend-only # Starts only the 3 Python backend services
"""

import argparse
import os
import signal
import subprocess
import sys
import threading
import time
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent

COLORS = {
    "api": "\033[36m",     # Cyan
    "mcp": "\033[35m",     # Magenta
    "genie": "\033[33m",   # Yellow
    "web": "\033[32m",     # Green
    "reset": "\033[0m",
}

PROCS: list[tuple[str, subprocess.Popen]] = []


def stream_output(label: str, proc: subprocess.Popen) -> None:
    color = COLORS.get(label, "")
    reset = COLORS["reset"]
    assert proc.stdout is not None
    for line in iter(proc.stdout.readline, ""):
        if not line:
            break
        sys.stdout.write(f"{color}[{label:6s}]{reset} {line}")
        sys.stdout.flush()


def wait_for_health(name: str, url: str, timeout: float = 30.0) -> None:
    deadline = time.time() + timeout
    while time.time() < deadline:
        try:
            with urllib.request.urlopen(url, timeout=2) as resp:
                if resp.status == 200:
                    print(f"[dev.py] {name} is ready ({url})")
                    return
        except Exception:
            time.sleep(0.4)
    print(f"[dev.py] Warning: {name} did not respond on {url} within {timeout}s")


def start_service(label: str, cmd: list[str], cwd: Path) -> subprocess.Popen:
    env = os.environ.copy()
    env["PYTHONUNBUFFERED"] = "1"
    proc = subprocess.Popen(
        cmd,
        cwd=str(cwd),
        env=env,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        text=True,
        bufsize=1,
    )
    PROCS.append((label, proc))
    t = threading.Thread(target=stream_output, args=(label, proc), daemon=True)
    t.start()
    return proc


def shutdown_all(*_args) -> None:
    print("\n[dev.py] Shutting down all Twiggy Genie services...")
    for _label, proc in reversed(PROCS):
        if proc.poll() is None:
            proc.terminate()
    deadline = time.time() + 5
    for _label, proc in PROCS:
        while proc.poll() is None and time.time() < deadline:
            time.sleep(0.1)
        if proc.poll() is None:
            proc.kill()
    print("[dev.py] All services stopped cleanly.")
    sys.exit(0)


def main() -> None:
    parser = argparse.ArgumentParser(description="Start all Twiggy Genie dev services in one command.")
    parser.add_argument("--backend-only", action="store_true", help="Run only the 3 Python backend services.")
    args = parser.parse_args()

    signal.signal(signal.SIGINT, shutdown_all)
    signal.signal(signal.SIGTERM, shutdown_all)

    py = sys.executable

    print("[dev.py] Starting Twiggy Commerce API on :8010 ...")
    start_service(
        "api",
        [py, "-m", "uvicorn", "main:app", "--app-dir", "twiggy_api", "--host", "0.0.0.0", "--port", "8010", "--reload"],
        ROOT,
    )
    wait_for_health("Twiggy API", "http://127.0.0.1:8010/health")

    print("[dev.py] Starting Twiggy MCP Server on :8011 ...")
    start_service(
        "mcp",
        [py, "-m", "uvicorn", "main:app", "--app-dir", "twiggy_mcp", "--host", "0.0.0.0", "--port", "8011", "--reload"],
        ROOT,
    )
    wait_for_health("Twiggy MCP", "http://127.0.0.1:8011/health")

    print("[dev.py] Starting Genie Agent API on :8012 ...")
    start_service(
        "genie",
        [py, "-m", "uvicorn", "main:app", "--app-dir", "genie_agent", "--host", "0.0.0.0", "--port", "8012", "--reload"],
        ROOT,
    )
    wait_for_health("Genie Agent", "http://127.0.0.1:8012/health")

    if not args.backend_only:
        print("[dev.py] Starting Twiggy Web on :5173 ...")
        start_service("web", ["npm", "run", "dev"], ROOT / "twiggy_web")

    print("\n============================================================")
    print("  Twiggy Genie Local Stack Running (Press Ctrl+C to stop)")
    if not args.backend_only:
        print("  Twiggy Web UI           : http://localhost:5173")
    print("  Twiggy Commerce API     : http://localhost:8010/docs")
    print("  Twiggy MCP Server       : http://localhost:8011/mcp")
    print("  Genie Agent API         : http://localhost:8012/docs")
    print("============================================================\n")

    while True:
        time.sleep(1)
        for label, proc in PROCS:
            if proc.poll() is not None:
                print(f"[dev.py] Service '{label}' exited with code {proc.returncode}.")
                shutdown_all()


if __name__ == "__main__":
    main()
