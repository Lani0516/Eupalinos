"""Serve the disposable checkout on its assigned address without consulting a DNS server."""
from http.server import SimpleHTTPRequestHandler
import os
from socketserver import TCPServer


class LoopbackServer(TCPServer):
    allow_reuse_address = True


with LoopbackServer(("127.0.0.1", int(os.environ["CONDUCTOR_PORT"])), SimpleHTTPRequestHandler) as server:
    print("preview-ready " + os.environ["WORKSPACE_MCP_QA_MARKER"], flush=True)
    server.serve_forever()
