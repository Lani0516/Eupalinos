#!/usr/bin/env python3
"""Launch an idle release app with disposable SQLite state; include WebKit XPC services."""
import argparse
import ctypes as C
import json
import os
from pathlib import Path
import plistlib
import re
import signal
import sqlite3
import statistics
import subprocess
import tempfile
import time

lib = C.CDLL("/usr/lib/libproc.dylib")


class Usage(C.Structure):
    _fields_ = [("uuid", C.c_byte * 16)] + [(x, C.c_uint64) for x in (
        "user", "system", "idle_wakeups", "interrupt_wakeups", "pageins",
        "wired", "resident", "footprint", "start", "exit")]


def coalition(pid):
    info = (C.c_uint64 * 5)()
    size = C.sizeof(info)
    return info[0] if lib.proc_pidinfo(pid, 20, 0, C.byref(info), size) == size else None


def processes():
    raw = subprocess.check_output(["ps", "-axo", "pid=,comm="], text=True)
    return [(int(p), name) for line in raw.splitlines()
            if len(fields := line.strip().split(None, 1)) == 2 for p, name in [fields]]


def family(pid):
    key = coalition(pid)
    if not key:
        raise RuntimeError("Cannot identify app coalition")
    sample = []
    for member, name in processes():
        if coalition(member) != key:
            continue
        u = Usage()
        if lib.proc_pid_rusage(member, 0, C.byref(u)) != 0:
            raise RuntimeError(f"Unreadable process {member}")
        sample.append({"process": Path(name).name, "pid": member, "MiB": round(u.footprint / 2**20, 2)})
    if not any("WebContent" in p["process"] for p in sample):
        raise RuntimeError("Sample omitted the WebContent process")
    return sample


def measure(bundle, seconds, fixture=None):
    binary = bundle / "Contents/MacOS" / plistlib.loads((bundle / "Contents/Info.plist").read_bytes())["CFBundleExecutable"]
    if any(name == str(binary) for _, name in processes()):
        raise RuntimeError("Close the measured instance before starting a benchmark")
    with tempfile.TemporaryDirectory(prefix="conductor-pro-bench-") as temp:
        if fixture:
            # Import only a disposable desktop QA profile. Always open a local chat.
            if not (fixture / "first-pass").is_file() or not (fixture / "fixture-agent").is_file():
                raise ValueError("Expected a native test fixture directory")
            with sqlite3.connect(f"file:{fixture / 'workspace.sqlite3'}?mode=ro", uri=True) as source, sqlite3.connect(Path(temp, "workspace.sqlite3")) as target:
                source.backup(target)
                space, root, chat = target.execute(
                    "SELECT roots.space, roots.id, chats.id FROM roots JOIN chats ON chats.root=roots.id "
                    "WHERE EXISTS (SELECT 1 FROM messages WHERE chat=chats.id AND role='assistant') "
                    "ORDER BY chats.rowid LIMIT 1").fetchone()
                target.execute("INSERT OR REPLACE INTO settings VALUES('location',?)",
                               [json.dumps(dict(space=space, root=root, chat=chat, screen="chat"))])
        # A real user account is unnecessary for idle measurements.
        bench_bin = Path(temp, "bench-bin")
        bench_bin.mkdir()
        gh = bench_bin / "gh"
        gh.write_text("#!/bin/sh\nexit 1\n")
        gh.chmod(0o700)
        with sqlite3.connect(Path(temp, "workspace.sqlite3")) as target:
            target.execute("CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY,value TEXT NOT NULL)")
            target.execute("INSERT OR REPLACE INTO settings VALUES('onboarding','1')")
        log = Path(temp, "startup.log")
        start = time.monotonic()
        subprocess.run(["open", "-n", "-g", "-a", str(bundle), "--env",
                        f"CONDUCTOR_PRO_DATA_DIR={temp}", "--env", "CONDUCTOR_PRO_TIMING=1", "--env", f"PATH={bench_bin}:/usr/bin:/bin:/usr/sbin:/sbin",
                        "--stderr", str(log)], check=True)
        pid = None
        try:
            while time.monotonic() - start < 20:
                if not pid:
                    pid = next((p for p, n in processes() if n == str(binary)), None)
                timings = re.search(r"workspace-ready-ms=(\d+)", log.read_text(errors="replace") if log.exists() else "")
                if pid and timings:
                    break
                time.sleep(.03)
            else:
                raise RuntimeError("UI readiness marker timed out: " + (log.read_text() if log.exists() else ""))
            wall = round((time.monotonic() - start) * 1000)
            samples = []
            for _ in range(seconds):
                time.sleep(1)
                samples.append(family(pid))
            values = [sum(x["MiB"] for x in group) for group in samples]
            return {"launch_observed_ms": wall, "main_to_ready_ms": int(timings[1]),
                    "family_median_MiB": round(statistics.median(values), 2),
                    "family_max_MiB": round(max(values), 2), "last_sample": samples[-1]}
        finally:
            if pid and (pid, str(binary)) in processes():
                os.kill(pid, signal.SIGTERM)
                for _ in range(50):
                    if (pid, str(binary)) not in processes():
                        break
                    time.sleep(.05)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("bundle", type=Path)
    parser.add_argument("--runs", type=int, default=3)
    parser.add_argument("--seconds", type=int, default=5)
    parser.add_argument("--fixture", type=Path, help="Local chat from a disposable native QA run")
    args = parser.parse_args()
    print(json.dumps([measure(args.bundle.resolve(), args.seconds, args.fixture) for _ in range(args.runs)], indent=2))
