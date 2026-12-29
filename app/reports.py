"""Turns raw checks into report numbers with NumPy.

NumPy works on whole arrays at once, so the statistics of a million checks take a
few fast calls instead of a slow Python loop. It only does the maths: the graphs
are drawn in the browser (static/app.js) from the numbers returned here.

Words used below:
  median - the middle value; half of the answers were faster than this
  p95    - 95% of the answers were faster than this (shows the slow moments)
  bucket - one time slot of a graph, for example 30 minutes
"""

import math
import threading
import time

import numpy as np

from . import database

HOUR = 60 * 60

# name -> (seconds per bucket, number of buckets)
RANGES = {
    "15m": (60, 15),
    "1h": (2 * 60, 30),
    "24h": (HOUR // 2, 48),
    "7d": (3 * HOUR, 56),
}


def summarize(
    group: np.ndarray, group_count: int, is_up: np.ndarray, response_ms: np.ndarray
) -> list[dict]:
    """Statistics for many groups of checks at once.

    group[i] is the group number of check i, for example its website or its bucket.
    Response times count successful checks only.
    """
    checks = np.bincount(group, minlength=group_count)
    group, speed = group[is_up], response_ms[is_up]
    successful = np.bincount(group, minlength=group_count)

    # Sort by group, then by speed. Each group is now one block of sorted values:
    # it starts at first[g] and has successful[g] values.
    speed = speed[np.lexsort((speed, group))]
    has_speed = successful > 0
    size = successful[has_speed]
    first = (np.cumsum(successful) - successful)[has_speed]

    def percentile(fraction: float) -> np.ndarray:
        """The value at a fraction of every block (0.5 is the median)."""
        position = first + fraction * (size - 1)
        low = np.floor(position).astype(int)
        high = np.ceil(position).astype(int)
        return speed[low] + (speed[high] - speed[low]) * (position - low)

    columns = {
        "average_ms": np.add.reduceat(speed, first) / size if size.size else size,
        "median_ms": percentile(0.5),
        "p95_ms": percentile(0.95),
        "max_ms": percentile(1),
    }
    result = [
        {"checks": total, "failed": total - good, **dict.fromkeys(columns)}
        for total, good in zip(checks.tolist(), successful.tolist())
    ]
    for name, values in columns.items():
        for index, value in zip(np.flatnonzero(has_speed), values.tolist()):
            result[index][name] = round(value)
    return result


def calculate(range_name: str, monitor_ids: list[int]) -> dict:
    bucket_seconds, bucket_count = RANGES[range_name]
    # Round the end up, so buckets start at tidy times such as 14:00 and 14:30.
    end = math.ceil(time.time() / bucket_seconds) * bucket_seconds
    start = end - bucket_seconds * bucket_count

    long_period = bucket_seconds * bucket_count > HOUR
    table = database.checks_since(start, monitor_ids, read_all=long_period)
    data = table["is_up"], table["response_ms"]

    # The bucket and website number (0, 1, 2...) of all checks, without a loop.
    bucket = ((table["checked_at"] - start) // bucket_seconds).astype(int)
    bucket = np.clip(bucket, 0, bucket_count - 1)
    site = np.searchsorted(monitor_ids, table["monitor_id"])  # ids are sorted

    site_count = len(monitor_ids)
    overall = summarize(np.zeros(len(table), dtype=int), 1, *data)[0]
    sites = summarize(site, site_count, *data)
    # Number every website + bucket pair, to get all small graphs in one go.
    pairs = summarize(site * bucket_count + bucket, site_count * bucket_count, *data)
    for i, (monitor_id, stats) in enumerate(zip(monitor_ids, sites)):
        stats["id"] = monitor_id
        stats["timeline"] = [  # short lists keep the response small
            [b["checks"], b["failed"], b["median_ms"]]
            for b in pairs[i * bucket_count : (i + 1) * bucket_count]
        ]

    return {
        "range": range_name,
        "bucket_seconds": bucket_seconds,
        "bucket_starts": [start + i * bucket_seconds for i in range(bucket_count)],
        "overall": overall,
        "timeline": summarize(bucket, bucket_count, *data),
        "sites": sites,
    }


# Finished reports: (range, monitor ids) -> (valid until, report). Visitors who see
# the same websites share a report, and one visitor never gets another one's.
_cache: dict[tuple, tuple[float, dict]] = {}
_lock = threading.Lock()


def build_report(range_name: str, owner_id: str | None) -> dict:
    """The report for the websites a visitor may see."""
    monitor_ids = database.list_monitor_ids(owner_id)
    key = (str(database.DB_PATH), range_name, tuple(monitor_ids))
    with _lock:  # one at a time, so the same report is not calculated twice
        started = time.monotonic()
        for old in [k for k, (until, _) in _cache.items() if until <= started]:
            del _cache[old]
        if key not in _cache:
            report = calculate(range_name, monitor_ids)
            finished = time.monotonic()
            # Keep it 50 times longer than it took: 0.01 s of work is kept for half
            # a second, 2 s of work (7 days of data) for almost two minutes.
            _cache[key] = (finished + 50 * (finished - started), report)
        return _cache[key][1]
