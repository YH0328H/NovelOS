from dataclasses import replace
from uuid import uuid4

from novelos_api import chapter_context
from novelos_api.chapter_context import CanonSource, ContextCache, ResearchSource


def test_context_cache_reuses_only_identical_scoped_inputs(monkeypatch):
    actual = chapter_context.compile_context
    calls = []

    def compile_once(*args, **kwargs):
        calls.append(args)
        return actual(*args, **kwargs)

    monkeypatch.setattr(chapter_context, "compile_context", compile_once)
    cache = ContextCache(capacity=3)
    author, project, branch = uuid4(), uuid4(), uuid4()
    source = CanonSource(uuid4(), 1, "2026-01-01", "An applied fact")

    def read(*, who=author, where=branch, content=source, budget=4096, review=False):
        return cache.compile(who, project, where, [content], budget, [], for_review=review)

    first = read()
    baseline = actual(project, branch, [source], 4096)
    assert first == baseline
    first["components"].clear()
    second = read()
    assert second == baseline
    second["manifest"]["omitted"].append({"test": True})
    assert read() == baseline and len(calls) == 1
    assert cache.stats(author, project, branch) == {
        "capacity": 3,
        "entries": 1,
        "hits": 2,
        "misses": 1,
        "bypasses": 0,
        "disabledBypasses": 0,
        "oversizeBypasses": 0,
        "evictions": 0,
    }
    assert cache.stats(uuid4(), project, branch)["hits"] == 0

    read(who=uuid4())
    read(where=uuid4())
    read(review=True)
    read(budget=8192)
    assert len(calls) == 5
    changed = read(content=replace(source, text="A different fact"))
    assert changed["manifest"]["version_fingerprint"] != baseline["manifest"]["version_fingerprint"]
    assert read() == baseline and len(calls) == 7
    cache.invalidate(author, project, branch)
    assert read() == baseline and len(calls) == 8
    cache.clear()
    assert read() == baseline and len(calls) == 9


def test_disabled_cache_preserves_context_and_records_bypasses():
    author, project, branch = uuid4(), uuid4(), uuid4()
    source = CanonSource(uuid4(), 1, "2026-01-01", "An applied fact")
    cache = ContextCache(capacity=0)
    baseline = chapter_context.compile_context(project, branch, [source], 4096)
    assert cache.compile(author, project, branch, [source], 4096, [], for_review=False) == baseline
    assert cache.stats(author, project, branch) == {
        "capacity": 0,
        "entries": 0,
        "hits": 0,
        "misses": 0,
        "bypasses": 1,
        "disabledBypasses": 1,
        "oversizeBypasses": 0,
        "evictions": 0,
    }
    cache.configure(2)
    assert cache.compile(author, project, branch, [source], 4096, [], for_review=False) == baseline
    assert cache.stats(author, project, branch)["entries"] == 1
    cache.configure(0)
    assert cache.stats(author, project, branch)["entries"] == 0


def test_cache_pressure_is_attributed_to_the_evicted_branch():
    cache = ContextCache(capacity=1)
    author, project, first, second = uuid4(), uuid4(), uuid4(), uuid4()
    source = CanonSource(uuid4(), 1, "2026-01-01", "An applied fact")
    for branch in (first, second):
        cache.compile(author, project, branch, [source], 4096, [], for_review=False)
    assert cache.stats(author, project, first)["evictions"] == 1
    assert cache.stats(author, project, second)["evictions"] == 0
    sources = [
        ResearchSource(uuid4(), 1, "2026-01-01", "Harbor", "Register", "Harbor hours", 90)
        for _ in range(65)
    ]
    result = cache.compile(author, project, second, sources, 8192, [], for_review=False)
    assert result == chapter_context.compile_context(project, second, sources, 8192)
    assert cache.stats(author, project, second)["oversizeBypasses"] == 1
    assert cache.stats(author, project, second)["evictions"] == 0
