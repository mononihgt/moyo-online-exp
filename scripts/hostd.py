import fcntl
import http.client
import json
import os
import shutil
import socket
import threading
import time
import urllib.parse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path


def _env_int(name: str, default: int) -> int:
    raw = os.environ.get(name)
    return int(raw) if raw not in (None, "") else default


class DockerUnavailable(RuntimeError):
    pass


class DockerApiError(RuntimeError):
    def __init__(self, status_code: int, message: str) -> None:
        super().__init__(message)
        self.status_code = status_code


class BackupBusy(RuntimeError):
    pass


class _UnixHTTPConnection(http.client.HTTPConnection):
    def __init__(self, socket_path: str, timeout: float) -> None:
        super().__init__("localhost", timeout=timeout)
        self.socket_path = socket_path

    def connect(self) -> None:
        sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        sock.settimeout(self.timeout)
        sock.connect(self.socket_path)
        self.sock = sock


def docker_request(socket_path: str, method: str, path: str, timeout: float = 180.0) -> dict:
    connection = _UnixHTTPConnection(socket_path, timeout)
    try:
        connection.request(method, path, body=b"" if method == "POST" else None)
        response = connection.getresponse()
        raw = response.read()
    except (OSError, http.client.HTTPException) as exc:
        raise DockerUnavailable("Docker 不可用") from exc
    finally:
        connection.close()
    try:
        payload = json.loads(raw.decode("utf-8")) if raw else {}
    except json.JSONDecodeError as exc:
        raise DockerApiError(response.status, "Docker 返回无效响应") from exc
    if response.status >= 400:
        message = payload.get("message") if isinstance(payload, dict) else None
        raise DockerApiError(response.status, message or "Docker 请求失败")
    return payload if isinstance(payload, dict) else {}


def summarize_docker_df(payload: dict) -> dict:
    images = payload.get("Images") or []
    image_count = len(images)
    image_bytes = sum(int(item.get("Size") or 0) for item in images)
    unused_images = [item for item in images if not item.get("Containers")]
    containers = payload.get("Containers") or []
    volumes = payload.get("Volumes") or []
    build = payload.get("BuildCache")
    if isinstance(build, dict):
        build_bytes = int(build.get("TotalSize") or 0)
        build_cleanable = int(build.get("Reclaimable") or 0)
    elif isinstance(build, list):
        build_bytes = sum(int(item.get("Size") or 0) for item in build)
        build_cleanable = sum(
            int(item.get("Size") or 0) for item in build if not item.get("InUse")
        )
    else:
        build_bytes = 0
        build_cleanable = 0
    volume_bytes = sum(
        int((item.get("UsageData") or {}).get("Size") or 0) for item in volumes
    )
    return {
        "available": True,
        "images": {"count": image_count, "sizeBytes": image_bytes},
        "imagesCleanable": {
            "count": len(unused_images),
            "sizeBytes": sum(int(item.get("Size") or 0) for item in unused_images),
        },
        "buildCache": {"sizeBytes": build_bytes, "cleanableBytes": build_cleanable},
        "containers": {
            "count": len(containers),
            "sizeBytes": sum(int(item.get("SizeRw") or 0) for item in containers),
        },
        "volumes": {"count": len(volumes), "sizeBytes": volume_bytes},
    }


def _entry_inodes(path: Path) -> dict[tuple[int, int], int]:
    inodes: dict[tuple[int, int], int] = {}
    for dirpath, _dirnames, filenames in os.walk(path):
        for name in filenames:
            file_path = Path(dirpath) / name
            try:
                info = file_path.stat()
            except FileNotFoundError:
                continue
            inodes[(info.st_dev, info.st_ino)] = info.st_size
    return inodes


def _backup_entry_kind(name: str) -> str:
    if name.startswith(".incomplete-"):
        return "incomplete"
    return "manual"


def plan_backup_cleanup(
    root: Path,
    daily_retention_days: int,
    weekly_retention_days: int,
    now: float | None = None,
) -> dict:
    current = time.time() if now is None else now
    entries: list[dict] = []
    daily_dir = root / "daily"
    weekly_dir = root / "weekly"
    if daily_dir.is_dir():
        for path in sorted(daily_dir.iterdir()):
            if path.is_dir() and not path.is_symlink():
                entries.append({"kind": "daily", "name": f"daily/{path.name}", "path": path})
    if weekly_dir.is_dir():
        for path in sorted(weekly_dir.iterdir()):
            if path.is_dir() and not path.is_symlink():
                entries.append({"kind": "weekly", "name": f"weekly/{path.name}", "path": path})
    if root.is_dir():
        for path in sorted(root.iterdir()):
            if path.name in ("daily", "weekly", ".backup.lock"):
                continue
            if path.is_dir() and not path.is_symlink():
                entries.append(
                    {"kind": _backup_entry_kind(path.name), "name": path.name, "path": path}
                )
    daily_limit = (daily_retention_days - 1) * 86400
    weekly_limit = (weekly_retention_days - 1) * 86400
    cleanable: list[dict] = []
    all_inodes: dict[tuple[int, int], int] = {}
    for entry in entries:
        entry["inodes"] = _entry_inodes(entry["path"])
        all_inodes.update(entry["inodes"])
        age = current - entry["path"].stat().st_mtime
        if entry["kind"] == "daily" and age > daily_limit:
            cleanable.append(entry)
        elif entry["kind"] == "weekly" and age > weekly_limit:
            cleanable.append(entry)
        elif entry["kind"] in ("manual", "incomplete"):
            cleanable.append(entry)
    kept_inodes: set[tuple[int, int]] = set()
    cleanable_ids = {id(entry) for entry in cleanable}
    for entry in entries:
        if id(entry) not in cleanable_ids:
            kept_inodes.update(entry["inodes"])
    cleanable_inodes: dict[tuple[int, int], int] = {}
    for entry in cleanable:
        cleanable_inodes.update(entry["inodes"])
    reclaimed = sum(
        size
        for inode, size in cleanable_inodes.items()
        if inode not in kept_inodes
    )
    counts = {"daily": 0, "weekly": 0, "manual": 0, "incomplete": 0}
    cleanable_counts = {"daily": 0, "weekly": 0, "manual": 0, "incomplete": 0}
    for entry in entries:
        counts[entry["kind"]] += 1
    for entry in cleanable:
        cleanable_counts[entry["kind"]] += 1
    return {
        "available": True,
        "totalBytes": sum(all_inodes.values()),
        "dailyCount": counts["daily"],
        "weeklyCount": counts["weekly"],
        "manualCount": counts["manual"],
        "incompleteCount": counts["incomplete"],
        "cleanable": {
            "count": len(cleanable),
            "bytes": reclaimed,
            "dailyCount": cleanable_counts["daily"],
            "weeklyCount": cleanable_counts["weekly"],
            "manualCount": cleanable_counts["manual"],
            "incompleteCount": cleanable_counts["incomplete"],
            "paths": [entry["path"] for entry in cleanable],
        },
    }


def backups_storage(root: Path, daily_days: int, weekly_days: int) -> dict:
    if not root.is_dir():
        return {"available": False}
    plan = plan_backup_cleanup(root, daily_days, weekly_days)
    cleanable = {
        key: value for key, value in plan["cleanable"].items() if key != "paths"
    }
    return {
        "available": True,
        "totalBytes": plan["totalBytes"],
        "dailyCount": plan["dailyCount"],
        "weeklyCount": plan["weeklyCount"],
        "manualCount": plan["manualCount"],
        "incompleteCount": plan["incompleteCount"],
        "cleanable": cleanable,
    }


def cleanup_backups(root: Path, daily_days: int, weekly_days: int) -> dict:
    if not root.is_dir():
        raise DockerUnavailable("备份目录不可用")
    lock_path = root / ".backup.lock"
    with lock_path.open("a+") as lock_handle:
        try:
            fcntl.flock(lock_handle.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError as exc:
            raise BackupBusy("备份正在进行中，稍后再试") from exc
        try:
            plan = plan_backup_cleanup(root, daily_days, weekly_days)
            deleted = 0
            for path in plan["cleanable"]["paths"]:
                shutil.rmtree(path)
                deleted += 1
        finally:
            fcntl.flock(lock_handle.fileno(), fcntl.LOCK_UN)
    return {"deletedCount": deleted, "reclaimedBytes": plan["cleanable"]["bytes"]}


_storage_cache_lock = threading.Lock()
_storage_cache: dict = {"expires": 0.0, "payload": None}
_cleanup_lock = threading.Lock()


def _settings() -> dict:
    return {
        "docker_socket": os.environ.get("DOCKER_SOCKET", "/var/run/docker.sock"),
        "backup_root": Path(os.environ.get("BACKUP_ROOT", "/backups")),
        "daily_days": _env_int("DAILY_RETENTION_DAYS", 7),
        "weekly_days": _env_int("WEEKLY_RETENTION_DAYS", 28),
        "cache_seconds": _env_int("HOSTD_CACHE_SECONDS", 30),
    }


def _docker_storage(settings: dict) -> dict:
    socket_path = settings["docker_socket"]
    if not Path(socket_path).exists():
        return {"available": False, "error": "Docker 不可用"}
    try:
        payload = docker_request(socket_path, "GET", "/system/df", timeout=10.0)
    except (DockerUnavailable, DockerApiError) as exc:
        return {"available": False, "error": str(exc)}
    return summarize_docker_df(payload)


def storage_payload(settings: dict) -> dict:
    return {
        "docker": _docker_storage(settings),
        "backups": backups_storage(
            settings["backup_root"], settings["daily_days"], settings["weekly_days"]
        ),
    }


def storage(settings: dict) -> dict:
    now = time.monotonic()
    with _storage_cache_lock:
        cached = _storage_cache["payload"]
        if cached is not None and _storage_cache["expires"] > now:
            return cached
    payload = storage_payload(settings)
    with _storage_cache_lock:
        _storage_cache["payload"] = payload
        _storage_cache["expires"] = now + settings["cache_seconds"]
    return payload


def invalidate_storage_cache() -> None:
    with _storage_cache_lock:
        _storage_cache["payload"] = None
        _storage_cache["expires"] = 0.0


class HostdHandler(BaseHTTPRequestHandler):
    server_version = "moyo-hostd"
    protocol_version = "HTTP/1.1"

    def log_message(self, format: str, *args) -> None:
        print(f"{self.address_string()} {format % args}", flush=True)

    def _send_json(self, status_code: int, payload: dict) -> None:
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status_code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self) -> None:
        if self.path == "/healthz":
            self._send_json(200, {"status": "ok"})
            return
        if self.path == "/storage":
            self._send_json(200, storage(_settings()))
            return
        self._send_json(404, {"error": "未找到接口"})

    def do_POST(self) -> None:
        settings = _settings()
        action = self.path.split("?", 1)[0]
        handlers = {
            "/cleanup/docker-build-cache": self._cleanup_docker_build_cache,
            "/cleanup/docker-images": self._cleanup_docker_images,
            "/cleanup/backups": self._cleanup_backups,
        }
        handler = handlers.get(action)
        if handler is None:
            self._send_json(404, {"error": "未找到接口"})
            return
        if not _cleanup_lock.acquire(blocking=False):
            self._send_json(409, {"error": "已有清理任务正在执行"})
            return
        try:
            payload = handler(settings)
        except BackupBusy as exc:
            self._send_json(409, {"error": str(exc)})
            return
        except DockerUnavailable as exc:
            self._send_json(503, {"error": str(exc)})
            return
        except DockerApiError as exc:
            self._send_json(502, {"error": str(exc)})
            return
        except OSError as exc:
            self._send_json(500, {"error": str(exc)})
            return
        finally:
            _cleanup_lock.release()
        invalidate_storage_cache()
        self._send_json(200, payload)

    def _cleanup_docker_build_cache(self, settings: dict) -> dict:
        payload = docker_request(settings["docker_socket"], "POST", "/build/prune", timeout=300.0)
        deleted = payload.get("CachesDeleted") or []
        return {
            "reclaimedBytes": int(payload.get("SpaceReclaimed") or 0),
            "deletedCount": len(deleted) if isinstance(deleted, list) else 0,
        }

    def _cleanup_docker_images(self, settings: dict) -> dict:
        filters = urllib.parse.quote(json.dumps({"dangling": ["false"]}), safe="")
        payload = docker_request(
            settings["docker_socket"], "POST", f"/images/prune?filters={filters}", timeout=300.0
        )
        deleted = payload.get("ImagesDeleted") or []
        return {
            "reclaimedBytes": int(payload.get("SpaceReclaimed") or 0),
            "deletedCount": len(deleted) if isinstance(deleted, list) else 0,
        }

    def _cleanup_backups(self, settings: dict) -> dict:
        return cleanup_backups(
            settings["backup_root"], settings["daily_days"], settings["weekly_days"]
        )


def main() -> None:
    port = _env_int("HOSTD_PORT", 9100)
    server = ThreadingHTTPServer(("0.0.0.0", port), HostdHandler)
    server.serve_forever()


if __name__ == "__main__":
    main()
