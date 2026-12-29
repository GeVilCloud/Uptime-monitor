"""The background worker that visits the websites.

run_forever() wakes up every second, asks the database which monitors are due,
and starts a check for each. Checks run concurrently with asyncio, so one slow
website does not delay the others.
"""

import asyncio
import logging
import time

import httpx

from . import database

log = logging.getLogger("uvicorn.error")

TIMEOUT_SECONDS = 10
MAX_PARALLEL_CHECKS = 20
KEEP_CHECKS_DAYS = 30
CLEANUP_EVERY_SECONDS = 60 * 60


async def check_url(client: httpx.AsyncClient, url: str) -> dict:
    """Visit a URL once. "Up" means it answered with a status code below 400."""
    result = {
        "checked_at": time.time(),
        "is_up": False,
        "status_code": None,
        "response_ms": None,
        "error": None,
    }
    start = time.perf_counter()  # more precise than time.time() for durations
    try:
        async with asyncio.timeout(TIMEOUT_SECONDS):
            # stream() gives us the status without downloading the whole page.
            async with client.stream("GET", url) as response:
                result["status_code"] = response.status_code
                result["response_ms"] = round((time.perf_counter() - start) * 1000)
                result["is_up"] = response.status_code < 400
                if not result["is_up"]:
                    result["error"] = f"HTTP {response.status_code}"
    except (TimeoutError, httpx.TimeoutException):
        result["error"] = f"No answer within {TIMEOUT_SECONDS} seconds"
    except Exception as exc:  # DNS failure, refused connection, bad certificate...
        result["error"] = str(exc) or type(exc).__name__
    return result


async def run_forever() -> None:
    in_progress: dict[int, asyncio.Task] = {}  # monitor id -> running check
    slots = asyncio.Semaphore(MAX_PARALLEL_CHECKS)
    next_cleanup = 0.0

    async def check_and_save(monitor: dict) -> None:
        try:
            async with slots:
                result = await check_url(client, monitor["url"])
            # sqlite3 is blocking, so it runs in a thread to keep the server responsive.
            await asyncio.to_thread(database.add_check, monitor["id"], result)
        except Exception:
            log.exception("Could not save check for monitor %s", monitor["id"])
        finally:
            in_progress.pop(monitor["id"], None)

    async with httpx.AsyncClient(
        follow_redirects=True,
        timeout=TIMEOUT_SECONDS,
        headers={"User-Agent": "uptime-monitor/1.0"},
    ) as client:
        try:
            while True:
                try:
                    for monitor in await asyncio.to_thread(database.list_due_monitors):
                        if monitor["id"] not in in_progress:
                            in_progress[monitor["id"]] = asyncio.create_task(
                                check_and_save(monitor)
                            )
                    if time.time() >= next_cleanup:
                        await asyncio.to_thread(
                            database.delete_old_checks, KEEP_CHECKS_DAYS
                        )
                        next_cleanup = time.time() + CLEANUP_EVERY_SECONDS
                except Exception:
                    # A temporary error must not stop monitoring forever.
                    log.exception("Checker loop error, will retry")
                await asyncio.sleep(1)
        finally:
            # The server is stopping: cancel checks that are still running.
            running = list(in_progress.values())
            for task in running:
                task.cancel()
            await asyncio.gather(*running, return_exceptions=True)
