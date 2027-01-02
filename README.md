[README.md](https://github.com/user-attachments/files/36988536/README.md)
# Uptime-monitor

A small website uptime monitor. Add a URL, and the app visits it on a schedule
and shows whether it is up, how fast it answers, and reports with graphs.

100 main websites (Google, YouTube, Instagram, TikTok, Discord, Steam and more) are
always there and cannot be deleted in the app. To change them, edit `app/sites.py`
and restart. A main website removed from that
list is hidden and no longer checked.

Websites you add are visible only to you, and only you can delete them.

**Stack:** Python, FastAPI, SQLite, httpx, NumPy, and a plain HTML/CSS/JavaScript page.

## Run locally

Requires Python 3.11 or newer. On Windows (PowerShell):

```powershell
python -m venv .venv
.venv\Scripts\python -m pip install -r requirements-dev.txt
.venv\Scripts\python -m uvicorn app.main:app --reload
```

On macOS/Linux use `.venv/bin/python` instead of `.venv\Scripts\python`.

- App: http://localhost:8000
- Interactive API docs: http://localhost:8000/docs

Run the tests with `.venv\Scripts\python -m pytest`.

## Run with Docker

```
docker build -t uptime-monitor .
docker run -d --name uptime-monitor -p 127.0.0.1:8000:8000 -v uptime-data:/data uptime-monitor
```

`-v uptime-data:/data` keeps the database when the container is replaced.

Inside a container, `localhost` means the container itself. To monitor something
running on your own computer with Docker Desktop, use `http://host.docker.internal:PORT`.

## How it works

```
Browser ──HTTP──> main.py (API) ──> database.py ──> SQLite file
                                        ▲
Websites <──GET── checker.py (worker) ──┘
```

| File | Job |
| --- | --- |
| `app/main.py` | API endpoints, input validation, starts the worker |
| `app/checker.py` | Background loop that visits the websites |
| `app/database.py` | Tables and all SQL queries |
| `app/reports.py` | Calculates the report numbers with NumPy |
| `app/sites.py` | The list of main websites |
| `app/static/icons/` | Website icons, named after the address (`ebay.com.png`) |
| `app/static/` | The frontend: `index.html` (page and styles) and `app.js` (loads data, draws graphs) |
| `tests/test_app.py` | Automated tests |

1. When the server starts, it creates the tables and starts the worker.
2. Every second the worker asks the database which monitors are due. By default
   each website is checked every 30 seconds.
3. It sends a GET request to each one, several at a time, and saves the result.
4. The frontend reads those results through the API and updates every 30 seconds.

A site is **up** if it answers with a status code below 400 (after redirects)
within 10 seconds. Otherwise it is **down**. Uptime is the percentage of
successful checks. Results older than 8 days are deleted.

Many big websites refuse automated programs with a code such as 401, 403, 418 or 429.
For the main websites every code from 400 to 499, except 404 and 410 (page not found),
counts as up, because the website did answer. Click a website to see if it does this.
For websites you add, these codes count as down. The page shows **Slow** if the last answer took 750 ms or more.

"Up" means the website answered this computer. Big sites can show an error page
with a normal status code, or block automated requests, so this is not an official
status page.

### Private websites (cookie)

There are no accounts. When a browser adds its first website, the server gives it a
random ID in a cookie named `visitor_id` and saves that ID with the website. The API
then returns only the main websites and the ones with a matching ID, and the reports
use the same rule.

- Another browser, another device or a private window is a different visitor.
- Deleting the cookie means losing access to the websites you added.
- The cookie lasts one year and is renewed whenever you open the page.
- Browsers treat `localhost` and `127.0.0.1` as different sites with separate
  cookies, so always use the same address.

Starred websites are saved in the browser's local storage, not on the server.

### Reports

NumPy calculates the numbers and the browser draws them as SVG graphs. You can
choose the last 15 minutes, hour, 24 hours or 7 days. Response times count successful
checks only.

- **Median:** half of the answers were faster than this. One very slow answer
  hardly changes it, unlike the average.
- **95th percentile:** 95% of the answers were faster. It shows the slow moments.

## API

| Method | Path | Description |
| --- | --- | --- |
| GET | `/api/monitors` | List the monitors you can see, with current status |
| POST | `/api/monitors` | Create a monitor |
| DELETE | `/api/monitors/{id}` | Delete a monitor and its history (403 for main websites) |
| GET | `/api/monitors/{id}/checks?limit=50` | Latest checks, newest first |
| GET | `/api/report?range=1h` | Statistics and graph data; range is `15m`, `1h`, `24h` or `7d` |
| GET | `/api/health` | Is this app itself running? |

Body for creating a monitor (`interval_seconds` is optional, 10 to 86400, default 30):

```json
{"name": "Example", "url": "https://example.com", "interval_seconds": 30}
```

`https://` is added if the URL has no `http://` or `https://`. The address needs a
domain zone, such as `.com` or `.de`, so `localhost` and IP addresses are refused.

## Settings

`DB_PATH` environment variable: location of the database file (default `data/uptime.db`).

## Potential issues

### False positives: a website is shown as down, but it works

Some websites marked **down** may actually be online. In monitoring this is called a
**false positive**: a false alarm. It can happen when:

- **The website blocks automated requests.** It opens in a browser but refuses the
  checker. For the main websites most 4xx codes already count as up, but a block with
  a 5xx code, or no answer at all, still counts as down. For websites you add, any
  code of 400 or higher counts as down.
- **The website is slow.** An answer that takes more than 10 seconds counts as down.
- **The problem is on our side.** All checks come from one computer, so its internet
  connection, DNS, VPN or firewall can make working websites look down. If many
  websites go down at the same moment, check your own connection first.
- **The website is unavailable only from your region.**

If a website is shown as down, open it in a browser or look at its official status page
before trusting the result.

## Security

The visitor cookie is not a login: anyone who copies it gets the same access. Whoever
can read the database file sees every website. The server also requests any URL a user enters, including
addresses on your private network. Keep it on your own machine, as the commands
above do, and add authentication and HTTPS before exposing it to the internet.

## AI Disclosure

Clode Opus 5.5 was used to verify the integrity and usability of the backend; V0 mini was used to edit the frontend and find the weak spots.

## Contributors

| Name | GitHub | Part |
| --- | --- | --- |
| Georgy Vilisov | [GeVilCloud](https://github.com/GeVilCloud) | Frontend |
| Daniil Streltsov | [DaniilStreltsov](https://github.com/DaniilStreltsov) | Backend |
