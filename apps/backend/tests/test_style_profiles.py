from pathlib import Path
from uuid import uuid4

from novelos_api.desktop_identity import DesktopSessions, Profile, _request


def test_style_is_author_confirmed_scoped_frozen_and_versioned(tmp_path: Path) -> None:
    sessions = DesktopSessions(Profile(tmp_path.resolve()))
    author, _ = sessions.issue("main", None)
    viewer, _ = sessions.issue("viewer", None, can_write=False)

    def invoke(op, *, readonly=False, **fields):
        return _request(
            sessions,
            {
                "op": "workspace",
                "window": "viewer" if readonly else "main",
                "credential": viewer if readonly else author,
                "request": {"op": op, **fields},
            },
        )

    def project(name):
        receipt = invoke("project.create", name=name, commandId=str(uuid4()))["data"]
        return {"projectId": str(receipt["project_id"]), "branchId": str(receipt["branch_id"])}

    def chapter(scope):
        return invoke(
            "story.save",
            **scope,
            id=None,
            expected=0,
            commandId=str(uuid4()),
            draft={
                "kind": "chapter",
                "title": "Harbor",
                "notes": "",
                "order": 1,
                "references": {},
            },
        )["data"]["id"]

    try:
        local, other = project("Harbor"), project("Headland")
        local_id, other_id = chapter(local), chapter(other)
        global_style = {**local, "layer": "author", "chapterId": None}
        project_style = {**local, "layer": "project", "chapterId": None}
        chapter_style = {**local, "layer": "chapter", "chapterId": local_id}

        def save(scope, expected, content, frozen=False, *, readonly=False):
            return invoke(
                "style.save",
                **scope,
                expected=expected,
                content=content,
                frozen=frozen,
                readonly=readonly,
                commandId=str(uuid4()),
            )

        assert save(global_style, 0, "Plain sentences", readonly=True)["error"] == "FORBIDDEN"
        assert save(global_style, 0, "Plain sentences")["data"]["version"] == 1
        assert save(project_style, 0, "First person")["ok"]
        assert save(chapter_style, 0, "Restrained dialogue", True)["data"]["frozen"]
        assert save(chapter_style, 1, "Overwrites frozen style")["error"] == "FORBIDDEN"
        assert save(chapter_style, 1, "Restrained dialogue")["data"]["version"] == 2
        assert save(chapter_style, 1, "Stale version")["error"] == "CONFLICT"
        assert save(chapter_style, 2, "No dialogue")["data"]["version"] == 3
        assert save({**chapter_style, **other}, 0, "Cross-project")["error"] == "NOT_FOUND"
        old = invoke("style.read", **chapter_style, version=1)["data"]
        assert save(chapter_style, 3, old["content"])["data"]["version"] == 4
        source = {"chapterId": local_id, "id": old["id"], "version": 1}
        assert invoke("style.sourceRead", readonly=True, **local, **source)["data"] == {
            **old,
            "layer": "chapter",
        }
        assert (
            invoke("style.sourceRead", **local, **(source | {"version": 4}))["error"] == "NOT_FOUND"
        )
        assert (
            invoke("style.sourceRead", **other, **(source | {"chapterId": other_id}))["error"]
            == "NOT_FOUND"
        )

        def style(scope, identifier):
            response = invoke(
                "story.chapterContext", **scope, id=identifier, version=1, byteBudget=8192
            )
            return [
                (part["content"]["profile"], part["source_version"], part["content"]["text"])
                for part in response["data"]["components"]
                if part["authority"] == "author_style"
            ]

        assert style(local, local_id) == [
            ("author", 1, "Plain sentences"),
            ("project", 1, "First person"),
            ("chapter", 4, "Restrained dialogue"),
        ]
        assert style(other, other_id) == [("author", 1, "Plain sentences")]

        second, third = chapter(local), chapter(local)
        assert (
            invoke("style.sourceRead", **local, **(source | {"chapterId": second}))["error"]
            == "NOT_FOUND"
        )

        def revise(identifier, before, after):
            for expected, content in enumerate((before, after)):
                assert invoke(
                    "story.manuscriptSave",
                    **local,
                    id=identifier,
                    version=1,
                    expected=expected,
                    content=content,
                )["ok"]
            return {"chapterId": identifier, "before": 1, "after": 2}

        first_pair = revise(
            local_id, "The ship moved slowly across the harbor.", "It moved. It stopped."
        )
        second_pair = revise(
            second, "The lanterns lit up the long dark street.", "Lamps flared. Night broke."
        )
        history = {"id": local_id, "version": 1, "before": None}
        versions = invoke("story.manuscriptHistory", readonly=True, **local, **history)["data"]
        assert versions["next"] is None
        assert [item["revision"] for item in versions["items"]] == [2, 1]
        assert all(item["at"] for item in versions["items"])
        assert (
            invoke("story.manuscriptHistory", **local, **(history | {"before": 2}))["data"]["items"]
            == versions["items"][1:]
        )
        assert invoke("story.manuscriptHistory", **other, **history)["error"] == "NOT_FOUND"
        opposite = revise(
            third,
            "Rain fell. Wind blew.",
            "A cold and persistent rain battered the entire coastline.",
        )
        single = invoke("experience.compare", **local, pairs=[first_pair])["data"]
        assert single["signals"] and not any(item["recurring"] for item in single["signals"])
        repeated = invoke(
            "experience.compare", readonly=True, **local, pairs=[first_pair, second_pair]
        )["data"]
        short = next(item for item in repeated["signals"] if item["unit"] == "sentences")
        assert short["direction"] == "shorter" and short["recurring"]
        assert short["supports"] == [local_id, second]
        mixed = invoke("experience.compare", **local, pairs=[first_pair, second_pair, opposite])[
            "data"
        ]
        assert not any(item["recurring"] for item in mixed["signals"])
        assert invoke("experience.compare", **other, pairs=[first_pair])["error"] == "NOT_FOUND"
        assert (
            invoke("experience.compare", **local, pairs=[first_pair, first_pair])["error"]
            == "INVALID_REQUEST"
        )
        assert (
            invoke("experience.compare", **local, pairs=[first_pair | {"after": 3}])["error"]
            == "NOT_FOUND"
        )
        assert (
            invoke("style.read", **project_style, version=None)["data"]["content"] == "First person"
        )
    finally:
        sessions.close()
