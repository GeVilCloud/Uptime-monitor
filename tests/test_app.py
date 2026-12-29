"""Run with:  python -m pytest

The tests use a temporary database and a small local web server,
so they need no internet access.
"""

import threading
import time
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path

import numpy as np
import pytest
from fastapi.testclient import TestClient

from app import checker, database, reports
from app import main as app_main
from app.main import app
from app.sites import DEFAULT_SITES


real_zone_check = app_main.has_domain_zone


@pytest.fixture(autouse=True)
def allow_local_addresses(monkeypatch):
    """The test websites run on 127.0.0.1, which the app normally refuses."""
    monkeypatch.setattr(app_main, "has_domain_zone", lambda host: True)


@pytest.fixture(autouse=True)
def no_default_sites(monkeypatch):
    """Keep the tests away from the real internet."""
    monkeypatch.setattr(database, "DEFAULT_SITES", [])


@pytest.fixture
def client(tmp_path, monkeypatch):
    monkeypatch.setattr(database, "DB_PATH", tmp_path / "test.db")
    with TestClient(app) as test_client:  # "with" also starts the worker
        yield test_client


@pytest.fixture
def site():
    """A local website: /ok answers 200, /blocked 403, everything else 500."""

    class Handler(BaseHTTPRequestHandler):
        def do_GET(self):
            self.send_response({"/ok": 200, "/blocked": 403}.get(self.path, 500))
            self.end_headers()

        def log_message(self, *args):
            pass

    server = HTTPServer(("127.0.0.1", 0), Handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    yield f"http://127.0.0.1:{server.server_port}"
    server.shutdown()
    server.server_close()


def add(client, url):
    response = client.post("/api/monitors", json={"name": "Test", "url": url})
    assert response.status_code == 201
    return response.json()["id"]


def wait_for_check(client):
    for _ in range(100):
        monitor = client.get("/api/monitors").json()[0]
        if monitor["status"] != "pending":
            return monitor
        time.sleep(0.1)
    pytest.fail("the monitor was never checked")


def test_site_up(client, site):
    monitor_id = add(client, f"{site}/ok")
    monitor = wait_for_check(client)
    assert (monitor["status"], monitor["status_code"]) == ("up", 200)
    checks = client.get(f"/api/monitors/{monitor_id}/checks").json()
    assert len(checks) == 1 and checks[0]["is_up"] is True


def test_site_returns_error(client, site):
    add(client, f"{site}/broken")
    monitor = wait_for_check(client)
    assert (monitor["status"], monitor["error"]) == ("down", "HTTP 500")


def test_site_unreachable(client):
    add(client, "http://127.0.0.1:1")
    monitor = wait_for_check(client)
    assert monitor["status"] == "down"
    assert monitor["status_code"] is None and monitor["error"]


def test_delete_removes_monitor_and_checks(client, site):
    monitor_id = add(client, f"{site}/ok")
    wait_for_check(client)
    assert client.delete(f"/api/monitors/{monitor_id}").status_code == 204
    assert client.get("/api/monitors").json() == []
    assert database.list_checks(monitor_id, 10) == []
    assert client.delete(f"/api/monitors/{monitor_id}").status_code == 404
    assert client.get(f"/api/monitors/{monitor_id}/checks").status_code == 404


@pytest.mark.parametrize(
    "body",
    [
        {"name": "x", "url": "http://"},
        {"name": "x", "url": "ftp://example.com"},
        {"name": "  ", "url": "https://example.com"},
        {"name": "x", "url": "https://example.com", "interval_seconds": 1},
    ],
)
def test_invalid_input_is_rejected(client, body):
    assert client.post("/api/monitors", json=body).status_code == 422


def test_due_monitors_respect_interval(tmp_path, monkeypatch):
    monkeypatch.setattr(database, "DB_PATH", tmp_path / "test.db")
    database.init_db()
    monitor_id = database.add_monitor("x", "http://example.com", 60, "me")
    check = {"is_up": True, "status_code": 200, "response_ms": 1, "error": None}
    assert len(database.list_due_monitors()) == 1
    database.add_check(monitor_id, {**check, "checked_at": time.time() - 61})
    assert len(database.list_due_monitors()) == 1
    database.add_check(monitor_id, {**check, "checked_at": time.time()})
    assert database.list_due_monitors() == []


def test_frontend_is_served(client):
    assert "Uptime Monitor" in client.get("/").text
    assert client.get("/static/app.js").status_code == 200


def test_missing_main_sites_come_back_in_order(tmp_path, monkeypatch):
    monkeypatch.setattr(database, "DB_PATH", tmp_path / "test.db")
    monkeypatch.setattr(database, "DEFAULT_SITES", [("A", "http://a/"), ("B", "http://b/")])
    database.init_db()
    database.add_monitor("Mine", "http://mine/", 60, "me")
    database.delete_monitor(database.list_monitors("me")[0]["id"])
    database.init_db()  # what happens at a restart
    expected = [("A", True), ("B", True), ("Mine", False)]
    assert [(m["name"], m["is_main"]) for m in database.list_monitors("me")] == expected


def test_database_without_main_column_is_upgraded(tmp_path, monkeypatch):
    monkeypatch.setattr(database, "DB_PATH", tmp_path / "test.db")
    database.init_db()
    site = database.add_monitor("B", "http://b/", 30, "me")
    with database.connect() as conn:
        conn.execute("ALTER TABLE monitors DROP COLUMN owner_id")
        conn.execute("ALTER TABLE monitors DROP COLUMN main_position")
    monkeypatch.setattr(database, "DEFAULT_SITES", [("A", "http://a/"), ("B", "http://b/")])
    database.init_db()
    monitors = database.list_monitors("me")
    assert [m["name"] for m in monitors] == ["A", "B"]
    assert monitors[1]["id"] == site  # the existing one is kept, with its history


def test_main_sites_cannot_be_deleted(tmp_path, monkeypatch, site):
    monkeypatch.setattr(database, "DB_PATH", tmp_path / "test.db")
    monkeypatch.setattr(database, "DEFAULT_SITES", [("Main", f"{site}/ok")])
    with TestClient(app) as client:
        main = client.get("/api/monitors").json()[0]
        assert client.delete(f"/api/monitors/{main['id']}").status_code == 403
        assert len(client.get("/api/monitors").json()) == 1


def test_old_databases_switch_to_30_seconds_once(tmp_path, monkeypatch):
    monkeypatch.setattr(database, "DB_PATH", tmp_path / "test.db")
    database.init_db()
    database.add_monitor("Old default", "http://a/", 60, "me")
    database.add_monitor("Custom", "http://b/", 300, "me")
    with database.connect() as conn:
        conn.execute("PRAGMA user_version = 1")
    database.init_db()
    intervals = [m["interval_seconds"] for m in database.list_monitors("me")]
    assert intervals == [30, 300]
    database.add_monitor("Chosen later", "http://c/", 60, "me")
    database.init_db()  # a restart must not change it
    assert database.list_monitors("me")[2]["interval_seconds"] == 60


def test_report_numbers(tmp_path, monkeypatch):
    monkeypatch.setattr(database, "DB_PATH", tmp_path / "test.db")
    monkeypatch.setattr(reports.time, "time", lambda: 1_800_000_000.0)
    database.init_db()
    now = 1_800_000_000.0
    site = database.add_monitor("Site", "http://a/", 60, "me")
    database.add_monitor("Never checked", "http://b/", 60, "me")

    def save(seconds_ago, response_ms, is_up=True):
        database.add_check(site, {
            "checked_at": now - seconds_ago, "is_up": is_up, "error": None,
            "status_code": None, "response_ms": response_ms,
        })

    for ms in (100, 200, 300):
        save(10, ms)
    save(200, None, is_up=False)  # no answer
    save(200, 9000, is_up=False)  # an HTTP error must not count as speed
    save(2 * 60 * 60, 5000)  # outside the 1 hour range

    report = reports.build_report("1h", "me")
    overall = report["overall"]
    assert (overall["checks"], overall["failed"]) == (5, 2)
    assert (overall["average_ms"], overall["median_ms"]) == (200, 200)
    assert (overall["p95_ms"], overall["max_ms"]) == (290, 300)
    assert len(report["timeline"]) == len(report["bucket_starts"]) == 30
    assert report["timeline"][-1]["median_ms"] == 200
    assert report["timeline"][-2]["failed"] == 2
    assert report["sites"][0]["timeline"][-2:] == [[2, 2, None], [3, 0, 200]]
    assert report["sites"][1]["checks"] == 0 and report["sites"][1]["median_ms"] is None


@pytest.mark.parametrize("name", ["15m", "1h", "24h", "7d"])
def test_report_without_data(client, name):
    report = client.get(f"/api/report?range={name}").json()
    assert report["overall"]["checks"] == 0 and report["sites"] == []


def test_report_rejects_unknown_range(client):
    assert client.get("/api/report?range=5y").status_code == 422


def test_added_websites_are_private(client, site):
    monitor_id = add(client, f"{site}/ok")
    wait_for_check(client)
    other = TestClient(app)  # a second browser: same server, its own cookies

    for visitor in (other, TestClient(app, cookies={"visitor_id": "wrong"})):
        assert visitor.get("/api/monitors").json() == []
        report = visitor.get("/api/report?range=1h").json()
        assert report["sites"] == [] and report["overall"]["checks"] == 0
        assert visitor.get(f"/api/monitors/{monitor_id}/checks").status_code == 404
        assert visitor.delete(f"/api/monitors/{monitor_id}").status_code == 404

    other_id = add(other, f"{site}/broken")
    assert [m["id"] for m in client.get("/api/monitors").json()] == [monitor_id]
    assert [m["id"] for m in other.get("/api/monitors").json()] == [other_id]
    assert client.get("/api/report?range=1h").json()["overall"]["checks"] >= 1
    assert "owner_id" not in client.get("/api/monitors").json()[0]


def test_visitor_cookie(client):
    assert "set-cookie" not in client.get("/").headers  # not before it is needed
    body = {"name": "x", "url": "http://127.0.0.1:1"}
    header = client.post("/api/monitors", json=body).headers["set-cookie"]
    assert "HttpOnly" in header and "SameSite=lax" in header
    first = client.cookies["visitor_id"]
    client.post("/api/monitors", json=body)
    assert client.get("/").cookies["visitor_id"] == first  # renewed, not replaced


def test_main_site_is_separate_from_a_private_copy(tmp_path, monkeypatch):
    monkeypatch.setattr(database, "DB_PATH", tmp_path / "test.db")
    database.init_db()
    mine = database.add_monitor("My A", "http://a/", 60, "me")
    monkeypatch.setattr(database, "DEFAULT_SITES", [("A", "http://a/")])
    database.init_db()
    assert [m["name"] for m in database.list_monitors("me")] == ["A", "My A"]
    assert [m["name"] for m in database.list_monitors(None)] == ["A"]
    monkeypatch.setattr(database, "DEFAULT_SITES", [])  # no longer a main website
    database.init_db()
    assert [m["id"] for m in database.list_due_monitors()] == [mine]


def test_blocked_counts_as_up_only_for_main_sites(tmp_path, monkeypatch, site):
    monkeypatch.setattr(database, "DB_PATH", tmp_path / "test.db")
    monkeypatch.setattr(database, "DEFAULT_SITES", [("Main", f"{site}/blocked")])
    with TestClient(app) as client:
        add(client, f"{site}/blocked")
        for _ in range(100):
            result = [m["status"] for m in client.get("/api/monitors").json()]
            if "pending" not in result:
                break
            time.sleep(0.1)
    assert result == ["up", "down"]


def test_summarize_matches_plain_numpy():
    rng = np.random.default_rng(0)
    group = rng.integers(0, 6, 500)
    group[group == 3] = 4  # group 3 stays empty
    is_up = rng.random(500) > 0.2
    ms = rng.integers(1, 1000, 500).astype(float)
    for g, stats in enumerate(reports.summarize(group, 6, is_up, ms)):
        mine = group == g
        speed = ms[mine & is_up]
        assert (stats["checks"], stats["failed"]) == (mine.sum(), (mine & ~is_up).sum())
        if g == 3:
            assert stats["median_ms"] is None
            continue
        assert stats["average_ms"] == round(speed.mean())
        assert stats["median_ms"] == round(np.percentile(speed, 50))
        assert stats["p95_ms"] == round(np.percentile(speed, 95))
        assert stats["max_ms"] == speed.max()


def test_main_sites_are_valid():
    assert len({url for _, url in DEFAULT_SITES}) == len(DEFAULT_SITES) == 100
    assert all(url.startswith("https://") and url.endswith("/") for _, url in DEFAULT_SITES)


def test_which_codes_mean_blocked():
    assert all(checker.is_blocked(code) for code in (401, 403, 406, 418, 429, 451))
    assert not any(checker.is_blocked(code) for code in (200, 301, 404, 410, 500, 503))


def test_old_418_failures_are_corrected(tmp_path, monkeypatch):
    monkeypatch.setattr(database, "DB_PATH", tmp_path / "test.db")
    monkeypatch.setattr(database, "DEFAULT_SITES", [("Main", "http://main/")])
    database.init_db()
    main = database.list_monitor_ids(None)[0]
    mine = database.add_monitor("Mine", "http://mine/", 30, "me")
    for monitor_id, code in ((main, 418), (main, 503), (mine, 418)):
        database.add_check(monitor_id, {
            "checked_at": time.time(), "is_up": False, "status_code": code,
            "response_ms": 5, "error": f"HTTP {code}",
        })
    with database.connect() as conn:
        conn.execute("PRAGMA user_version = 2")
    database.init_db()
    assert sorted(c["is_up"] for c in database.list_checks(main, 9)) == [False, True]
    assert database.list_checks(mine, 9)[0]["is_up"] is False


def test_every_main_site_has_an_icon():
    folder = Path(app_main.__file__).parent / "static"
    script = (folder / "app.js").read_text(encoding="utf-8")
    for _, url in DEFAULT_SITES:
        host = url.split("/")[2].removeprefix("www.")
        assert f"'{host}':" in script or (folder / "icons" / f"{host}.png").exists(), host


@pytest.mark.parametrize(
    "typed, saved",
    [
        ("railway.com", "https://railway.com/"),
        ("  Railway.com/pricing?a=1 ", "https://railway.com/pricing?a=1"),
        ("http://railway.com", "http://railway.com/"),
        ("https://railway.com", "https://railway.com/"),
        ("shop.example.co.uk:8080", "https://shop.example.co.uk:8080/"),
        ("münchen.de", "https://xn--mnchen-3ya.de/"),
        ("пример.рф", "https://xn--e1afmkfd.xn--p1ai/"),
    ],
)
def test_accepted_urls(monkeypatch, typed, saved):
    monkeypatch.setattr(app_main, "has_domain_zone", real_zone_check)
    assert str(app_main.MonitorIn(name="x", url=typed).url) == saved


@pytest.mark.parametrize(
    "typed",
    ["aboba", "https://aboba", "https://aboba/page.com", "localhost:8000", "123", "1.2",
     "127.0.0.1", "http://[::1]/", "a..com", ".com", "-a.com", "railway.", "railway.c",
     "not a url", "ftp://railway.com", "", " "],
)
def test_refused_urls(client, monkeypatch, typed):
    monkeypatch.setattr(app_main, "has_domain_zone", real_zone_check)
    response = client.post("/api/monitors", json={"name": "x", "url": typed})
    assert response.status_code == 422
    assert client.get("/api/monitors").json() == []


def test_main_sites_pass_the_url_check():
    assert all(real_zone_check(url.split("/")[2]) for _, url in DEFAULT_SITES)
