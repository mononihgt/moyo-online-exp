import importlib.util
import os
import shutil
import time
import uuid
from pathlib import Path

import pytest

from app.services.hardware import collect_stats, snapshot_media_ids

PROJECT_ROOT = Path(__file__).resolve().parents[2]
HOSTD_PATH = PROJECT_ROOT / "scripts" / "hostd.py"
REVIEW_DIR = PROJECT_ROOT.parent / ".review"


def _load_hostd():
    spec = importlib.util.spec_from_file_location("moyo_hostd", HOSTD_PATH)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


hostd = _load_hostd()


def test_collect_stats_returns_machine_metrics():
    stats = collect_stats()
    assert stats["sampledAtMs"] > 0
    assert stats["uptimeSeconds"] >= 0
    assert stats["cpu"]["cores"] >= 1
    assert 0 <= stats["cpu"]["percent"] <= 100
    assert len(stats["cpu"]["loadAvg"]) == 3
    assert stats["memory"]["totalBytes"] > 0
    assert stats["memory"]["usedBytes"] >= 0
    assert 0 <= stats["memory"]["percent"] <= 100
    assert stats["disk"]["totalBytes"] > 0
    assert stats["disk"]["usedBytes"] >= 0
    assert "bytesRecv" in stats["network"]
    assert "bytesSent" in stats["network"]
    assert stats["process"]["rssBytes"] > 0


def test_snapshot_media_ids_collects_all_reference_forms():
    map_cell_asset = str(uuid.uuid4())
    surface_asset = str(uuid.uuid4())
    divider_asset = str(uuid.uuid4())
    markdown_asset = str(uuid.uuid4())
    question_asset = str(uuid.uuid4())
    page_asset = str(uuid.uuid4())
    questionnaire_asset = str(uuid.uuid4())
    snapshot = {
        "mapGroup": {
            "maps": [
                {
                    "cells": [map_cell_asset, f"asset://{surface_asset}"],
                    "surface": {"assetId": surface_asset},
                    "divider": {"type": "image", "assetId": divider_asset},
                }
            ]
        },
        "instructions": {
            "player1": {
                "contentMarkdown": f"![说明](asset://{markdown_asset})",
                "comprehensionQuestions": [{"imageAssetId": question_asset}],
            }
        },
        "questionnaire": {
            "schema": {
                "pages": [
                    {
                        "description": f"![图](asset://{page_asset})",
                        "questions": [{"imageAssetId": questionnaire_asset}],
                    }
                ]
            }
        },
    }
    refs = snapshot_media_ids(snapshot)
    assert refs == {
        map_cell_asset,
        surface_asset,
        divider_asset,
        markdown_asset,
        question_asset,
        page_asset,
        questionnaire_asset,
    }


def test_summarize_docker_df_computes_sizes():
    payload = {
        "Images": [
            {"Id": "a", "Size": 100, "Containers": 1},
            {"Id": "b", "Size": 40, "Containers": 0},
            {"Id": "c", "Size": 60, "Containers": 0},
        ],
        "Containers": [{"SizeRw": 10}, {"SizeRw": 5}],
        "Volumes": [{"UsageData": {"Size": 20}}, {"UsageData": None}],
        "BuildCache": {
            "BuildCache": [{"Size": 30, "InUse": False}],
            "TotalSize": 300,
            "Reclaimable": 120,
            "TotalCount": 4,
        },
    }
    summary = hostd.summarize_docker_df(payload)
    assert summary["available"] is True
    assert summary["images"] == {"count": 3, "sizeBytes": 200}
    assert summary["imagesCleanable"] == {"count": 2, "sizeBytes": 100}
    assert summary["buildCache"] == {"sizeBytes": 300, "cleanableBytes": 120}
    assert summary["containers"] == {"count": 2, "sizeBytes": 15}
    assert summary["volumes"] == {"count": 2, "sizeBytes": 20}
    legacy = hostd.summarize_docker_df(
        {"Images": [], "BuildCache": [{"Size": 50, "InUse": True}, {"Size": 70, "InUse": False}]}
    )
    assert legacy["buildCache"] == {"sizeBytes": 120, "cleanableBytes": 70}


def _make_backup_tree(root: Path) -> dict[str, Path]:
    now = time.time()
    paths: dict[str, Path] = {}

    def write(path: Path, size: int, mtime: float) -> Path:
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(b"x" * size)
        os.utime(path, (mtime, mtime))
        os.utime(path.parent, (mtime, mtime))
        return path

    old_day = now - 8 * 86400
    fresh_day = now - 1 * 86400
    old_week = now - 30 * 86400
    fresh_week = now - 2 * 86400
    paths["daily_old"] = write(root / "daily" / "old-entry" / "moyo.sql.gz", 100, old_day)
    paths["daily_fresh"] = write(root / "daily" / "fresh-entry" / "moyo.sql.gz", 300, fresh_day)
    paths["weekly_old"] = write(root / "weekly" / "old-week" / "moyo.sql.gz", 50, old_week)
    paths["weekly_fresh"] = write(root / "weekly" / "fresh-week" / "moyo.sql.gz", 70, fresh_week)
    paths["manual"] = write(root / "pre-upgrade" / "daily" / "snap" / "moyo.sql.gz", 30, fresh_day)
    paths["incomplete"] = write(root / ".incomplete-123-456" / "moyo.sql.gz", 10, fresh_day)
    shared_source = write(root / "daily" / "shared-entry" / "app_data.tar.gz", 400, fresh_day)
    os.utime(shared_source.parent, (fresh_day, fresh_day))
    old_week_dir = root / "weekly" / "old-shared-week"
    old_week_dir.mkdir(parents=True, exist_ok=True)
    os.link(shared_source, old_week_dir / "app_data.tar.gz")
    os.utime(old_week_dir, (old_week, old_week))
    lock = root / ".backup.lock"
    lock.write_text("")
    paths["shared"] = shared_source
    paths["old_week_dir"] = old_week_dir
    return paths


def test_backup_plan_and_cleanup_respect_retention_and_hardlinks():
    root = REVIEW_DIR / f"unit-hostd-{uuid.uuid4().hex[:8]}"
    try:
        paths = _make_backup_tree(root)
        plan = hostd.plan_backup_cleanup(root, 7, 28)
        assert plan["dailyCount"] == 3
        assert plan["weeklyCount"] == 3
        assert plan["manualCount"] == 1
        assert plan["incompleteCount"] == 1
        assert plan["cleanable"]["count"] == 5
        assert plan["cleanable"]["dailyCount"] == 1
        assert plan["cleanable"]["weeklyCount"] == 2
        assert plan["cleanable"]["manualCount"] == 1
        assert plan["cleanable"]["incompleteCount"] == 1
        # 与保留期内的 daily 共享硬链接的文件不计入可释放字节
        assert plan["cleanable"]["bytes"] == 100 + 50 + 30 + 10

        result = hostd.cleanup_backups(root, 7, 28)
        assert result == {"deletedCount": 5, "reclaimedBytes": 190}
        assert not (root / "daily" / "old-entry").exists()
        assert not (root / "weekly" / "old-week").exists()
        assert not (root / "pre-upgrade").exists()
        assert not (root / ".incomplete-123-456").exists()
        assert (root / "daily" / "fresh-entry" / "moyo.sql.gz").exists()
        assert (root / "weekly" / "fresh-week" / "moyo.sql.gz").exists()
        assert paths["shared"].exists()
        assert not paths["old_week_dir"].exists()
        assert (root / ".backup.lock").exists()
        after = hostd.plan_backup_cleanup(root, 7, 28)
        assert after["cleanable"]["count"] == 0
    finally:
        shutil.rmtree(root, ignore_errors=True)


def test_backup_plan_ignores_symlink_entries():
    root = REVIEW_DIR / f"unit-hostd-{uuid.uuid4().hex[:8]}"
    outside = REVIEW_DIR / f"unit-outside-{uuid.uuid4().hex[:8]}"
    try:
        outside.mkdir(parents=True)
        (outside / "keep.txt").write_text("keep")
        root.mkdir(parents=True)
        (root / "manual-link").symlink_to(outside)
        plan = hostd.plan_backup_cleanup(root, 7, 28)
        assert plan["manualCount"] == 0
        assert plan["cleanable"]["count"] == 0
        result = hostd.cleanup_backups(root, 7, 28)
        assert result == {"deletedCount": 0, "reclaimedBytes": 0}
        assert (outside / "keep.txt").exists()
    finally:
        shutil.rmtree(root, ignore_errors=True)
        shutil.rmtree(outside, ignore_errors=True)


def test_hostd_reports_unavailable_backup_root_and_docker():
    missing_root = REVIEW_DIR / f"unit-missing-{uuid.uuid4().hex[:8]}"
    assert hostd.backups_storage(missing_root, 7, 28) == {"available": False}
    with pytest.raises(hostd.DockerUnavailable):
        hostd.docker_request(str(missing_root / "docker.sock"), "GET", "/system/df")
