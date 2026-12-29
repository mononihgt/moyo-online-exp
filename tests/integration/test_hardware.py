import io
import os
import shutil
import socket
import subprocess
import sys
import time
import uuid
from datetime import datetime, timedelta
from pathlib import Path

import httpx
import pytest
from PIL import Image

from conftest import (
    ARTIFACTS,
    ApiClient,
    ServerHandle,
    _mysql_connection,
    create_instruction,
    create_map_group,
    create_troop_profile,
    reset_database,
)

ROOT = Path(__file__).resolve().parents[2]
HOSTD_PATH = ROOT / "scripts" / "hostd.py"


def _free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


def _image_bytes(color: tuple[int, int, int]) -> bytes:
    image = Image.new("RGB", (12, 12), color)
    buffer = io.BytesIO()
    image.save(buffer, format="PNG")
    return buffer.getvalue()


def _upload_asset(admin: ApiClient, data: bytes, filename: str) -> dict:
    response = admin.request(
        "POST",
        "/admin/api/media",
        files={"file": (filename, data, "image/png")},
        data={"kind": "map"},
    )
    assert response.status_code == 200, response.text
    return response.json()["asset"]


def _media_path(media_root: Path, asset: dict) -> Path:
    digest = asset["sha256"].split(":", 1)[1]
    return media_root / digest[:2] / f"{digest}.png"


@pytest.fixture
def hardware_server():
    reset_database()
    handle = ServerHandle({"HOSTD_URL": "http://127.0.0.1:1"})
    handle.start()
    yield handle
    handle.stop()


@pytest.mark.integration
def test_hardware_stats_and_storage_without_hostd(hardware_server):
    anonymous = ApiClient(hardware_server.base_url)
    assert anonymous.request("GET", "/admin/api/hardware/stats").status_code == 401
    assert anonymous.request("GET", "/admin/api/hardware/storage").status_code == 401
    admin = ApiClient(hardware_server.base_url).login_admin()
    stats = admin.json("GET", "/admin/api/hardware/stats")
    assert stats["cpu"]["cores"] >= 1
    assert 0 <= stats["cpu"]["percent"] <= 100
    assert len(stats["cpu"]["loadAvg"]) == 3
    assert stats["memory"]["totalBytes"] > 0
    assert 0 <= stats["memory"]["percent"] <= 100
    assert stats["disk"]["totalBytes"] > 0
    assert "bytesRecv" in stats["network"]
    assert "bytesSent" in stats["network"]
    assert stats["process"]["rssBytes"] > 0
    assert stats["uptimeSeconds"] >= 0

    storage = admin.json("GET", "/admin/api/hardware/storage")
    assert storage["hostdAvailable"] is False
    assert storage["docker"] == {"available": False}
    assert storage["backups"] == {"available": False}
    assert storage["disk"]["totalBytes"] > 0
    assert storage["database"]["sizeBytes"] > 0
    assert storage["media"]["cleanable"]["count"] == 0
    admin.close()
    anonymous.close()


@pytest.mark.integration
def test_hardware_media_cleanup_keeps_referenced_and_recent(hardware_server):
    admin = ApiClient(hardware_server.base_url).login_admin()
    used_asset = _upload_asset(admin, _image_bytes((20, 110, 190)), "used.png")
    unused_asset = _upload_asset(admin, _image_bytes((190, 70, 30)), "unused.png")
    profile = create_troop_profile(admin)
    map_group = create_map_group(admin, profile["id"])
    create_instruction(
        admin,
        map_group["id"],
        1,
        f"![引用](asset://{used_asset['id']})",
        publish=False,
    )
    connection = _mysql_connection()
    try:
        with connection.cursor() as cursor:
            old_time = datetime.now() - timedelta(hours=48)
            cursor.execute(
                "UPDATE media_assets SET uploaded_at = %s WHERE id IN (%s, %s)",
                (old_time, used_asset["id"], unused_asset["id"]),
            )
    finally:
        connection.close()

    media_root = ARTIFACTS / "test-media" / str(hardware_server.port)
    old_orphan = media_root / "ff" / f"{uuid.uuid4().hex}.png"
    old_orphan.parent.mkdir(parents=True, exist_ok=True)
    old_orphan.write_bytes(b"o" * 77)
    old_ts = time.time() - 48 * 3600
    os.utime(old_orphan, (old_ts, old_ts))
    fresh_orphan = media_root / "fe" / f"{uuid.uuid4().hex}.png"
    fresh_orphan.parent.mkdir(parents=True, exist_ok=True)
    fresh_orphan.write_bytes(b"n" * 33)

    storage = admin.json("GET", "/admin/api/hardware/storage")
    cleanable = storage["media"]["cleanable"]
    assert cleanable["assetCount"] == 1
    assert cleanable["fileCount"] == 1
    assert cleanable["count"] == 2
    assert cleanable["bytes"] == unused_asset["sizeBytes"] + 77
    assert storage["media"]["assetCount"] == 2
    assert storage["media"]["fileCount"] == 4

    without_csrf = admin.client.request(
        "POST", "/admin/api/hardware/cleanup", json={"targets": ["media"]}
    )
    assert without_csrf.status_code == 403
    assert without_csrf.json()["detail"] == "CSRF 校验失败"

    unavailable = admin.request(
        "POST", "/admin/api/hardware/cleanup", json={"targets": ["docker"]}
    )
    assert unavailable.status_code == 503
    assert unavailable.json()["detail"] == "维护服务不可用"

    result = admin.json(
        "POST", "/admin/api/hardware/cleanup", json={"targets": ["media"]}
    )
    assert result["reclaimedBytes"] == unused_asset["sizeBytes"] + 77
    assert result["results"]["media"] == {
        "deletedAssets": 1,
        "deletedFiles": 2,
        "reclaimedBytes": unused_asset["sizeBytes"] + 77,
    }
    assert not _media_path(media_root, unused_asset).exists()
    assert _media_path(media_root, used_asset).exists()
    assert not old_orphan.exists()
    assert fresh_orphan.exists()

    media = admin.json("GET", "/admin/api/media")["media"]
    media_ids = {item["id"] for item in media}
    assert used_asset["id"] in media_ids
    assert unused_asset["id"] not in media_ids

    entries = admin.json("GET", "/admin/api/audit?limit=500")["entries"]
    cleanup_entries = [entry for entry in entries if entry["action"] == "hardware_cleanup"]
    assert len(cleanup_entries) == 1
    assert cleanup_entries[0]["targetType"] == "system"
    assert cleanup_entries[0]["targetId"] == "hardware"
    assert cleanup_entries[0]["payload"]["targets"] == ["media"]
    assert cleanup_entries[0]["payload"]["results"]["media"]["deletedAssets"] == 1

    after = admin.json("GET", "/admin/api/hardware/storage")
    assert after["media"]["cleanable"]["count"] == 0
    assert after["media"]["assetCount"] == 1
    assert after["media"]["fileCount"] == 2
    admin.close()


def _make_backup_root(root: Path) -> None:
    now = time.time()

    def write(relative: str, size: int, mtime: float) -> Path:
        path = root / relative
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(b"b" * size)
        os.utime(path, (mtime, mtime))
        os.utime(path.parent, (mtime, mtime))
        return path

    write("daily/20261201T020000/moyo.sql.gz", 120, now - 8 * 86400)
    write("daily/20261228T020000/moyo.sql.gz", 200, now - 86400)
    write("weekly/2026-W52/moyo.sql.gz", 80, now - 2 * 86400)
    write("pre-manual/daily/20261220T020000/moyo.sql.gz", 40, now - 86400)
    write(".incomplete-stale/moyo.sql.gz", 15, now - 86400)
    (root / ".backup.lock").write_text("")


@pytest.mark.integration
def test_hardware_backup_cleanup_with_real_hostd():
    work_dir = ARTIFACTS / f"hostd-test-{uuid.uuid4().hex[:8]}"
    backup_root = work_dir / "backups"
    backup_root.mkdir(parents=True)
    _make_backup_root(backup_root)
    port = _free_port()
    log_path = ARTIFACTS / f"hostd-{port}.log"
    env = os.environ.copy()
    env.update(
        {
            "BACKUP_ROOT": str(backup_root),
            "DOCKER_SOCKET": str(work_dir / "missing-docker.sock"),
            "HOSTD_PORT": str(port),
            "HOSTD_CACHE_SECONDS": "0",
            "PYTHONUNBUFFERED": "1",
        }
    )
    log_handle = log_path.open("wb")
    hostd_process = subprocess.Popen(
        [sys.executable, str(HOSTD_PATH)],
        env=env,
        stdout=log_handle,
        stderr=subprocess.STDOUT,
    )
    handle = None
    admin = None
    try:
        deadline = time.monotonic() + 15
        while time.monotonic() < deadline:
            try:
                response = httpx.get(f"http://127.0.0.1:{port}/healthz", timeout=1)
                if response.status_code == 200:
                    break
            except httpx.HTTPError:
                pass
            if hostd_process.poll() is not None:
                raise AssertionError("hostd exited early")
            time.sleep(0.1)
        else:
            raise AssertionError("hostd did not become healthy")

        direct = httpx.get(f"http://127.0.0.1:{port}/storage", timeout=5).json()
        assert direct["docker"]["available"] is False
        backups = direct["backups"]
        assert backups["available"] is True
        assert backups["dailyCount"] == 2
        assert backups["weeklyCount"] == 1
        assert backups["manualCount"] == 1
        assert backups["incompleteCount"] == 1
        assert backups["cleanable"]["count"] == 3
        assert backups["cleanable"]["bytes"] == 120 + 40 + 15
        docker_prune = httpx.post(
            f"http://127.0.0.1:{port}/cleanup/docker-build-cache", timeout=5
        )
        assert docker_prune.status_code == 503
        assert docker_prune.json()["error"] == "Docker 不可用"

        reset_database()
        handle = ServerHandle({"HOSTD_URL": f"http://127.0.0.1:{port}"})
        handle.start()
        admin = ApiClient(handle.base_url).login_admin()
        storage = admin.json("GET", "/admin/api/hardware/storage")
        assert storage["hostdAvailable"] is True
        assert storage["docker"]["available"] is False
        assert storage["backups"]["available"] is True
        assert storage["backups"]["cleanable"]["count"] == 3

        blocked = admin.request(
            "POST",
            "/admin/api/hardware/cleanup",
            json={"targets": ["backups", "docker"]},
        )
        assert blocked.status_code == 503
        assert blocked.json()["detail"] == "Docker 不可用"
        assert (backup_root / "daily" / "20261201T020000").is_dir()
        assert (backup_root / "pre-manual").is_dir()

        docker_only = admin.request(
            "POST", "/admin/api/hardware/cleanup", json={"targets": ["docker"]}
        )
        assert docker_only.status_code == 503
        assert docker_only.json()["detail"] == "Docker 不可用"

        result = admin.json(
            "POST", "/admin/api/hardware/cleanup", json={"targets": ["backups"]}
        )
        assert result == {
            "reclaimedBytes": 175,
            "results": {
                "backups": {"deletedCount": 3, "reclaimedBytes": 175},
            },
        }
        assert not (backup_root / "daily" / "20261201T020000").exists()
        assert not (backup_root / "pre-manual").exists()
        assert not (backup_root / ".incomplete-stale").exists()
        assert (backup_root / "daily" / "20261228T020000").is_dir()
        assert (backup_root / "weekly" / "2026-W52").is_dir()
        assert (backup_root / ".backup.lock").exists()

        entries = admin.json("GET", "/admin/api/audit?limit=500")["entries"]
        cleanup_entries = [entry for entry in entries if entry["action"] == "hardware_cleanup"]
        assert len(cleanup_entries) == 1
        assert cleanup_entries[0]["payload"]["targets"] == ["backups"]
    finally:
        if admin is not None:
            admin.close()
        if handle is not None:
            handle.stop()
        hostd_process.terminate()
        try:
            hostd_process.wait(timeout=5)
        except subprocess.TimeoutExpired:
            hostd_process.kill()
            hostd_process.wait(timeout=5)
        log_handle.close()
        shutil.rmtree(work_dir, ignore_errors=True)
        log_path.unlink(missing_ok=True)
