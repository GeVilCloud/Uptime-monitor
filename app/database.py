"""Everything that talks to the SQLite database.

SQLite stores all data in a single file, so no database server is needed.
Times are stored as Unix timestamps (seconds since 1970, UTC).

Two tables:
  monitors - the websites we watch
  checks   - the result of every check (many checks belong to one monitor)
"""

import os
import sqlite3
import time
from contextlib import contextmanager
from pathlib import Path

DB_PATH = Path(os.getenv("DB_PATH", "data/uptime.db"))

DAY = 24 * 60 * 60
DEFAULT_INTERVAL = 30  # seconds between two checks of a website

# The main websites, shown to all users in this order. They cannot be deleted in
# the app, and any that are missing are added again when the server starts.
DEFAULT_SITES = [
    ("Google", "https://www.google.com/"),
    ("YouTube", "https://www.youtube.com/"),
    ("Instagram", "https://www.instagram.com/"),
    ("TikTok", "https://www.tiktok.com/"),
    ("Facebook", "https://www.facebook.com/"),
    ("Discord", "https://discord.com/"),
    ("Steam", "https://store.steampowered.com/"),
    ("X", "https://x.com/"),
    ("Reddit", "https://www.reddit.com/"),
    ("Twitch", "https://www.twitch.tv/"),
    ("Netflix", "https://www.netflix.com/"),
    ("GitHub", "https://github.com/"),
]

SCHEMA = """
CREATE TABLE IF NOT EXISTS monitors (
    id               INTEGER PRIMARY KEY AUTOINCREMENT,
    name             TEXT    NOT NULL,
    url              TEXT    NOT NULL,
    interval_seconds INTEGER NOT NULL,
    created_at       REAL    NOT NULL,
    main_position    INTEGER            -- place among the main websites,
                                        -- NULL if a visitor added this one
    owner_id         TEXT               -- cookie ID of the visitor who added it,
                                        -- NULL for main websites
);

CREATE TABLE IF NOT EXISTS checks (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    monitor_id  INTEGER NOT NULL REFERENCES monitors(id) ON DELETE CASCADE,
    checked_at  REAL    NOT NULL,
    is_up       INTEGER NOT NULL,   -- 1 = up, 0 = down
    status_code INTEGER,            -- NULL if the site never answered
    response_ms INTEGER,            -- NULL if the site never answered
    error       TEXT                -- NULL if the site is up
);

-- Makes "latest checks of monitor X" fast even with many rows.
CREATE INDEX IF NOT EXISTS idx_checks_monitor_time
    ON checks (monitor_id, checked_at);
"""


# SQL condition: a visitor sees the main websites and the ones they added.
VISIBLE = "(main_position IS NOT NULL OR owner_id = ?)"


@contextmanager
def connect():
    """Open a connection, commit on success, roll back on error, always close."""
    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row  # lets us read columns by name
    conn.execute("PRAGMA foreign_keys = ON")  # needed for ON DELETE CASCADE
    try:
        with conn:
            yield conn
    finally:
        conn.close()


def init_db() -> None:
    DB_PATH.parent.mkdir(parents=True, exist_ok=True)
    with connect() as conn:
        # WAL lets the API read while the checker is writing.
        conn.execute("PRAGMA journal_mode = WAL")
        conn.executescript(SCHEMA)
        # Databases from older versions do not have these columns yet.
        columns = [row["name"] for row in conn.execute("PRAGMA table_info(monitors)")]
        if "main_position" not in columns:
            conn.execute("ALTER TABLE monitors ADD COLUMN main_position INTEGER")
        if "owner_id" not in columns:
            conn.execute("ALTER TABLE monitors ADD COLUMN owner_id TEXT")
        # user_version is a free number SQLite keeps in the file. We use it to
        # remember which one-time changes were already made to this database.
        if conn.execute("PRAGMA user_version").fetchone()[0] == 1:
            # The default used to be 60 seconds.
            conn.execute(
                "UPDATE monitors SET interval_seconds = ? WHERE interval_seconds = 60",
                (DEFAULT_INTERVAL,),
            )
        conn.execute("PRAGMA user_version = 2")
        sync_main_sites(conn)


def sync_main_sites(conn: sqlite3.Connection) -> None:
    """Make the main websites in the database match DEFAULT_SITES."""
    conn.execute("UPDATE monitors SET main_position = NULL")
    for position, (name, url) in enumerate(DEFAULT_SITES):
        # Skip websites with an owner: a visitor may have added the same URL.
        row = conn.execute(
            "SELECT MIN(id) AS id FROM monitors WHERE url = ? AND owner_id IS NULL",
            (url,),
        ).fetchone()
        if row["id"] is None:
            conn.execute(
                "INSERT INTO monitors"
                " (name, url, interval_seconds, created_at, main_position)"
                " VALUES (?, ?, ?, ?, ?)",
                (name, url, DEFAULT_INTERVAL, time.time(), position),
            )
        else:
            conn.execute(
                "UPDATE monitors SET main_position = ? WHERE id = ?",
                (position, row["id"]),
            )


# The "?" placeholders below keep user input separate from the SQL code,
# which prevents SQL injection. Never build queries by joining strings.


def add_monitor(name: str, url: str, interval_seconds: int, owner_id: str) -> int:
    with connect() as conn:
        cursor = conn.execute(
            "INSERT INTO monitors (name, url, interval_seconds, created_at, owner_id)"
            " VALUES (?, ?, ?, ?, ?)",
            (name, url, interval_seconds, time.time(), owner_id),
        )
        return cursor.lastrowid


def delete_monitor(monitor_id: int) -> bool:
    """Delete a monitor and its checks. Returns False if it did not exist."""
    with connect() as conn:
        cursor = conn.execute("DELETE FROM monitors WHERE id = ?", (monitor_id,))
        return cursor.rowcount > 0


def get_monitor(monitor_id: int, owner_id: str | None) -> dict | None:
    """One monitor, or None if it does not exist or belongs to someone else."""
    with connect() as conn:
        row = conn.execute(
            f"SELECT * FROM monitors WHERE id = ? AND {VISIBLE}",
            (monitor_id, owner_id),
        ).fetchone()
        return dict(row) if row else None


def list_monitors(owner_id: str | None) -> list[dict]:
    """The monitors a visitor may see, with their latest check and uptime over the last 24 hours."""
    with connect() as conn:
        rows = conn.execute(
            f"""
            SELECT m.*,
                   c.checked_at, c.is_up, c.status_code, c.response_ms, c.error,
                   (SELECT ROUND(AVG(is_up) * 100, 2) FROM checks
                     WHERE monitor_id = m.id AND checked_at >= ?) AS uptime_24h
              FROM monitors m
              LEFT JOIN checks c ON c.id = (
                   SELECT id FROM checks WHERE monitor_id = m.id
                    ORDER BY checked_at DESC LIMIT 1)
             WHERE {VISIBLE}
             ORDER BY m.main_position IS NULL, m.main_position, m.id
            """,
            (time.time() - DAY, owner_id),
        ).fetchall()

    monitors = []
    for row in rows:
        monitor = dict(row)
        is_up = monitor.pop("is_up")
        del monitor["owner_id"]  # secret: it works like a password
        monitor["is_main"] = monitor.pop("main_position") is not None
        monitor["status"] = "pending" if is_up is None else "up" if is_up else "down"
        monitors.append(monitor)
    return monitors


def list_due_monitors() -> list[dict]:
    """Monitors never checked, or last checked longer ago than their interval."""
    with connect() as conn:
        rows = conn.execute(
            """
            SELECT m.id, m.url FROM monitors m
             WHERE (m.main_position IS NOT NULL OR m.owner_id IS NOT NULL)
               AND COALESCE((SELECT MAX(checked_at) FROM checks
                              WHERE monitor_id = m.id), 0)
                   + m.interval_seconds <= ?
            """,
            (time.time(),),
        ).fetchall()
        return [dict(row) for row in rows]


def add_check(monitor_id: int, result: dict) -> None:
    with connect() as conn:
        # "WHERE EXISTS": the monitor may be deleted while its check is running.
        conn.execute(
            """
            INSERT INTO checks
                   (monitor_id, checked_at, is_up, status_code, response_ms, error)
            SELECT ?, ?, ?, ?, ?, ?
             WHERE EXISTS (SELECT 1 FROM monitors WHERE id = ?)
            """,
            (
                monitor_id,
                result["checked_at"],
                result["is_up"],
                result["status_code"],
                result["response_ms"],
                result["error"],
                monitor_id,
            ),
        )


def list_checks(monitor_id: int, limit: int) -> list[dict]:
    """The latest checks of one monitor, newest first."""
    with connect() as conn:
        rows = conn.execute(
            "SELECT checked_at, is_up, status_code, response_ms, error FROM checks"
            " WHERE monitor_id = ? ORDER BY checked_at DESC LIMIT ?",
            (monitor_id, limit),
        ).fetchall()
        return [{**dict(row), "is_up": bool(row["is_up"])} for row in rows]


def list_monitor_names(owner_id: str | None) -> list[dict]:
    with connect() as conn:
        rows = conn.execute(
            f"SELECT id, name FROM monitors WHERE {VISIBLE}"
            " ORDER BY main_position IS NULL, main_position, id",
            (owner_id,),
        ).fetchall()
        return [dict(row) for row in rows]


def checks_since(start: float, owner_id: str | None) -> list[tuple]:
    """Checks a visitor may see after a moment, oldest first, as rows for NumPy."""
    with connect() as conn:
        conn.row_factory = None  # plain tuples: faster for many rows
        return conn.execute(
            "SELECT monitor_id, checked_at, is_up, response_ms FROM checks"
            " WHERE checked_at >= ?"
            f" AND monitor_id IN (SELECT id FROM monitors WHERE {VISIBLE})"
            " ORDER BY checked_at",
            (start, owner_id),
        ).fetchall()


def delete_old_checks(days: int) -> None:
    with connect() as conn:
        conn.execute(
            "DELETE FROM checks WHERE checked_at < ?", (time.time() - days * DAY,)
        )
