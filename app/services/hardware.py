import os
import time
from datetime import timedelta
from pathlib import Path

import httpx
import psutil
from fastapi import HTTPException, status
from sqlalchemy import func, select, text
from sqlalchemy.ext.asyncio import AsyncSession
from starlette.concurrency import run_in_threadpool

from ..config import get_settings
from ..models import InstructionVersion, Map, MediaAsset, QuestionnaireVersion, Room
from ..timeutil import isoformat_utc, utcnow
from .export import _ASSET_REF, _MAP_ASSET_KEYS, _UUID_PATTERN, _map_asset_ids
from .media import media_absolute_path
from .questionnaires import questionnaire_media_ids

MEDIA_GRACE_PERIOD = timedelta(hours=24)
HOSTD_STORAGE_TIMEOUT = 5.0
HOSTD_CLEANUP_TIMEOUT = 180.0


def _disk_target() -> Path:
    media_root = Path(get_settings().media_dir)
    parent = media_root.parent
    if parent.exists():
        return parent
    return media_root if media_root.exists() else Path("/")


def _disk_payload() -> dict:
    usage = psutil.disk_usage(str(_disk_target()))
    return {
        "totalBytes": usage.total,
        "usedBytes": usage.used,
        "freeBytes": usage.free,
        "percent": round(usage.percent, 1),
    }


def collect_stats() -> dict:
    memory = psutil.virtual_memory()
    swap = psutil.swap_memory()
    network = psutil.net_io_counters()
    disk_io = psutil.disk_io_counters()
    process = psutil.Process()
    return {
        "sampledAtMs": int(time.time() * 1000),
        "uptimeSeconds": max(0, int(time.time() - psutil.boot_time())),
        "cpu": {
            "percent": round(psutil.cpu_percent(interval=None), 1),
            "cores": psutil.cpu_count(logical=True) or 1,
            "loadAvg": [round(value, 2) for value in psutil.getloadavg()],
        },
        "memory": {
            "totalBytes": memory.total,
            "usedBytes": memory.total - memory.available,
            "availableBytes": memory.available,
            "percent": round(memory.percent, 1),
            "swapTotalBytes": swap.total,
            "swapUsedBytes": swap.used,
        },
        "network": {
            "bytesRecv": network.bytes_recv if network else 0,
            "bytesSent": network.bytes_sent if network else 0,
        },
        "diskIo": (
            {"readBytes": disk_io.read_bytes, "writeBytes": disk_io.write_bytes}
            if disk_io
            else None
        ),
        "disk": _disk_payload(),
        "process": {"rssBytes": process.memory_info().rss},
    }


def _collect_snapshot_refs(value, refs: set[str]) -> None:
    if isinstance(value, str):
        refs.update(_ASSET_REF.findall(value))
    elif isinstance(value, dict):
        for key, item in value.items():
            if key in _MAP_ASSET_KEYS and isinstance(item, str):
                if _UUID_PATTERN.fullmatch(item):
                    refs.add(item)
                refs.update(_ASSET_REF.findall(item))
            _collect_snapshot_refs(item, refs)
    elif isinstance(value, list):
        for item in value:
            _collect_snapshot_refs(item, refs)


def snapshot_media_ids(snapshot: dict) -> set[str]:
    refs: set[str] = set()
    map_group = snapshot.get("mapGroup")
    if isinstance(map_group, dict):
        maps = map_group.get("maps")
        if isinstance(maps, list):
            for item in maps:
                if isinstance(item, dict):
                    refs.update(_map_asset_ids(item))
    _collect_snapshot_refs(snapshot, refs)
    return refs


async def referenced_media_ids(db: AsyncSession) -> set[str]:
    refs: set[str] = set()
    map_rows = await db.execute(
        select(Map.cells_json, Map.surface_json, Map.divider_json, Map.divider_asset_id)
    )
    for cells, surface, divider, divider_asset_id in map_rows.all():
        if divider_asset_id:
            refs.add(divider_asset_id)
        refs.update(
            _map_asset_ids({"cells": cells, "surface": surface, "divider": divider})
        )
    instruction_rows = await db.execute(
        select(InstructionVersion.markdown, InstructionVersion.comprehension_questions_json)
    )
    for markdown, questions in instruction_rows.all():
        refs.update(_ASSET_REF.findall(markdown or ""))
        _collect_snapshot_refs(questions or [], refs)
    questionnaire_rows = await db.execute(select(QuestionnaireVersion.schema_json))
    for (schema,) in questionnaire_rows.all():
        if isinstance(schema, dict):
            refs.update(questionnaire_media_ids(schema))
            _collect_snapshot_refs(schema, refs)
    room_rows = await db.execute(select(Room.config_snapshot, Room.archive_snapshot_json))
    for config_snapshot, archive_snapshot in room_rows.all():
        for snapshot in (config_snapshot, archive_snapshot):
            if isinstance(snapshot, dict):
                refs.update(snapshot_media_ids(snapshot))
    return refs


def _scan_media_files(root: Path) -> list[dict]:
    files: list[dict] = []
    if not root.exists():
        return files
    for dirpath, _dirnames, filenames in os.walk(root):
        for name in filenames:
            path = Path(dirpath) / name
            try:
                info = path.stat()
            except FileNotFoundError:
                continue
            files.append(
                {
                    "path": path,
                    "relativePath": path.relative_to(root).as_posix(),
                    "sizeBytes": info.st_size,
                    "mtime": info.st_mtime,
                }
            )
    return files


async def _media_cleanup_plan(db: AsyncSession) -> dict:
    root = Path(get_settings().media_dir)
    files = await run_in_threadpool(_scan_media_files, root)
    refs = await referenced_media_ids(db)
    assets = list((await db.scalars(select(MediaAsset))).all())
    cutoff = utcnow() - MEDIA_GRACE_PERIOD
    cutoff_ts = cutoff.timestamp()
    assets_by_path = {asset.storage_path: asset for asset in assets}
    unreferenced = [
        asset
        for asset in assets
        if asset.id not in refs and asset.uploaded_at <= cutoff
    ]
    orphan_files = [
        item
        for item in files
        if item["relativePath"] not in assets_by_path and item["mtime"] <= cutoff_ts
    ]
    deleted_paths = {asset.storage_path for asset in unreferenced}
    file_paths = {item["relativePath"] for item in files}
    reclaimed = sum(
        item["sizeBytes"] for item in files if item["relativePath"] in deleted_paths
    )
    reclaimed += sum(
        asset.size_bytes for asset in unreferenced if asset.storage_path not in file_paths
    )
    reclaimed += sum(item["sizeBytes"] for item in orphan_files)
    return {
        "files": files,
        "unreferencedAssets": unreferenced,
        "orphanFiles": orphan_files,
        "cleanable": {
            "count": len(unreferenced) + len(orphan_files),
            "bytes": reclaimed,
            "assetCount": len(unreferenced),
            "fileCount": len(orphan_files),
        },
    }


async def hostd_storage() -> dict | None:
    settings = get_settings()
    base = settings.hostd_url.strip().rstrip("/")
    if not base:
        return None
    try:
        async with httpx.AsyncClient(timeout=HOSTD_STORAGE_TIMEOUT) as client:
            response = await client.get(f"{base}/storage")
    except httpx.HTTPError:
        return None
    if response.status_code != 200:
        return None
    payload = response.json()
    if not isinstance(payload, dict):
        return None
    return payload


async def hostd_post(path: str) -> dict:
    settings = get_settings()
    base = settings.hostd_url.strip().rstrip("/")
    if not base:
        raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, "维护服务未配置")
    try:
        async with httpx.AsyncClient(timeout=HOSTD_CLEANUP_TIMEOUT) as client:
            response = await client.post(f"{base}{path}")
    except httpx.HTTPError as exc:
        raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, "维护服务不可用") from exc
    data = response.json() if response.headers.get("content-type", "").startswith("application/json") else {}
    if response.status_code in (400, 409, 503):
        raise HTTPException(response.status_code, data.get("error") or "清理失败")
    if response.status_code >= 400:
        raise HTTPException(status.HTTP_502_BAD_GATEWAY, data.get("error") or "维护服务请求失败")
    return data


async def collect_storage(db: AsyncSession) -> dict:
    plan = await _media_cleanup_plan(db)
    db_size = await db.scalar(
        text(
            "SELECT COALESCE(SUM(data_length + index_length), 0) "
            "FROM information_schema.TABLES WHERE table_schema = DATABASE()"
        )
    )
    asset_count = await db.scalar(select(func.count(MediaAsset.id)))
    hostd = await hostd_storage()
    docker_payload = (
        hostd.get("docker") if isinstance(hostd, dict) else None
    ) or {"available": False}
    backups_payload = (
        hostd.get("backups") if isinstance(hostd, dict) else None
    ) or {"available": False}
    return {
        "sampledAt": isoformat_utc(utcnow()),
        "disk": _disk_payload(),
        "database": {"sizeBytes": int(db_size or 0)},
        "media": {
            "assetCount": int(asset_count or 0),
            "fileCount": len(plan["files"]),
            "usedBytes": sum(item["sizeBytes"] for item in plan["files"]),
            "cleanable": plan["cleanable"],
        },
        "docker": docker_payload,
        "backups": backups_payload,
        "hostdAvailable": hostd is not None,
    }


async def cleanup_media(db: AsyncSession) -> dict:
    plan = await _media_cleanup_plan(db)
    deleted_assets = 0
    deleted_files = 0
    reclaimed = 0
    for asset in plan["unreferencedAssets"]:
        path = media_absolute_path(asset)
        try:
            reclaimed += path.stat().st_size
        except FileNotFoundError:
            reclaimed += asset.size_bytes
        await db.delete(asset)
        deleted_assets += 1
    await db.flush()
    for asset in plan["unreferencedAssets"]:
        path = media_absolute_path(asset)
        if path.exists():
            path.unlink()
            deleted_files += 1
    for item in plan["orphanFiles"]:
        item["path"].unlink(missing_ok=True)
        reclaimed += item["sizeBytes"]
        deleted_files += 1
    return {
        "deletedAssets": deleted_assets,
        "deletedFiles": deleted_files,
        "reclaimedBytes": reclaimed,
    }
