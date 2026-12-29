"""Run with:  python -m pytest

The tests use a temporary database and a small local web server,
so they need no internet access.
"""

import threading
import time
from http.server import BaseHTTPRequestHandler, HTTPServer

import pytest
from fastapi.testclient import TestClient

from app import database, reports
from app.main import app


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
    """A local website: /ok answers 200, everything else answers 500."""

    class Handler(BaseHTTPRequestHandler):
        def do_GET(self):
            self.send_response(200 if self.path == "/ok" else 500)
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
    assert monitor["uptime_24h"] == 100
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
        {"name": "x", "url": "not a url"},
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
    assert client.get("/static/style.css").status_code == 200


def test_missing_main_sites_come_back_in_order(tmp_path, monkeypatch):
    monkeypatch.setattr(database, "DB_PATH", tmp_path / "test.db")
    monkeypatch.setattr(database, "DEFAULT_SITES", [("A", "http://a/"), ("B", "http://b/")])
    database.init_db()
    database.add_monitor("Mine", "http://mine/", 60, "me")
    database.delete_monitor(database.list_monitors("me")[0]["id"])
    database.init_db()  # what happens at a restart
    expected = [("A", True), ("B", True), ("Mine", False)]
    assert [(m["name"], m["is_main"]) for m in database.list_monitors("me")] == expected
    assert [m["name"] for m in database.list_monitor_names("me")] == ["A", "B", "Mine"]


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
    assert (overall["checks"], overall["failed"], overall["uptime"]) == (5, 2, 60)
    assert (overall["average_ms"], overall["median_ms"]) == (200, 200)
    assert (overall["p95_ms"], overall["max_ms"]) == (290, 300)
    assert len(report["timeline"]) == len(report["bucket_starts"]) == 30
    assert report["timeline"][-1]["median_ms"] == 200
    assert report["timeline"][-2]["failed"] == 2
    assert report["sites"][0]["trend_ms"][-2:] == [None, 200]
    assert report["sites"][1]["checks"] == 0 and report["sites"][1]["uptime"] is None


@pytest.mark.parametrize("name", ["1h", "24h", "7d", "30d"])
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
