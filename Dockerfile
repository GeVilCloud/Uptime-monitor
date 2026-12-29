# Small official image with Python already installed
FROM python:3.14-slim

# Do not write .pyc files; show logs immediately
ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    DB_PATH=/data/uptime.db

WORKDIR /code

# Requirements are copied first: Docker caches this step, so rebuilding after
# a code change does not reinstall every library.
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

COPY app ./app

# Run as a normal user instead of root, and give it the database folder
RUN useradd --create-home appuser && mkdir /data && chown appuser /data
USER appuser

# The database lives here; mount a volume to keep it between containers
VOLUME /data
EXPOSE 8000

HEALTHCHECK --interval=30s --timeout=5s --start-period=5s \
    CMD ["python", "-c", "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8000/api/health', timeout=3)"]

# Keep a single worker process: each extra one would run its own checker
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000"]
