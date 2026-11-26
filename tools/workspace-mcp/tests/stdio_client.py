"""Minimal stdio client shared by the tool and native desktop integration tests."""
import json
import os
import select
import subprocess


class Client:
    def __init__(self, argv):
        environment = os.environ.copy()
        for variable in ("CONDUCTOR_PRO_RUN_ACTION", "CONDUCTOR_PORT", "CONDUCTOR_PRO_TOOLS_READ_ONLY"):
            environment.pop(variable, None)
        self.proc = subprocess.Popen(
            argv,
            stdin=subprocess.PIPE, stdout=subprocess.PIPE, env=environment,
        )
        self.sequence = 0

    def __enter__(self):
        initialized = self.request("initialize", {
            "protocolVersion": "2025-11-25", "capabilities": {},
            "clientInfo": {"name": "workspace-qa", "version": "1"},
        })
        assert initialized["result"]["protocolVersion"] == "2025-11-25", initialized
        assert "tools" in initialized["result"]["capabilities"]
        self.send({"jsonrpc": "2.0", "method": "notifications/initialized"})
        return self

    def __exit__(self, *args):
        self.proc.stdin.close()
        try:
            code = self.proc.wait(timeout=5)
            if not args[0]:
                assert code == 0, code
        finally:
            if self.proc.poll() is None:
                self.proc.kill()
                self.proc.wait()
            self.proc.stdout.close()

    def send(self, message):
        self.proc.stdin.write(json.dumps(message).encode() + b"\n")
        self.proc.stdin.flush()

    def request(self, method, params=None):
        self.sequence += 1
        msg = {"jsonrpc": "2.0", "id": self.sequence, "method": method}
        if params is not None:
            msg["params"] = params
        self.send(msg)
        while select.select([self.proc.stdout], [], [], 28)[0]:
            line = self.proc.stdout.readline()
            assert line, f"MCP process exited during {method}"
            reply = json.loads(line)
            if reply.get("id") == self.sequence:
                return reply
        raise AssertionError(f"MCP timeout during {method}")

    def names(self):
        return {tool["name"] for tool in self.request("tools/list")["result"]["tools"]}

    def call(self, name, arguments=None, *, fail=False):
        reply = self.request("tools/call", {"name": name, "arguments": arguments or {}})
        result = reply.get("result", {})
        failed = bool(reply.get("error") or result.get("isError"))
        assert failed == fail, (name, reply.get("error") or str(result)[:900])
        return result
