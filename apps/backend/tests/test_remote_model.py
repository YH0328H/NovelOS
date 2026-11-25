import json
import sqlite3
import sys
from contextlib import closing
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Thread
from time import monotonic, sleep
from typing import Any
from uuid import uuid4

import pytest

from novelos_api.desktop_identity import DesktopSessions, Profile, _request
from novelos_api.remote_model import RemoteProvider, _retry_after


@pytest.mark.parametrize(
    ("header", "seconds"),
    [
        (None, 0),
        ("invalid", 0),
        (" 0060 ", 60),
        ("Sun, 06 Nov 1994 08:49:37 GMT", 0),
        ("9999999999999999999", float("inf")),
    ],
)
def test_retry_after(header, seconds):
    assert _retry_after(header) == seconds


def test_remote_settings_and_generation(tmp_path: Path) -> None:
    received = []
    statuses = [200, 401, 429, 200, 200, 200, 200, 200, 200]

    class Service(BaseHTTPRequestHandler):
        def do_POST(self) -> None:
            request = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
            received.append((self.path, self.headers.get("Authorization"), request))
            status = statuses.pop(0)
            self.send_response(status)
            self.end_headers()
            if status == 200:
                output: dict[str, Any]
                if len(received) == 1:
                    output = {"connected": True}
                elif len(received) in (4, 8):
                    output = {"text": "A lamp lit the harbor."}
                elif len(received) == 9:
                    output = {"findings": []}
                elif len(received) == 7:
                    output = {
                        "perspective": "Private response",
                        "questions": [],
                        "alternatives": [],
                    }
                else:
                    output = {
                        "findings": [
                            {
                                "detail": "Compare this detail with the plan.",
                                "manuscript_quote": "A lamp lit the harbor.",
                                "source": 0,
                                "source_quote": "Fictional fixture"
                                if len(received) == 5
                                else "Invented",
                            }
                        ]
                    }
                self.wfile.write(
                    json.dumps(
                        {
                            "choices": [
                                {
                                    "finish_reason": "stop",
                                    "message": {
                                        "role": "assistant",
                                        "content": json.dumps(output),
                                    },
                                }
                            ],
                            "usage": {"prompt_tokens": 5, "completion_tokens": 9},
                        }
                    ).encode()
                )

        def log_message(self, *_args: object) -> None:
            pass

    with ThreadingHTTPServer(("127.0.0.1", 0), Service) as service:
        thread = Thread(target=service.serve_forever, daemon=True)
        thread.start()
        sessions = DesktopSessions(Profile(tmp_path.resolve()))
        main, _ = sessions.issue("main", None)
        viewer, _ = sessions.issue("viewer", None, can_write=False)
        another, _ = sessions.issue("another", None)
        settings = {
            "baseUrl": f"http://127.0.0.1:{service.server_port}/v1",
            "model": "test-model",
            "key": "fixture-key",
            "allowWork": False,
            "reviewModel": "test-reviewer",
        }

        def rpc(op: str, *, readonly: Any = False, **args: Any) -> Any:
            return _request(
                sessions,
                {
                    "op": "workspace",
                    "window": "viewer" if readonly else "main",
                    "credential": viewer if readonly else main,
                    "request": {"op": op, **args},
                },
            )

        try:
            assert rpc("model.set", readonly=True, **settings)["error"] == "FORBIDDEN"
            assert rpc("model.set", **settings)["ok"]
            assert rpc("model.get")["data"] == {k: v for k, v in settings.items() if k != "key"}
            assert rpc("model.get", readonly=True)["data"] is None
            assert rpc("model.test", confirmed=False)["error"] == "INVALID_REQUEST"
            assert not received
            assert rpc("model.test", confirmed=True, review=True)["data"] == {
                "model": "test-reviewer"
            }
            assert received[0][:2] == ("/v1/chat/completions", "Bearer fixture-key")
            assert received[0][2]["max_completion_tokens"] == 128
            assert received[0][2]["response_format"] == {"type": "json_object"}
            assert received[0][2]["model"] == "test-reviewer"
            assert (
                received[0][2]["messages"][1]["content"]
                == "Connection check. No project data is included."
            )
            assert rpc("model.test", confirmed=True)["error"] == "MODEL_AUTH"
            assert rpc("model.test", confirmed=True)["error"] == "MODEL_RATE_LIMIT"

            project = rpc("project.create", name="Author data", commandId=str(uuid4()))["data"]
            scope = {"projectId": str(project["project_id"]), "branchId": str(project["branch_id"])}
            chapter = rpc(
                "story.save",
                **scope,
                id=None,
                expected=0,
                commandId=str(uuid4()),
                draft={
                    "kind": "chapter",
                    "title": "Harbor",
                    "notes": "Fictional fixture",
                    "order": 1,
                    "references": {},
                },
            )["data"]
            target = {**scope, "id": chapter["id"], "version": chapter["version"]}
            assert (
                rpc("story.writerStart", **target, brief="Write a lamp")["error"]
                == "MODEL_REMOTE_DISABLED"
            )
            assert len(received) == 3
            assert (
                rpc("model.set", **{**settings, "tokenLimitField": "invalid"})["error"]
                == "INVALID_REQUEST"
            )
            assert rpc("model.set", **{**settings, "jsonMode": "off"})["error"] == "INVALID_REQUEST"
            assert rpc(
                "model.set",
                **{
                    **settings,
                    "allowWork": True,
                    "tokenLimitField": "max_tokens",
                    "jsonMode": False,
                },
            )["ok"]
            assert rpc("model.get")["data"] == {
                **{k: v for k, v in settings.items() if k != "key"},
                "allowWork": True,
                "tokenLimitField": "max_tokens",
                "jsonMode": False,
            }
            assert (
                rpc("story.writerStart", **target, brief="Write a lamp", taskStyle="x" * 1501)[
                    "error"
                ]
                == "INVALID_REQUEST"
            )
            assert len(received) == 3
            run = rpc(
                "story.writerStart", **target, brief="Write a lamp", taskStyle=" Concrete images "
            )["data"]
            job = run["jobId"]
            deadline = monotonic() + 3
            while monotonic() < deadline:
                response = rpc("story.writerPoll", **target, jobId=str(job))
                if response["data"]["status"] == "ready":
                    break
                sleep(0.025)
            assert response["data"]["preview"]["text"] == "A lamp lit the harbor."
            assert response["data"]["preview"]["trace"]["output_tokens"] == 9
            assert response["data"]["preview"]["taskStyle"] == "Concrete images"
            trace = response["data"]["preview"]["trace"]
            expected_tokens = trace["input_tokens"] + trace["output_tokens"]
            assert rpc("budget.global.read")["data"]["usedToday"] == expected_tokens
            assert (
                rpc("budget.project.read", projectId=scope["projectId"])["data"]["usedToday"]
                == expected_tokens
            )
            assert "Fictional fixture" in received[-1][2]["messages"][1]["content"]
            assert received[-1][2]["model"] == "test-model"
            assert received[-1][2]["max_tokens"] > 0
            assert (
                "response_format" not in received[-1][2]
                and "max_completion_tokens" not in received[-1][2]
            )
            assert (
                json.loads(received[-1][2]["messages"][1]["content"])["task_style"]
                == "Concrete images"
            )
            body = "A lamp lit the harbor.\nThe boats stayed ashore."
            assert rpc("story.manuscriptSave", **target, expected=0, content=body)["ok"]
            review_target = {**target, "revision": 1}
            assert rpc("story.continuityStart", readonly=True, **review_target)["error"] == (
                "FORBIDDEN"
            )

            def review():
                started = rpc("story.continuityStart", **review_target)
                assert started["ok"], started
                review_job = started["data"]["jobId"]
                deadline = monotonic() + 3
                while monotonic() < deadline:
                    reply = rpc("story.continuityPoll", **review_target, jobId=str(review_job))
                    if not reply["ok"] or reply["data"]["status"] == "ready":
                        return reply
                    sleep(0.025)
                pytest.fail("Continuity check did not finish")

            checked = review()["data"]["preview"]
            assert checked["trace"]["model"] == "test-reviewer"
            assert received[-1][2]["model"] == "test-reviewer"
            assert checked["revision"] == 1
            assert checked["findings"][0]["source"]["authority"] == "branch_draft"
            assert json.loads(received[-1][2]["messages"][1]["content"])["manuscript"] == body
            assert review()["error"] == "MODEL_EVIDENCE_MISMATCH"
            assert rpc("story.manuscriptRead", **target, revision=None)["data"] == {
                "revision": 1,
                "content": body,
            }
            assert rpc("story.manuscriptSave", **target, expected=1, content="New version")["ok"]
            assert rpc("story.continuityStart", **review_target)["error"] == "CONFLICT"
            assert len(received) == 6

            def public_usage():
                return rpc("runtime.performance", readonly=True, **scope, days=7)["data"][
                    "directCalls"
                ]

            recorded = public_usage()
            assert {row["kind"] for row in recorded} >= {"writer", "continuity"}
            assert sum(row["calls"] for row in recorded if row["kind"] == "continuity") == 2
            assert sum(row["responses"] for row in recorded if row["kind"] == "continuity") == 2
            assert all(row["unsettled"] == 0 for row in recorded)
            assert rpc(
                "workflow.restrictionsSave",
                **scope,
                level="project",
                expected=0,
                denied=["generate_draft", "review_draft"],
            )["ok"]
            before_restricted = rpc("budget.global.read")["data"]["usedToday"]
            review_target["revision"] = 2
            assert review()["error"] == "WORKFLOW_CAPABILITY_RESTRICTED"
            denied_writer = rpc("story.writerStart", **target, brief="Must stay local")
            assert denied_writer["ok"]
            until = monotonic() + 3
            while monotonic() < until:
                denied_result = rpc(
                    "story.writerPoll", **target, jobId=str(denied_writer["data"]["jobId"])
                )
                if not denied_result["ok"] or denied_result["data"]["status"] == "ready":
                    break
                sleep(0.025)
            assert denied_result["error"] == "WORKFLOW_CAPABILITY_RESTRICTED"
            assert len(received) == 6 and public_usage() == recorded
            assert rpc("budget.global.read")["data"]["usedToday"] == before_restricted
            assert rpc("story.manuscriptSave", **target, expected=2, content="Author's draft")["ok"]
            assert rpc(
                "workflow.restrictionsSave", **scope, level="project", expected=1, denied=[]
            )["ok"]
            assert (
                rpc("advisor.start", readonly=True, **scope, question="Private prompt")["error"]
                == "FORBIDDEN"
            )
            consultation = rpc("advisor.start", **scope, question="Private prompt")["data"]
            poll = {**scope, "jobId": str(consultation["jobId"])}
            assert (
                _request(
                    sessions,
                    {
                        "op": "workspace",
                        "window": "another",
                        "credential": another,
                        "request": {"op": "advisor.poll", **poll},
                    },
                )["error"]
                == "NOT_FOUND"
            )
            deadline = monotonic() + 3
            while monotonic() < deadline:
                result = rpc("advisor.poll", **poll)["data"]
                if result["status"] == "ready":
                    break
                sleep(0.025)
            assert result["preview"]["perspective"] == "Private response"
            assert received[-1][2]["messages"][1]["content"] == "Private prompt"
            assert public_usage() == recorded
            assert all(
                item["kind"] != "advisor" for item in rpc("runtime.previewRuns", **scope)["data"]
            )
            assert all(
                item["id"] != str(consultation["jobId"]) and item["kind"] != "advisor"
                for item in rpc("runtime.previewHistory", **scope, before=None)["data"]["items"]
            )
            before = len(received)
            used = rpc("budget.global.read")["data"]["usedToday"]
            assert rpc("budget.global.save", expected=0, dailyTokens=used)["ok"]
            blocked = rpc("story.writerStart", **target, brief="Do not send")
            assert blocked["ok"]
            deadline = monotonic() + 3
            while monotonic() < deadline:
                result = rpc("story.writerPoll", **target, jobId=str(blocked["data"]["jobId"]))
                if not result["ok"] or result["data"]["status"] == "ready":
                    break
                sleep(0.025)
            assert result == {"ok": False, "error": "MODEL_SHARED_BUDGET"}
            assert len(received) == before
            assert public_usage() == recorded
            assert rpc("budget.global.read")["data"]["usedToday"] == used
            assert rpc("budget.global.save", expected=1, dailyTokens=None)["ok"]
            workflow = rpc(
                "workflow.start",
                **target,
                brief="Draft and review",
                commandId=str(uuid4()),
                tokens=65536,
                seconds=30,
            )["data"]["id"]
            deadline = monotonic() + 3
            while monotonic() < deadline:
                item = rpc("workflow.read", **scope, runId=workflow)["data"]
                if item["state"] in ("Reviewing", "Failed"):
                    break
                sleep(0.025)
            assert item["state"] == "Reviewing"
            assert [request["model"] for _, _, request in received[-2:]] == [
                "test-model",
                "test-reviewer",
            ]
            traces = {
                node["node_id"]: node["output"]["trace"]["model"]
                for node in item["attempts"]
                if node["output"] and "trace" in node["output"]
            }
            assert traces == {"write": "test-model", "continuity": "test-reviewer"}
            assert rpc("model.clear")["ok"] and rpc("model.get")["data"] is None
        finally:
            sessions.close()
            service.shutdown()
            thread.join()


@pytest.mark.parametrize(
    "url",
    [
        "http://192.0.2.1/v1",
        "https://user@host.test/v1",
        "https://host.test/v1?key=secret",
        "https://host.test/v1/../foo",
    ],
)
def test_remote_endpoint_cannot_embed_credentials_or_use_cleartext_externally(url: str) -> None:
    with pytest.raises(ValueError):
        RemoteProvider(url, "fixture-key", "model", False)


@pytest.mark.skipif(sys.platform != "win32", reason="Windows user credential protection")
def test_saved_model_is_encrypted_and_requires_fresh_session_permission(tmp_path: Path) -> None:
    profile = Profile(tmp_path.resolve())
    session = DesktopSessions(profile)
    credentials = {"main": session.issue("main", None)[0]}
    settings = {
        "baseUrl": "https://fixture.test/v1",
        "model": "fiction-fixture",
        "allowWork": True,
        "tokenLimitField": "max_tokens",
        "jsonMode": False,
    }
    key = "local-model-credential-fixture-not-real"

    def call(op, *, window="main", **args):
        return _request(
            session,
            {
                "op": "workspace",
                "window": window,
                "credential": credentials[window],
                "request": {"op": op, **args},
            },
        )

    try:
        assert call("model.set", **settings, key=key, remember=True)["ok"]
        assert call("model.saved")["data"] == settings | {"allowWork": False}
        with closing(sqlite3.connect(tmp_path / "desktop-identity.sqlite3")) as database:
            blob = database.execute("SELECT blob FROM remote_credential").fetchone()[0]
            assert key.encode() not in blob
        assert key.encode() not in (tmp_path / "desktop-identity.sqlite3").read_bytes()
        session.close()
        session = DesktopSessions(Profile(tmp_path.resolve()))
        credentials = {
            window: session.issue(window, None, can_write=window != "viewer")[0]
            for window in ("main", "another", "viewer")
        }
        assert call("model.get")["data"] is None
        assert call("model.saved", window="viewer")["data"] == settings | {"allowWork": False}
        assert call("model.activate", window="viewer", allowWork=True)["error"] == "FORBIDDEN"
        assert call("model.forget", window="viewer")["error"] == "FORBIDDEN"
        assert call("model.activate", allowWork=False)["data"] == settings | {"allowWork": False}
        lease = session.preview_lease("main", credentials["main"])
        with pytest.raises(RuntimeError, match="MODEL_REMOTE_DISABLED"):
            session.remote_gateway(lease)
        assert call("model.activate", window="another", allowWork=True)["data"] == settings
        assert call("model.get", window="another")["data"] == settings
        assert call("model.forget")["ok"]
        assert call("model.get", window="another")["data"] is None
        assert call("model.get")["data"] is None
        assert call("model.saved")["data"] is None
    finally:
        session.close()


def test_output_truncation_and_reasoning_token_bounds(tmp_path: Path) -> None:
    from novelos_api.model_gateway import GenerationRequest, ModelError

    default_req = GenerationRequest("Return JSON", "Input", {"type": "object"})
    assert default_req.max_output_tokens == 4096
    assert (
        GenerationRequest(
            "Return JSON", "Input", {"type": "object"}, max_output_tokens=16_384
        ).max_output_tokens
        == 16_384
    )
    with pytest.raises(ValueError, match="Invalid generation request"):
        GenerationRequest("Return JSON", "Input", {"type": "object"}, max_output_tokens=16_385)

    class TruncatingService(BaseHTTPRequestHandler):
        def do_POST(self) -> None:
            self.rfile.read(int(self.headers["Content-Length"]))
            self.send_response(200)
            self.end_headers()
            self.wfile.write(
                json.dumps(
                    {
                        "choices": [
                            {
                                "finish_reason": "length",
                                "message": {
                                    "role": "assistant",
                                    "reasoning_content": "thinking...",
                                },
                            }
                        ],
                        "usage": {"prompt_tokens": 100, "completion_tokens": 4096},
                    }
                ).encode()
            )

        def log_message(self, *_args: object) -> None:
            pass

    server = ThreadingHTTPServer(("127.0.0.1", 0), TruncatingService)
    thread = Thread(target=server.serve_forever, daemon=True)
    thread.start()
    session = DesktopSessions(Profile(tmp_path.resolve()))
    try:
        provider = RemoteProvider(
            f"http://127.0.0.1:{server.server_address[1]}/v1",
            "secret-key",
            "reasoning-model",
            True,
        )
        with pytest.raises(ModelError, match="MODEL_OUTPUT_TRUNCATED"):
            provider.generate(default_req)

        credential, _ = session.issue("main", None)
        base = {"op": "workspace", "window": "main", "credential": credential}
        assert _request(
            session,
            {
                **base,
                "request": {
                    "op": "model.set",
                    "baseUrl": f"http://127.0.0.1:{server.server_address[1]}/v1",
                    "model": "reasoning-model",
                    "key": "secret-key",
                    "allowWork": True,
                },
            },
        )["ok"]
        tested = _request(session, {**base, "request": {"op": "model.test", "confirmed": True}})
        assert tested == {"ok": False, "error": "MODEL_OUTPUT_TRUNCATED"}
    finally:
        session.close()
        server.shutdown()
        server.server_close()


def test_fenced_connection_check_and_invalid_response_passthrough(tmp_path: Path) -> None:
    replies = ['```json\n{"connected": true}\n```', "not valid json"]

    class FenceService(BaseHTTPRequestHandler):
        def do_POST(self) -> None:
            self.rfile.read(int(self.headers["Content-Length"]))
            content = replies.pop(0)
            self.send_response(200)
            self.end_headers()
            self.wfile.write(
                json.dumps(
                    {
                        "choices": [
                            {
                                "finish_reason": "stop",
                                "message": {"role": "assistant", "content": content},
                            }
                        ],
                        "usage": {"prompt_tokens": 10, "completion_tokens": 5},
                    }
                ).encode()
            )

        def log_message(self, *_args: object) -> None:
            pass

    server = ThreadingHTTPServer(("127.0.0.1", 0), FenceService)
    thread = Thread(target=server.serve_forever, daemon=True)
    thread.start()
    session = DesktopSessions(Profile(tmp_path.resolve()))
    try:
        credential, _ = session.issue("main", None)
        base = {"op": "workspace", "window": "main", "credential": credential}
        assert _request(
            session,
            {
                **base,
                "request": {
                    "op": "model.set",
                    "baseUrl": f"http://127.0.0.1:{server.server_address[1]}/v1",
                    "model": "compat-model",
                    "key": "secret-key",
                    "allowWork": False,
                    "jsonMode": False,
                },
            },
        )["ok"]
        first = _request(session, {**base, "request": {"op": "model.test", "confirmed": True}})
        assert first == {"ok": True, "data": {"model": "compat-model"}}
        second = _request(session, {**base, "request": {"op": "model.test", "confirmed": True}})
        assert second == {"ok": False, "error": "MODEL_INVALID_RESPONSE"}
    finally:
        session.close()
        server.shutdown()
        server.server_close()
