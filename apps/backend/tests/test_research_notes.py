from datetime import date
from pathlib import Path
from typing import Any
from uuid import uuid4

from novelos_api.desktop_identity import DesktopSessions, Profile, _request
from novelos_api.project_domain.recovery import backup, restore
from novelos_api.workspace_selection import generation_path


def test_provisional_research_search_versions_isolation_and_restore(tmp_path: Path) -> None:
    profile = Profile(tmp_path.resolve())
    sessions = DesktopSessions(profile)
    token, _ = sessions.issue("main", None)
    viewer, _ = sessions.issue("viewer", None, can_write=False)
    generation = None

    def rpc(op: str, *, readonly: Any = False, **request: Any) -> Any:
        return _request(
            sessions,
            {
                "op": "workspace",
                "window": "viewer" if readonly else "main",
                "credential": viewer if readonly else token,
                "request": {"op": op, **request},
            },
            generation,
        )

    try:
        project = rpc("project.create", name="Harbor", commandId=str(uuid4()))["data"]
        scope = {"projectId": str(project["project_id"]), "branchId": str(project["branch_id"])}
        other = rpc("project.create", name="Other", commandId=str(uuid4()))["data"]
        branch = rpc(
            "branch.create",
            projectId=scope["projectId"],
            expected=1,
            name="Fork",
            commandId=str(uuid4()),
        )["data"]
        other_project = {"projectId": str(other["project_id"]), "branchId": str(other["branch_id"])}
        fork = {**scope, "branchId": str(branch["branch_id"])}
        note = {
            "title": "Pilot log",
            "creator": "A. Pilot",
            "source": "Archive",
            "url": "https://example.test/log",
            "published": "1905-01-01",
            "accessed": "",
            "excerpt": "港口领航员记录潮汐。",
        }
        create = {"id": None, "expected": 0, "commandId": str(uuid4()), "note": note}
        assert rpc("research.save", readonly=True, **scope, **create)["error"] == "FORBIDDEN"
        assert (
            rpc("research.save", **scope, **{**create, "note": {**note, "status": "Verified"}})[
                "error"
            ]
            == "INVALID_REQUEST"
        )
        first = rpc("research.save", **scope, **create)["data"]
        assert first["status"] == "Provisional" and first["version"] == 1
        assert rpc("research.save", **scope, **create)["data"] == first
        for isolated in (other_project, fork):
            assert rpc("research.search", **isolated, query="港口", after=None)["data"] == []
            assert rpc("research.search", **isolated, query="领航员", after=None)["data"] == []
            assert (
                rpc("research.read", **isolated, id=first["id"], version=1)["error"] == "NOT_FOUND"
            )
            assert (
                rpc(
                    "research.save",
                    **isolated,
                    id=first["id"],
                    expected=1,
                    note=note,
                    commandId=str(uuid4()),
                )["error"]
                == "NOT_FOUND"
            )
        assert rpc("research.search", readonly=True, **scope, query="港口", after=None)["data"] == [
            first
        ]
        assert rpc("research.search", **scope, query="领航员", after=None)["data"] == [first]
        assert rpc("research.search", **scope, query='pilot" OR archive', after=None)["data"] == []
        document = {
            "title": "Harbor publication",
            "source": "Local archive",
            "commandId": str(uuid4()),
            "content": "a" * 4096 + "\r\nLighthouse schedule",
        }
        assert (
            rpc("research.importText", readonly=True, **scope, **document)["error"] == "FORBIDDEN"
        )
        imported = rpc("research.importText", **scope, **document)["data"]
        assert len(set(imported)) == 2
        assert rpc("research.importText", **scope, **document)["data"] == imported
        assert (
            rpc("research.importText", **scope, **(document | {"content": "Modified"}))["error"]
            == "CONFLICT"
        )
        assert rpc("research.importText", **fork, **document)["error"] == "CONFLICT"
        indexed = rpc("research.search", **scope, query="Lighthouse", after=None)["data"]
        assert [(item["id"], item["status"], item["version"]) for item in indexed] == [
            (imported[1], "Provisional", 1)
        ]
        assert rpc("research.search", **fork, query="Lighthouse", after=None)["data"] == []
        edit = {
            "id": first["id"],
            "expected": 1,
            "commandId": str(uuid4()),
            "note": {**note, "excerpt": "A different observation: 潮汐。"},
        }
        second = rpc("research.save", **scope, **edit)["data"]
        assert second["version"] == 2 and second["id"] == first["id"]
        assert (
            rpc("research.save", **scope, **{**edit, "commandId": str(uuid4())})["error"]
            == "CONFLICT"
        )
        assert rpc("research.search", **scope, query="港口", after=None)["data"] == []
        assert rpc("research.search", **scope, query="领航员", after=None)["data"] == []
        assert rpc("research.search", **scope, query="pilot", after=None)["data"] == [second]
        assert rpc("research.read", **scope, id=first["id"], version=1)["data"] == first
        assessment = {
            "status": "Verified",
            "confidence": 85,
            "rationale": "Compared with the original log",
        }
        assess = {
            "id": second["id"],
            "expected": 2,
            "commandId": str(uuid4()),
            "assessment": assessment,
        }
        assert rpc("research.assess", readonly=True, **scope, **assess)["error"] == "FORBIDDEN"
        assert rpc("research.assess", **fork, **assess)["error"] == "NOT_FOUND"
        checked = rpc("research.assess", **scope, **assess)["data"]
        assert (
            checked["version"] == 3
            and checked["status"] == "Verified"
            and checked["confidence"] == 85
        )
        assert rpc("research.assess", **scope, **assess)["data"] == checked
        assert (
            rpc("research.assess", **scope, **{**assess, "commandId": str(uuid4())})["error"]
            == "CONFLICT"
        )
        assert rpc("research.read", **scope, id=first["id"], version=2)["data"] == second
        chapter = rpc(
            "story.save",
            **scope,
            id=None,
            expected=0,
            commandId=str(uuid4()),
            draft={
                "kind": "chapter",
                "title": "潮汐",
                "notes": "",
                "order": 1,
                "references": {},
            },
        )["data"]

        def context():
            return rpc(
                "story.chapterContext", **scope, id=chapter["id"], version=1, byteBudget=8192
            )["data"]

        verified = next(
            part for part in context()["components"] if part["reason"] == "related_research"
        )
        assert (verified["source_id"], verified["source_version"]) == (first["id"], 3)
        assert verified["content"]["confidence"] == 85
        search = {"query": "pilot", "after": None}
        assert rpc("research.topicSearch", readonly=True, **scope, **search)["data"] == {
            "items": [checked],
            "coverage": {"matches": 1, "verified": 1},
        }
        assert rpc("research.topicSearch", **fork, **search)["data"] == {
            "items": [],
            "coverage": {"matches": 0, "verified": 0},
        }
        assert rpc("research.topicSearch", **scope, **(search | {"after": checked["id"]}))[
            "data"
        ] == {
            "items": [],
            "coverage": None,
        }
        membership = {"id": checked["id"], "version": checked["version"]}
        pack_request = {
            "id": None,
            "expected": 0,
            "name": "Navigation",
            "enabled": True,
            "members": [membership],
            "commandId": str(uuid4()),
        }
        assert rpc("knowledge.save", readonly=True, **scope, **pack_request)["error"] == "FORBIDDEN"
        assert rpc("knowledge.save", **fork, **pack_request)["error"] == "NOT_FOUND"
        pack = rpc("knowledge.save", **scope, **pack_request)["data"]
        assert pack["members"] == [
            membership
            | {
                "title": checked["title"],
                "status": "Verified",
                "currentVersion": checked["version"],
                "currentTitle": checked["title"],
                "currentStatus": "Verified",
            }
        ]
        assert rpc("knowledge.save", **scope, **pack_request)["data"] == pack
        pinned = next(
            part for part in context()["components"] if part["reason"] == "related_research"
        )
        assert (pinned["pack_id"], pinned["pack_version"]) == (pack["id"], 1)
        read_pack = {"id": pack["id"], "version": 1}
        filtered = {"knowledgePack": read_pack, "verifiedOnly": True, "query": "", "after": None}
        assert rpc("research.topicSearch", **scope, **filtered, readonly=True)["data"] == {
            "items": [checked],
            "coverage": {"matches": 1, "verified": 1},
        }
        assert rpc("research.topicSearch", **fork, **filtered)["error"] == "NOT_FOUND"
        assert (
            rpc("research.topicSearch", **scope, **(filtered | {"verifiedOnly": "true"}))["error"]
            == "INVALID_REQUEST"
        )
        assert rpc("knowledge.read", **scope, readonly=True, **read_pack)["data"] == pack
        assert rpc("knowledge.read", **other_project, **read_pack)["error"] == "NOT_FOUND"
        off = pack_request | {
            "id": pack["id"],
            "expected": 1,
            "enabled": False,
            "commandId": str(uuid4()),
        }
        assert rpc("knowledge.save", **scope, **off)["data"]["version"] == 2
        assert all("pack_id" not in part for part in context()["components"])
        on = off | {"expected": 2, "enabled": True, "commandId": str(uuid4())}
        assert rpc("knowledge.save", **scope, **on)["data"]["version"] == 3
        assert (
            rpc("knowledge.save", **scope, **(on | {"commandId": str(uuid4())}))["error"]
            == "CONFLICT"
        )
        edited = rpc(
            "research.save", **scope, **{**edit, "expected": 3, "commandId": str(uuid4())}
        )["data"]
        assert edited["status"] == "Provisional" and edited["confidence"] is None
        disputed = rpc(
            "research.assess",
            **scope,
            **{
                **assess,
                "expected": 4,
                "commandId": str(uuid4()),
                "assessment": {
                    "status": "Contested",
                    "confidence": None,
                    "rationale": "Conflicting log entry",
                },
            },
        )["data"]
        assert disputed["status"] == "Contested"
        review_args = {"category": "contested", "after": None, "knowledgePack": read_pack}
        packed_review = rpc("research.reviewQueue", readonly=True, **scope, **review_args)["data"][
            "items"
        ]
        assert [(item["id"], item["version"], item["pinnedVersion"]) for item in packed_review] == [
            (disputed["id"], disputed["version"], checked["version"]),
        ]
        changed_args = review_args | {"category": "revision_changed"}
        assert (
            rpc("research.reviewQueue", **scope, **changed_args)["data"]["items"] == packed_review
        )
        assert rpc("research.reviewQueue", **fork, **changed_args)["error"] == "NOT_FOUND"
        assert rpc("research.reviewQueue", **other_project, **changed_args)["error"] == "NOT_FOUND"
        assert (
            rpc("research.reviewQueue", **scope, category="revision_changed", after=None)["error"]
            == "INVALID_REQUEST"
        )
        assert rpc("research.topicSearch", **scope, **(filtered | {"verifiedOnly": False}))[
            "data"
        ] == {
            "items": [],
            "coverage": {"matches": 0, "verified": 0},
        }
        assert rpc("research.topicSearch", **scope, **(search | {"verifiedOnly": True}))[
            "data"
        ] == {
            "items": [],
            "coverage": {"matches": 0, "verified": 0},
        }
        assert rpc("research.topicSearch", **scope, **search)["data"] == {
            "items": [disputed],
            "coverage": {"matches": 1, "verified": 0},
        }
        assert not any(part["reason"] == "related_research" for part in context()["components"])
        assert rpc("proposal.list", **scope)["data"] == []
        live = generation_path(profile.root, profile.author, None)
        repository = tmp_path / "repo"
        repository.mkdir()
        generation = uuid4()
        candidate = generation_path(profile.root, profile.author, generation)
        candidate.parent.mkdir()
        restore(repository, backup(live, repository).id, candidate)
        assert rpc("research.search", **scope, query="pilot", after=None)["data"] == [disputed]
        historical = rpc("knowledge.read", **scope, **read_pack)["data"]
        assert historical == pack | {
            "members": [
                pack["members"][0]
                | {
                    "currentVersion": disputed["version"],
                    "currentTitle": disputed["title"],
                    "currentStatus": "Contested",
                }
            ]
        }
        assert rpc("knowledge.list", **scope, after=None)["data"][0]["version"] == 3

        def duplicate(where, content):
            return rpc(
                "research.save",
                **where,
                id=None,
                expected=0,
                commandId=str(uuid4()),
                note=note | {"excerpt": content},
            )["data"]

        keep = duplicate(scope, "An independent observation.")
        copy = duplicate(scope, keep["excerpt"])
        alternate = duplicate(scope, "Another passage from the same log.")
        external = duplicate(fork, keep["excerpt"])

        def queue(category, where=scope, after=None):
            return rpc(
                "research.reviewQueue", readonly=True, **where, category=category, after=after
            )["data"]

        contested = queue("contested")["items"]
        assert [(item["id"], item["version"]) for item in contested] == [
            (disputed["id"], disputed["version"])
        ]
        assert {item["id"] for item in queue("same_source")["items"]} == {
            disputed["id"],
            keep["id"],
            copy["id"],
            alternate["id"],
        }
        assert {item["id"] for item in queue("provisional", fork)["items"]} == {external["id"]}
        assert queue("same_source", fork)["items"] == []
        assert queue("contested", other_project)["items"] == []
        rechecked = rpc(
            "research.assess",
            **scope,
            **(
                assess
                | {
                    "expected": disputed["version"],
                    "commandId": str(uuid4()),
                    "assessment": assessment,
                }
            ),
        )["data"]
        related = next(
            part for part in context()["components"] if part["reason"] == "related_research"
        )
        assert related["source_version"] == rechecked["version"] and "pack_id" not in related
        updated = rpc(
            "knowledge.save",
            **scope,
            **(
                on
                | {
                    "expected": 3,
                    "commandId": str(uuid4()),
                    "members": [membership | {"version": rechecked["version"]}],
                }
            ),
        )["data"]
        related = next(
            part for part in context()["components"] if part["reason"] == "related_research"
        )
        assert (related["pack_id"], related["pack_version"], related["source_version"]) == (
            pack["id"],
            updated["version"],
            rechecked["version"],
        )
        assert rpc("research.head", **fork, id=copy["id"])["error"] == "NOT_FOUND"
        assert (
            rpc("research.reviewQueue", **scope, category="unknown", after=None)["error"]
            == "INVALID_REQUEST"
        )

        old_note = note | {
            "title": "Old access",
            "excerpt": "潮汐 🌊近港",
            "accessed": "1906-01-01",
        }
        old = rpc(
            "research.save", **scope, **(create | {"commandId": str(uuid4()), "note": old_note})
        )["data"]
        assert queue("stale")["items"] == []
        old = rpc(
            "research.assess",
            **scope,
            id=old["id"],
            expected=1,
            commandId=str(uuid4()),
            assessment=assessment,
        )["data"]
        stale = queue("stale")
        assert stale["cutoff"] > old_note["accessed"]
        assert [(item["id"], item["version"]) for item in stale["items"]] == [(old["id"], 2)]
        refresh = {
            "id": old["id"],
            "expected": 2,
            "commandId": str(uuid4()),
            "accessed": date.today().isoformat(),
        }
        assert (
            rpc("research.refreshAccess", readonly=True, **scope, **refresh)["error"] == "FORBIDDEN"
        )
        assert rpc("research.refreshAccess", **fork, **refresh)["error"] == "NOT_FOUND"
        assert (
            rpc("research.refreshAccess", **scope, **(refresh | {"expected": 1}))["error"]
            == "CONFLICT"
        )
        assert (
            rpc("research.refreshAccess", **scope, **(refresh | {"accessed": "9999-01-01"}))[
                "error"
            ]
            == "INVALID_REQUEST"
        )
        updated = rpc("research.refreshAccess", **scope, **refresh)["data"]
        assert updated == old | {
            "version": 3,
            "accessed": refresh["accessed"],
            "updatedAt": updated["updatedAt"],
        }
        assert rpc("research.refreshAccess", **scope, **refresh)["data"] == updated
        assert (
            rpc("research.refreshAccess", **scope, **(refresh | {"commandId": str(uuid4())}))[
                "error"
            ]
            == "CONFLICT"
        )
        assert queue("stale")["items"] == []
        split = {
            "id": old["id"],
            "expected": 3,
            "commandId": str(uuid4()),
            "boundary": 3,
            "titles": ["Tide evidence", "Harbor evidence"],
        }
        assert rpc("research.split", readonly=True, **scope, **split)["error"] == "FORBIDDEN"
        assert rpc("research.split", **fork, **split)["error"] == "NOT_FOUND"
        assert (
            rpc("research.split", **scope, **(split | {"boundary": 20}))["error"]
            == "INVALID_REQUEST"
        )
        result = rpc("research.split", **scope, **split)["data"]
        assert result["original"]["status"] == "Deprecated"
        assert [(item["excerpt"], item["status"], item["url"]) for item in result["parts"]] == [
            ("潮汐", "Provisional", note["url"]),
            ("🌊近港", "Provisional", note["url"]),
        ]
        assert all(f"{old['id']} v3" in item["rationale"] for item in result["parts"])
        assert all(item["origins"] == [{"id": old["id"], "version": 3}] for item in result["parts"])
        origin = {"id": old["id"], "version": 3, "after": None}
        derivatives = rpc("research.derivatives", readonly=True, **scope, **origin)["data"]
        assert derivatives["next"] is None
        assert {entry["id"] for entry in derivatives["items"]} == {
            item["id"] for item in result["parts"]
        }
        assert all(entry["version"] == 1 for entry in derivatives["items"])
        assert (
            rpc("research.derivatives", **scope, **(origin | {"version": 4}))["data"]["items"] == []
        )
        assert rpc("research.derivatives", **fork, **origin)["error"] == "NOT_FOUND"
        assert (
            rpc("research.derivatives", **scope, **origin, currentCandidates="true")["error"]
            == "INVALID_REQUEST"
        )
        assert (
            rpc("research.derivatives", **fork, **origin, currentCandidates=True)["error"]
            == "NOT_FOUND"
        )
        assert rpc("research.split", **scope, **split)["data"] == result
        assert (
            rpc("research.split", **scope, **(split | {"commandId": str(uuid4())}))["error"]
            == "CONFLICT"
        )
        assert rpc("research.read", **scope, id=old["id"], version=2)["data"] == old
        assert rpc("research.head", **scope, id=old["id"])["data"] == result["original"]
        assert len(rpc("research.search", **scope, query="evidence", after=None)["data"]) == 2
        assert queue("stale")["items"] == []
        part = result["parts"][0]
        checked_part = rpc(
            "research.assess",
            **scope,
            id=part["id"],
            expected=part["version"],
            commandId=str(uuid4()),
            assessment=assessment,
        )["data"]
        for pinned in (old["version"], result["original"]["version"]):
            candidates = rpc(
                "research.derivatives",
                readonly=True,
                **scope,
                **(origin | {"version": pinned}),
                currentCandidates=True,
            )["data"]
            assert {
                (item["id"], item["version"], item["status"]) for item in candidates["items"]
            } == {
                (checked_part["id"], checked_part["version"], "Verified"),
                (result["parts"][1]["id"], 1, "Provisional"),
            }
        assert rpc("research.derivatives", **scope, **origin)["data"] == derivatives
        review = rpc("research.review", readonly=True, **scope, id=copy["id"], version=1)["data"]
        pairs = {item["id"]: item for item in review["matches"]}
        assert pairs[keep["id"]]["canRetire"]
        assert not pairs[keep["id"]]["canMerge"] and pairs[alternate["id"]]["canMerge"]
        assert not pairs[alternate["id"]]["duplicate"] and external["id"] not in pairs
        assert review["missing"] == ["accessed"]
        retire = {
            "id": copy["id"],
            "expected": 1,
            "retainId": keep["id"],
            "retainVersion": 1,
            "commandId": str(uuid4()),
        }
        assert (
            rpc("research.retireDuplicate", readonly=True, **scope, **retire)["error"]
            == "FORBIDDEN"
        )
        assert (
            rpc("research.retireDuplicate", **scope, **(retire | {"retainId": alternate["id"]}))[
                "error"
            ]
            == "CONFLICT"
        )
        assert (
            rpc("research.retireDuplicate", **scope, **(retire | {"retainId": external["id"]}))[
                "error"
            ]
            == "NOT_FOUND"
        )
        assert (
            rpc("research.retireDuplicate", **scope, **(retire | {"retainVersion": 2}))["error"]
            == "CONFLICT"
        )
        retired = rpc("research.retireDuplicate", **scope, **retire)["data"]
        assert retired["status"] == "Deprecated" and retired["version"] == 2
        assert rpc("research.retireDuplicate", **scope, **retire)["data"] == retired
        assert rpc("research.read", **scope, id=copy["id"], version=1)["data"] == copy
        assert rpc("research.read", **scope, id=keep["id"], version=1)["data"] == keep
        assert rpc("research.review", **scope, id=copy["id"], version=1)["error"] == "CONFLICT"
        merge = {
            "id": keep["id"],
            "expected": 1,
            "otherId": alternate["id"],
            "otherVersion": 1,
            "commandId": str(uuid4()),
        }
        assert rpc("research.merge", readonly=True, **scope, **merge)["error"] == "FORBIDDEN"
        assert (
            rpc("research.merge", **scope, **(merge | {"otherId": external["id"]}))["error"]
            == "NOT_FOUND"
        )
        assert (
            rpc("research.merge", **scope, **(merge | {"otherId": copy["id"]}))["error"]
            == "CONFLICT"
        )
        combined = rpc("research.merge", **scope, **merge)["data"]
        assert combined["original"]["status"] == "Deprecated"
        assert combined["merged"]["status"] == "Provisional"
        assert all(
            f"{item['id']} v1" in combined["merged"]["rationale"] for item in (keep, alternate)
        )
        assert combined["merged"]["excerpt"] == f"{keep['excerpt']}\n\n{alternate['excerpt']}"
        assert rpc("research.merge", **scope, **merge)["data"] == combined
        assert (
            rpc("research.merge", **scope, **(merge | {"commandId": str(uuid4())}))["error"]
            == "CONFLICT"
        )
        assert rpc("research.read", **scope, id=alternate["id"], version=1)["data"] == alternate
        assert rpc("research.head", **scope, id=alternate["id"])["data"]["status"] == "Deprecated"
        deprecated = {item["id"]: item["version"] for item in queue("deprecated")["items"]}
        assert deprecated == {
            item["id"]: item["version"]
            for item in (
                retired,
                result["original"],
                combined["original"],
                rpc("research.head", **scope, id=alternate["id"])["data"],
            )
        }
        assert queue("deprecated", fork)["items"] == []
        assert queue("deprecated", other_project)["items"] == []
        assert [item["id"] for item in queue("provisional")["items"]].count(
            combined["merged"]["id"]
        ) == 1
        merged = combined["merged"]
        assert merged["origins"] == [{"id": item["id"], "version": 1} for item in (keep, alternate)]
        updated = rpc(
            "research.assess",
            **scope,
            id=merged["id"],
            expected=1,
            commandId=str(uuid4()),
            assessment=assessment,
        )["data"]
        assert updated["version"] == 2 and updated["origins"] == merged["origins"]
        assert rpc("research.read", **scope, id=merged["id"], version=1)["data"] == merged
        assert rpc("research.read", **fork, id=merged["id"], version=1)["error"] == "NOT_FOUND"
        lineage_generation = uuid4()
        lineage_candidate = generation_path(profile.root, profile.author, lineage_generation)
        restore(repository, backup(candidate, repository).id, lineage_candidate)
        generation = lineage_generation
        assert rpc("research.read", **scope, id=merged["id"], version=2)["data"] == updated
        assert rpc("research.derivatives", **scope, id=keep["id"], version=1, after=None)[
            "data"
        ] == {
            "items": [{key: merged[key] for key in ("id", "version", "title", "status")}],
            "next": None,
        }
        assert queue("citation_conflict")["items"] == []
        assert (
            rpc("research.review", **scope, id=merged["id"], version=2)["data"]["matches"][0][
                "citationDifferences"
            ]
            == {}
        )

        def differing_citation(where):
            return rpc(
                "research.save",
                **where,
                **(
                    create
                    | {
                        "commandId": str(uuid4()),
                        "note": note | {"creator": "Different author"},
                    }
                ),
            )["data"]

        differing_citation(fork)
        assert queue("citation_conflict")["items"] == []
        conflicting = differing_citation(scope)
        assert merged["id"] in {item["id"] for item in queue("citation_conflict")["items"]}
        matches = rpc("research.review", readonly=True, **scope, id=merged["id"], version=2)[
            "data"
        ]["matches"]
        assert matches[0]["id"] == conflicting["id"]
        assert matches[0]["citationDifferences"] == {
            "creator": {"selected": note["creator"], "candidate": "Different author"},
        }
        assert rpc("research.head", **scope, id=merged["id"])["data"] == updated
        reassessed = rpc(
            "research.assess",
            **scope,
            id=copy["id"],
            expected=retired["version"],
            commandId=str(uuid4()),
            assessment=assessment,
        )["data"]
        assert (
            reassessed["status"] == "Verified" and reassessed["version"] == retired["version"] + 1
        )
        assert {item["id"] for item in queue("deprecated")["items"]} == deprecated.keys() - {
            copy["id"]
        }
        assert (
            rpc("research.read", **scope, id=copy["id"], version=retired["version"])["data"]
            == retired
        )
    finally:
        sessions.close()
