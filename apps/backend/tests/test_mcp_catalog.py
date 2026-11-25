from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from json import dumps, loads
from threading import Thread
from typing import Any

import pytest

from novelos_api.mcp_catalog import ToolChanged, call_tool, discover_catalog


def test_discovery_and_authorized_call_recheck_the_tool_and_close_the_session():
    observed = []
    schema: dict[str, Any] = {}

    class Server(BaseHTTPRequestHandler):
        def do_POST(self):
            request = loads(self.rfile.read(int(self.headers["Content-Length"])))
            method = request["method"]
            observed.append((method, request["params"], self.headers.get("Mcp-Session-Id")))
            if method == "notifications/initialized":
                self.send_response(202)
                self.end_headers()
                return
            result: dict[str, Any]
            if method == "initialize":
                result = {
                    "protocolVersion": "2025-06-18",
                    "serverInfo": {"name": "Local catalog", "version": "1"},
                    "capabilities": {"tools": {}},
                }
            elif method == "tools/list":
                result = {
                    "tools": [
                        {
                            "name": "second" if request["params"] else "first",
                            "inputSchema": schema,
                            "annotations": {"readOnlyHint": True},
                        }
                    ]
                }
                if not request["params"]:
                    result["nextCursor"] = "next"
            elif method == "tools/call":
                result = {
                    "content": [{"type": "text", "text": "Found"}],
                    "structuredContent": {"count": 1},
                }
            else:
                self.send_error(400)
                return
            payload = dumps({"jsonrpc": "2.0", "id": request["id"], "result": result}).encode()
            self.send_response(200)
            if method == "initialize":
                self.send_header("Mcp-Session-Id", "test-session")
                self.send_header("Content-Type", "application/json")
            else:
                self.send_header("Content-Type", "text/event-stream")
                payload = b"data: " + payload + b"\n\n"
            self.send_header("Content-Length", str(len(payload)))
            self.end_headers()
            self.wfile.write(payload)

        def do_DELETE(self):
            observed.append(("DELETE", {}, self.headers.get("Mcp-Session-Id")))
            self.send_response(200)
            self.end_headers()

    with ThreadingHTTPServer(("127.0.0.1", 0), Server) as server:
        worker = Thread(target=server.serve_forever, daemon=True)
        worker.start()
        try:
            endpoint = f"http://127.0.0.1:{server.server_port}/mcp"
            catalog = discover_catalog(endpoint)
            discovery = observed[:]
            assert all(method != "tools/call" for method, _, _ in discovery)
            revision = catalog["tools"][1]["revision"]
            args = {"query": "harbor"}
            assert call_tool(endpoint, "second", revision, args) == {
                "isError": False,
                "text": ["Found"],
                "structuredContent": {"count": 1},
            }
            assert observed[-2:] == [
                ("tools/call", {"name": "second", "arguments": args}, "test-session"),
                ("DELETE", {}, "test-session"),
            ]
            schema["required"] = ["different"]
            before = len(observed)
            with pytest.raises(ToolChanged):
                call_tool(endpoint, "second", revision, args)
            assert all(method != "tools/call" for method, _, _ in observed[before:])
        finally:
            server.shutdown()
            worker.join()
    assert catalog["protocol"] == "2025-06-18"
    assert [tool["name"] for tool in catalog["tools"]] == ["first", "second"]
    assert not catalog["truncated"]
    assert discovery[0][0] == "initialize" and discovery[0][2] is None
    assert discovery[1:] == [
        ("notifications/initialized", {}, "test-session"),
        ("tools/list", {}, "test-session"),
        ("tools/list", {"cursor": "next"}, "test-session"),
        ("DELETE", {}, "test-session"),
    ]


@pytest.mark.parametrize(
    "endpoint",
    [
        "https://127.0.0.1:1234/mcp",
        "http://localhost:1234/mcp",
        "http://127.0.0.1:1234@192.0.2.1/mcp",
        "http://127.0.0.1:1234/mcp?key=a",
    ],
)
def test_discovery_rejects_nonliteral_or_credentialed_endpoints(endpoint):
    with pytest.raises(ValueError):
        discover_catalog(endpoint)
