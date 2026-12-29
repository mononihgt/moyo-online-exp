from fastapi import APIRouter, Depends, HTTPException, status
from starlette.concurrency import run_in_threadpool

from ..schemas import HardwareCleanupRequest
from ..services.hardware import (
    cleanup_media,
    collect_stats,
    collect_storage,
    hostd_post,
    hostd_storage,
)
from .admin_common import audit
from .deps import AdminDep, DbSession, require_csrf

router = APIRouter()


@router.get("/hardware/stats")
async def hardware_stats(admin: AdminDep):
    return await run_in_threadpool(collect_stats)


@router.get("/hardware/storage")
async def hardware_storage(admin: AdminDep, db: DbSession):
    return await collect_storage(db)


@router.post("/hardware/cleanup", dependencies=[Depends(require_csrf)])
async def hardware_cleanup(payload: HardwareCleanupRequest, admin: AdminDep, db: DbSession):
    targets = list(dict.fromkeys(payload.targets))
    if "docker" in targets or "backups" in targets:
        hostd = await hostd_storage()
        if hostd is None:
            raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, "维护服务不可用")
        if "docker" in targets and not (hostd.get("docker") or {}).get("available"):
            raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, "Docker 不可用")
        if "backups" in targets and not (hostd.get("backups") or {}).get("available"):
            raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, "备份目录不可用")
    results: dict = {}
    reclaimed = 0
    if "docker" in targets:
        build_cache = await hostd_post("/cleanup/docker-build-cache")
        images = await hostd_post("/cleanup/docker-images")
        build_bytes = int(build_cache.get("reclaimedBytes") or 0)
        image_bytes = int(images.get("reclaimedBytes") or 0)
        result = {
            "buildCacheReclaimedBytes": build_bytes,
            "imagesReclaimedBytes": image_bytes,
            "deletedImages": int(images.get("deletedCount") or 0),
            "reclaimedBytes": build_bytes + image_bytes,
        }
        results["docker"] = result
        reclaimed += result["reclaimedBytes"]
    if "backups" in targets:
        backup_result = await hostd_post("/cleanup/backups")
        result = {
            "deletedCount": int(backup_result.get("deletedCount") or 0),
            "reclaimedBytes": int(backup_result.get("reclaimedBytes") or 0),
        }
        results["backups"] = result
        reclaimed += result["reclaimedBytes"]
    if "media" in targets:
        result = await cleanup_media(db)
        results["media"] = result
        reclaimed += result["reclaimedBytes"]
    audit(
        db,
        admin,
        "hardware_cleanup",
        "system",
        "hardware",
        {"targets": targets, "results": results, "reclaimedBytes": reclaimed},
    )
    await db.commit()
    return {"reclaimedBytes": reclaimed, "results": results}
