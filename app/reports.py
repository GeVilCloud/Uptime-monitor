"""Turns raw checks into report numbers with NumPy.

NumPy works on whole arrays at once, so "the median of 100,000 values" is one
fast call instead of a Python loop. It only does the maths: the graphs are
drawn in the browser (static/app.js) from the numbers returned here.

Words used below:
  median - the middle value; half of the answers were faster than this
  p95    - 95% of the answers were faster than this (shows the slow moments)
  bucket - one time slot of a graph, for example 30 minutes
"""

import math
import time

import numpy as np

from . import database

HOUR = 60 * 60

# name -> (seconds per bucket, number of buckets)
RANGES = {
    "1h": (2 * 60, 30),
    "24h": (HOUR // 2, 48),
    "7d": (3 * HOUR, 56),
    "30d": (12 * HOUR, 60),
}


def clean(value: float, digits: int = 0) -> float | None:
    """Convert a NumPy number to a normal one. JSON has no NaN, so use None."""
    return None if np.isnan(value) else round(float(value), digits)


def summarize(is_up: np.ndarray, response_ms: np.ndarray) -> dict:
    """Statistics for a group of checks. Speed counts successful checks only."""
    speed = response_ms[is_up]
    has_speed = speed.size > 0
    median, p95 = np.percentile(speed, [50, 95]) if has_speed else (np.nan, np.nan)
    return {
        "checks": int(is_up.size),
        "failed": int(np.count_nonzero(~is_up)),
        "uptime": clean(is_up.mean() * 100, 2) if is_up.size else None,
        "average_ms": clean(speed.mean()) if has_speed else None,
        "median_ms": clean(median),
        "p95_ms": clean(p95),
        "max_ms": clean(speed.max()) if has_speed else None,
    }


def build_report(range_name: str, owner_id: str | None) -> dict:
    bucket_seconds, bucket_count = RANGES[range_name]
    # Round the end up, so buckets start at tidy times such as 14:00 and 14:30.
    end = math.ceil(time.time() / bucket_seconds) * bucket_seconds
    start = end - bucket_seconds * bucket_count

    # One row per check, oldest first. The dtype turns NULL into NaN.
    rows = database.checks_since(start, owner_id)
    table = np.array(rows, dtype=float).reshape(-1, 4)
    monitor_ids, checked_at, up, response_ms = table.T  # .T gives us the columns
    is_up = up == 1

    # The bucket number of every check, calculated for all rows at once.
    bucket = ((checked_at - start) // bucket_seconds).astype(int)
    bucket = np.clip(bucket, 0, bucket_count - 1)

    def per_bucket(mask: np.ndarray) -> list[dict]:
        """Split the selected checks into buckets and summarize each one."""
        # Rows are sorted by time, so each bucket is one continuous slice.
        edges = np.searchsorted(bucket[mask], np.arange(1, bucket_count))
        return [
            summarize(u, r)
            for u, r in zip(np.split(is_up[mask], edges), np.split(response_ms[mask], edges))
        ]

    everything = np.ones(len(table), dtype=bool)
    sites = []
    for monitor in database.list_monitor_names(owner_id):
        mask = monitor_ids == monitor["id"]
        sites.append(
            {
                **monitor,
                **summarize(is_up[mask], response_ms[mask]),
                "trend_ms": [b["median_ms"] for b in per_bucket(mask)],
            }
        )

    return {
        "range": range_name,
        "bucket_seconds": bucket_seconds,
        "bucket_starts": [start + i * bucket_seconds for i in range(bucket_count)],
        "overall": summarize(is_up, response_ms),
        "timeline": per_bucket(everything),
        "sites": sites,
    }
