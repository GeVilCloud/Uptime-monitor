"""The web server: the JSON API plus the frontend page.

Start it with:  uvicorn app.main:app --reload
Interactive API docs are generated automatically at /docs
"""

import asyncio
import re
import secrets
from contextlib import asynccontextmanager, suppress
from pathlib import Path
from typing import Annotated, Literal

from fastapi import Cookie, FastAPI, HTTPException, Query, Request, Response
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from pydantic import (
    AfterValidator,
    BaseModel,
    BeforeValidator,
    Field,
    HttpUrl,
    StringConstraints,
)
from pydantic_core import PydanticCustomError

from . import checker, database, reports

STATIC_DIR = Path(__file__).parent / "static"


@asynccontextmanager
async def lifespan(app: FastAPI):
    """Code before "yield" runs at startup, code after it runs at shutdown."""
    database.init_db()
    worker = asyncio.create_task(checker.run_forever())
    yield
    worker.cancel()
    with suppress(asyncio.CancelledError):
        await worker


app = FastAPI(title="Uptime Monitor", lifespan=lifespan)


# --- Visitor cookie ---
# There is no login. Instead, a browser gets a long random ID in a cookie when it
# adds its first website, and sends it back with every request. The ID says which
# websites belong to that browser. It is impossible to guess, but anyone who
# copies the cookie can see and delete those websites.

COOKIE_NAME = "visitor_id"
COOKIE_MAX_AGE = 365 * 24 * 60 * 60  # one year, renewed on every visit

# Endpoints with a parameter of this type receive the cookie (None if missing).
VisitorId = Annotated[str | None, Cookie(alias=COOKIE_NAME)]


def set_visitor_cookie(request: Request, response: Response, visitor_id: str) -> None:
    response.set_cookie(
        COOKIE_NAME,
        visitor_id,
        max_age=COOKIE_MAX_AGE,
        httponly=True,  # JavaScript cannot read it
        samesite="lax",  # other websites cannot use it to add or delete
        secure=request.url.scheme == "https",
    )


# --- Checking the URL of a new monitor ---

# One or more names followed by a zone: "railway.com", "shop.example.co.uk".
# "xn--..." is how zones with other alphabets, such as .рф, are written internally.
DOMAIN = re.compile(
    r"([a-z0-9_]([a-z0-9_-]{0,61}[a-z0-9_])?\.)+([a-z]{2,63}|xn--[a-z0-9-]{2,59})"
)


def add_https(value: object) -> object:
    """Let people type "railway.com" instead of "https://railway.com"."""
    if isinstance(value, str):
        value = value.strip()
        if value and "://" not in value:
            value = "https://" + value
    return value


def has_domain_zone(host: str) -> bool:
    return DOMAIN.fullmatch(host) is not None


def require_domain_zone(url: HttpUrl) -> HttpUrl:
    if not has_domain_zone(url.host or ""):
        raise PydanticCustomError(
            "domain_zone", "Enter a full website address with a domain zone, such as railway.com"
        )
    return url


# Order: add https:// if needed, check that it is a URL, check the domain zone.
WebsiteUrl = Annotated[
    HttpUrl, BeforeValidator(add_https), AfterValidator(require_domain_zone)
]


class MonitorIn(BaseModel):
    """What a client must send to create a monitor.

    FastAPI validates requests against this class and answers with a
    422 error by itself when something is wrong.
    """

    name: Annotated[
        str, StringConstraints(strip_whitespace=True, min_length=1, max_length=100)
    ]
    url: WebsiteUrl  # only http:// and https:// are accepted
    interval_seconds: int = Field(default=database.DEFAULT_INTERVAL, ge=10, le=86400)


# These endpoints are plain "def", not "async def": FastAPI then runs them in a
# thread, so the blocking database calls do not freeze the server.


@app.get("/api/monitors")
def get_monitors(visitor_id: VisitorId = None) -> list[dict]:
    return database.list_monitors(visitor_id)


@app.post("/api/monitors", status_code=201)
def create_monitor(
    monitor: MonitorIn,
    request: Request,
    response: Response,
    visitor_id: VisitorId = None,
) -> dict:
    visitor_id = visitor_id or secrets.token_urlsafe(32)
    set_visitor_cookie(request, response, visitor_id)
    # The background worker notices the new monitor within about a second.
    monitor_id = database.add_monitor(
        monitor.name, str(monitor.url), monitor.interval_seconds, visitor_id
    )
    return {"id": monitor_id}


@app.delete("/api/monitors/{monitor_id}", status_code=204)
def remove_monitor(monitor_id: int, visitor_id: VisitorId = None) -> None:
    # Websites of other visitors are reported as "not found" too.
    monitor = database.get_monitor(monitor_id, visitor_id)
    if monitor is None:
        raise HTTPException(status_code=404, detail="Monitor not found")
    # Hiding the button is not enough: anyone can call the API directly.
    if monitor["main_position"] is not None:
        raise HTTPException(status_code=403, detail="Main websites cannot be deleted")
    database.delete_monitor(monitor_id)


@app.get("/api/monitors/{monitor_id}/checks")
def get_checks(
    monitor_id: int,
    limit: Annotated[int, Query(ge=1, le=1000)] = 50,
    visitor_id: VisitorId = None,
) -> list[dict]:
    if database.get_monitor(monitor_id, visitor_id) is None:
        raise HTTPException(status_code=404, detail="Monitor not found")
    return database.list_checks(monitor_id, limit)


@app.get("/api/report")
def get_report(
    range_name: Annotated[
        Literal["15m", "1h", "24h", "7d"], Query(alias="range")
    ] = "1h",
    visitor_id: VisitorId = None,
) -> dict:
    """Statistics and graph data for the visitor's page, calculated with NumPy."""
    return reports.build_report(range_name, visitor_id)


@app.get("/api/health")
def health() -> dict:
    """Used by Docker to see whether this app itself is alive."""
    return {"status": "ok"}


@app.get("/", include_in_schema=False)
def index(request: Request, visitor_id: VisitorId = None) -> FileResponse:
    response = FileResponse(STATIC_DIR / "index.html")
    if visitor_id:  # renew it, so the cookie of a regular visitor never expires
        set_visitor_cookie(request, response, visitor_id)
    return response


# Serves app.js
app.mount("/static", StaticFiles(directory=STATIC_DIR), name="static")
