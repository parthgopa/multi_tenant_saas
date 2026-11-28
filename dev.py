#!/usr/bin/env python3
"""One-command local development launcher for NovaMarket (all 4 services in 1 terminal).

Usage:
    python3 dev.py                # Starts commerce_api, mcp_gateway, agent_api, and frontend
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
    "commerce": "\033[36m",  # Cyan
    "gateway": "\033[35m",   # Magenta
    "agent": "\033[33m",     # Yellow
    "frontend": "\033[32m",  # Green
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
        sys.stdout.write(f"{color}[{label:8s}]{reset} {line}")
        sys.stdout.flush()


def wait_for_health(name: str, url: str, timeout: float = 30.0) -> None:
    deadline = time.time() + timeout
    while time.time() < deadline:
        try:
            with urllib.request.urlopen(url, timeout=2) as resp:
                if resp.status == 200:
                    print(f"[dev.py  ] {name} is ready ({url})")
                    return
        except Exception:
            time.sleep(0.4)
    print(f"[dev.py  ] Warning: {name} did not respond on {url} within {timeout}s")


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
    print("\n[dev.py  ] Shutting down all services...")
    for label, proc in reversed(PROCS):
        if proc.poll() is None:
            proc.terminate()
    deadline = time.time() + 5
    for label, proc in PROCS:
        while proc.poll() is None and time.time() < deadline:
            time.sleep(0.1)
        if proc.poll() is None:
            proc.kill()
    print("[dev.py  ] All services stopped cleanly.")
    sys.exit(0)


def main() -> None:
    parser = argparse.ArgumentParser(description="Start all NovaMarket dev services in one command.")
    parser.add_argument("--backend-only", action="store_true", help="Run only the 3 Python backend services.")
    args = parser.parse_args()

    signal.signal(signal.SIGINT, shutdown_all)
    signal.signal(signal.SIGTERM, shutdown_all)

    py = sys.executable

    print("[dev.py  ] Starting Commerce API on :8010 ...")
    start_service(
        "commerce",
        [py, "-m", "uvicorn", "main:app", "--app-dir", "commerce_api", "--host", "0.0.0.0", "--port", "8010", "--reload"],
        ROOT,
    )
    wait_for_health("Commerce API", "http://127.0.0.1:8010/health")

    print("[dev.py  ] Starting MCP Gateway on :8011 ...")
    start_service(
        "gateway",
        [py, "-m", "uvicorn", "main:app", "--app-dir", "mcp_gateway", "--host", "0.0.0.0", "--port", "8011", "--reload"],
        ROOT,
    )
    wait_for_health("MCP Gateway", "http://127.0.0.1:8011/health")

    print("[dev.py  ] Starting Agent API on :8012 ...")
    start_service(
        "agent",
        [py, "-m", "uvicorn", "main:app", "--app-dir", "agent_api", "--host", "0.0.0.0", "--port", "8012", "--reload"],
        ROOT,
    )
    wait_for_health("Agent API", "http://127.0.0.1:8012/health")

    if not args.backend_only:
        print("[dev.py  ] Starting React Frontend on :5173 ...")
        start_service("frontend", ["npm", "run", "dev"], ROOT / "frontend")

    print("\n============================================================")
    print("  NovaMarket Local Stack Running (Press Ctrl+C to stop all)")
    if not args.backend_only:
        print("  Storefront & Seller Hub : http://localhost:5173")
    print("  Commerce API            : http://localhost:8010/docs")
    print("  MCP Gateway             : http://localhost:8011/docs")
    print("  Agent API               : http://localhost:8012/docs")
    print("============================================================\n")

    while True:
        time.sleep(1)
        for label, proc in PROCS:
            if proc.poll() is not None:
                print(f"[dev.py  ] Service '{label}' exited with code {proc.returncode}.")
                shutdown_all()


if __name__ == "__main__":
    main()
