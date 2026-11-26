"""Codex JSONL fixture that executes the desktop-supplied MCP configuration over stdio."""
import base64
import json
import os
from pathlib import Path
import struct
import subprocess
import sys
import time

from stdio_client import Client


def server_command(arguments):
    prefix = "mcp_servers.conductor_pro={command="
    entries = [v[len(prefix):] for i, v in enumerate(arguments)
               if i and arguments[i - 1] == "-c" and v.startswith(prefix)]
    assert len(entries) == 1, "Expected exactly one per-chat MCP server"
    server, end = json.JSONDecoder().raw_decode(entries[0])
    assert entries[0][end:].startswith(",args=")
    args, _ = json.JSONDecoder().raw_decode(entries[0][end + len(",args="):])
    path = Path(server)
    assert path.parent.parent.parent.suffix == ".app" and path.parent.name == "MacOS"
    assert args[:2] == ["--workspace-tools", "--desktop-chat"] and len(args) == 5
    return [server, *args]


def emit(event):
    print(json.dumps(event), flush=True)


def exercise(prompt, argv):
    checkout = Path(os.environ["CONDUCTOR_WORKSPACE_PATH"]).resolve()
    data = Path(os.environ["CONDUCTOR_PRO_DATA_DIR"])
    sequence = 0
    with Client(server_command(argv)) as client:
        def invoke(name, arguments=None, *, fail=False):
            nonlocal sequence
            sequence += 1
            item = {"id": f"mcp-{sequence}", "type": "mcp_tool_call", "server": "conductor_pro",
                    "tool": name, "arguments": arguments or {}, "status": "in_progress"}
            emit({"type": "item.started", "item": item})
            result = client.call(name, arguments, fail=fail)
            emit({"type": "item.completed", "item": {**item, "status": "failed" if fail else "completed",
                                                     "result": {"content": result.get("content", [])}}})
            return result

        info = invoke("workspace_info")["structuredContent"]
        assert info["workspace"] == str(checkout) and info["previewPort"] == int(os.environ["CONDUCTOR_PORT"])
        if prompt == "Inspect workspace tools in Plan":
            assert info["readOnly"] and client.names() == {"workspace_info", "read_run"}
            invoke("start_run", fail=True)
            invoke("capture_web_preview", {"path": "/workspace-preview.html"}, fail=True)
            return "Plan exposes workspace_info and read_run."
        assert not info["readOnly"] and info["hasRunAction"]
        assert client.names() == {"workspace_info", "start_run", "read_run", "capture_run_window",
                                  "capture_web_preview", "stop_run"}
        if prompt == "Check the occupied Run action":
            error = invoke("start_run", fail=True)
            assert "already active" in error["content"][0]["text"]
            return "The terminal already owns this repository's Run action."

        assert invoke("start_run")["structuredContent"]["state"] == "running"
        try:
            for _ in range(65):
                report = invoke("read_run")["structuredContent"]
                if "preview-ready desktop-env-ok" in report["output"]:
                    break
                if report["state"] == "exited":
                    raise RuntimeError(report)
                time.sleep(0.3)
            else:
                raise RuntimeError(f"The fixture server did not start: {report}")
            if prompt == "Hold the workspace test program":
                emit({"type": "item.completed", "item": {"type": "agent_message",
                      "text": "The test program is ready for cancellation."}})
                time.sleep(30)
                raise AssertionError("Chat cancellation did not stop the fixture")
            result = invoke("capture_web_preview", {"path": "/workspace-preview.html", "width": 720, "height": 400})
            location, image = result["content"]
            assert image["type"] == "image" and image["mimeType"] == "image/png"
            png = base64.b64decode(image["data"], validate=True)
            saved = (checkout / location["text"]).resolve()
            assert saved.parent == checkout / ".context" / "screenshots"
            assert saved.read_bytes() == png and struct.unpack(">II", png[16:24]) == (720, 400)
            subprocess.run(["git", "check-ignore", "-q", "--", location["text"]], cwd=checkout, check=True)
            (data / "workspace-tools-preview.png").write_bytes(png)
        finally:
            assert invoke("stop_run")["structuredContent"]["state"] == "exited"
        return f"Captured the workspace preview at {location['text']}. The Run action has stopped."


if __name__ == "__main__":
    answer = exercise(sys.argv[1], sys.argv[2:])
    emit({"type": "item.completed", "item": {"type": "agent_message", "text": answer}})
