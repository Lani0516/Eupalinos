"""Drive the public MCP stdio transport against a disposable checkout and a real localhost app."""
import argparse
import base64
import json
import os
from pathlib import Path
import shlex
import signal
import socket
import sqlite3
import struct
import subprocess
import sys
import tempfile
import time


from stdio_client import Client


def wait_for(predicate):
    deadline = time.monotonic() + 6
    while time.monotonic() < deadline:
        value = predicate()
        if value:
            return value
        time.sleep(0.04)
    raise AssertionError("Timed out waiting for the run")


def exited(pid):
    try:
        os.kill(pid, 0)
        return False
    except ProcessLookupError:
        return True


def workflow(executable, root, record):
    def connect(*options):
        return Client([executable, "--workspace-tools", "--workspace", root, *options])
    (root / "test_app.py").write_text('''
from http.server import BaseHTTPRequestHandler, HTTPServer
import os
from pathlib import Path

class Page(BaseHTTPRequestHandler):
    def do_GET(self):
        if self.path == "/leave":
            self.send_response(302)
            self.send_header("Location", "http://localhost:1/outside")
            self.end_headers()
            return
        if self.path != "/test":
            self.send_error(404)
            return
        page = """<!doctype html><meta charset="utf-8"><title>Workspace test</title>
        <style>body{margin:48px;background:#173237;color:white;font:24px system-ui}
        output{display:block;padding:16px 20px;background:#b6efcd;color:#12372e;width:max-content}</style>
        <h1>Workspace test</h1><output>Waiting for JavaScript</output>
        <script>document.querySelector('output').textContent='Test app is running'</script>"""
        self.send_response(200)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.end_headers()
        self.wfile.write(page.encode())

server = HTTPServer(("127.0.0.1", int(os.environ["CONDUCTOR_PORT"])), Page)
Path("pid").write_text(str(os.getpid()))
print("ready in " + os.getcwd(), flush=True)
server.serve_forever()
''')
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = str(sock.getsockname()[1])
    command = f"exec {shlex.quote(sys.executable)} -u test_app.py"
    expected = {"workspace_info", "start_run", "read_run", "stop_run"}
    if sys.platform == "darwin":
        expected |= {"capture_web_preview", "capture_run_window"}
    with connect("--port", port, "--run-action", command) as client:
        assert client.names() == expected
        info = client.call("workspace_info")["structuredContent"]
        assert info["workspace"] == str(root) and info["previewPort"] == int(port)
        client.call("unknown", fail=True)
        client.call("start_run", {"command": "false"}, fail=True)
        assert client.call("read_run")["structuredContent"]["state"] == "idle"
        assert client.call("start_run")["structuredContent"]["state"] == "running"
        wait_for(lambda: "ready in " + str(root) in client.call("read_run")["structuredContent"]["output"])
        pid = int((root / "pid").read_text())
        client.call("start_run")
        assert int((root / "pid").read_text()) == pid
        if sys.platform == "darwin":
            # This action runs a web server. Even with screen access it has no window.
            client.call("capture_run_window", fail=True)
            for path in ["https://example.invalid", "//localhost:1/", "/missing", "/leave"]:
                client.call("capture_web_preview", {"path": path}, fail=True)
            result = client.call("capture_web_preview", {"path": "/test", "width": 720, "height": 400})
            name, image = result["content"]
            assert name["type"] == "text" and image["mimeType"] == "image/png"
            path = (root / name["text"]).resolve()
            assert path.parent == root / ".context" / "screenshots"
            png = base64.b64decode(image["data"], validate=True)
            assert png == path.read_bytes() and png.startswith(b"\x89PNG\r\n\x1a\n")
            assert struct.unpack(">II", png[16:24]) == (720, 400)
            if record:
                record.write_bytes(png)
            screenshots = path.parent
            screenshots.rename(root / "previous-shots")
            with tempfile.TemporaryDirectory() as outside:
                screenshots.symlink_to(outside, target_is_directory=True)
                client.call("capture_web_preview", {"path": "/test"}, fail=True)
                assert not list(Path(outside).iterdir())
                screenshots.unlink()
        stopped = client.call("stop_run")["structuredContent"]
        assert stopped["state"] == "exited" and stopped["signal"] is not None
        wait_for(lambda: exited(pid))
        client.call("start_run")
        wait_for(lambda: int((root / "pid").read_text()) != pid)
        pid = int((root / "pid").read_text())
    wait_for(lambda: exited(pid))  # EOF from the host also reaps the action.
    if sys.platform == "darwin":
        with connect("--port", port, "--run-action", "sleep 1; " + command) as client:
            client.call("start_run")
            result = client.call("capture_web_preview", {"path": "/test"})
            assert result["content"][1]["mimeType"] == "image/png"
    with connect("--read-only", "--port", port, "--run-action", command) as client:
        assert client.names() == {"workspace_info", "read_run"}
        for tool in expected - client.names():
            client.call(tool, fail=True)
    with connect() as client:
        assert client.names() == {"workspace_info", "read_run"}
    with connect("--run-action", "head -c 40000 /dev/zero | tr '\\0' x; echo end >&2; exit 7") as client:
        client.call("start_run")
        def final_status():
            report = client.call("read_run")["structuredContent"]
            return report if report["state"] == "exited" else None
        report = wait_for(final_status)
        assert report["exitCode"] == 7 and report["output"].endswith("end\n"), report
        assert len(report["output"]) == 32768 and report["omittedBytes"] == 40004 - 32768
    with connect("--run-action", "sleep 180 & echo $! > child-pid; echo $$ > signal-pid; wait") as client:
        client.call("start_run")
        wait_for(lambda: (root / "signal-pid").exists())
        pid = int((root / "signal-pid").read_text())
        child_pid = int((root / "child-pid").read_text())
        client.proc.send_signal(signal.SIGTERM)
        assert client.proc.wait(timeout=4) == 0
        wait_for(lambda: exited(pid))
        wait_for(lambda: exited(child_pid))

def desktop_launchers(executable, root):
    # Exercise the desktop's real argv/env/SQLite contract using isolated stand-ins for paid CLIs.
    data = root / 'app data "QA"'
    data.mkdir()
    with sqlite3.connect(data / "workspace.sqlite3") as db:
        db.executescript("CREATE TABLE repos(id, action); CREATE TABLE roots(repo, space, path);")
        db.execute("INSERT INTO repos VALUES (?,?)", ("repo", "echo action-from-desktop"))
        db.execute("INSERT INTO roots VALUES (?,?,?)", ("repo", "our-space", str(root)))
    bin_dir = root / "fixture-cli"
    bin_dir.mkdir()
    env = dict(os.environ, PATH=str(bin_dir) + os.pathsep + os.environ["PATH"],
               CONDUCTOR_PRO_DATA_DIR=str(data), CONDUCTOR_WORKSPACE_PATH=str(root),
               CONDUCTOR_WORKSPACE_ID="our-space", CONDUCTOR_PORT="14000",
               OPENCODE_CONFIG_CONTENT='{"autoupdate":false, /* keep */ "mcp":{"existing":{"enabled":false}},}')
    for provider in ["codex", "claude", "opencode"]:
        stub = bin_dir / provider
        stub.write_text('#!/usr/bin/env python3\nimport json, os, sys\n'
                        'print(json.dumps([sys.argv[1:], os.getenv("OPENCODE_CONFIG_CONTENT")]))\n')
        stub.chmod(0o700)
        launcher = executable.with_name("conductor-pro-" + provider)

        def invoke(args):
            return json.loads(subprocess.check_output([launcher, *args], cwd=root, env=env, timeout=5))

        assert invoke(["--version"])[0] == ["--version"]
        for plan in [False, True]:
            if provider == "codex":
                args = ["--sandbox", "read-only" if plan else "workspace-write", "exec", "resume", "--json", "session", "-"]
                forwarded, _ = invoke(args)
                assert forwarded[0] == "-c" and forwarded[2:] == args
                prefix = "mcp_servers.conductor_pro={command="
                assert forwarded[1].startswith(prefix)
                config = forwarded[1][len(prefix):]
                server, end = json.JSONDecoder().raw_decode(config)
                assert config[end:].startswith(",args=") and config.endswith("}")
                rest = config[end + len(",args="):]
                server_args, end = json.JSONDecoder().raw_decode(rest)
                assert rest[end:].startswith(",env_vars=")
                assert "CONDUCTOR_WORKSPACE_ID" in json.loads(rest[end + len(",env_vars="):-1])
            elif provider == "claude":
                args = ["-p", "--output-format", "stream-json", "--permission-mode", "plan" if plan else "default"]
                forwarded, _ = invoke(args)
                assert forwarded[0] == "--mcp-config" and forwarded[2:] == args
                config = json.loads(forwarded[1])["mcpServers"]["conductor_pro"]
                assert config["env"]["CONDUCTOR_WORKSPACE_ID"] == "our-space"
                server, server_args = config["command"], config["args"]
            else:
                args = ["run", "--format", "json", *(["--agent", "plan"] if plan else []), "--", "--agent plan"]
                forwarded, inline = invoke(args)
                assert forwarded == args
                config = json.loads(inline)
                assert config["mcp"]["existing"] == {"enabled": False} and config["autoupdate"] is False
                assert config["mcp"]["conductor_pro"]["environment"]["CONDUCTOR_PORT"] == "14000"
                server, *server_args = config["mcp"]["conductor_pro"]["command"]
            with Client([server, *server_args]) as client:
                assert client.call("workspace_info")["structuredContent"]["readOnly"] is plan
                if plan:
                    client.call("start_run", fail=True)
                else:
                    client.call("start_run")
                    wait_for(lambda: "action-from-desktop" in client.call("read_run")["structuredContent"]["output"])
    invalid = subprocess.run([executable, "--workspace", root, "--desktop-context",
                              data / "workspace.sqlite3", "different-space"],
                             input=b"", capture_output=True, timeout=3)
    assert invalid.returncode != 0 and b"Cannot resolve this desktop checkout" in invalid.stderr


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("executable", type=Path)
    parser.add_argument("--record", type=Path)
    args = parser.parse_args()
    with tempfile.TemporaryDirectory(prefix="workspace 測試 ") as temp:
        executable, root = args.executable.resolve(), Path(temp).resolve()
        workflow(executable, root, args.record)
        desktop_launchers(executable, root)
    print("MCP discovery, runs, scoped screenshots, cleanup and three desktop launchers passed.")
