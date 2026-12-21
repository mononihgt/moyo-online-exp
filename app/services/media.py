import hashlib
import io
from pathlib import Path

from fastapi import HTTPException, status
from PIL import Image, ImageOps, UnidentifiedImageError
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from starlette.concurrency import run_in_threadpool

from ..config import get_settings
from ..models import MediaAsset

_FORMAT_INFO = {
    "PNG": (".png", "image/png"),
    "JPEG": (".jpg", "image/jpeg"),
    "WEBP": (".webp", "image/webp"),
    "GIF": (".gif", "image/gif"),
}


def is_divider_kind(kind: str | None) -> bool:
    return isinstance(kind, str) and "divider" in kind.lower()


def _sanitize_filename(filename: str) -> str:
    base = Path(filename or "image").name
    cleaned = "".join(char for char in base if char.isalnum() or char in ".-_ ").strip()
    return cleaned[:200] or "image"


def _has_transparency(image: Image.Image) -> bool:
    if image.mode not in ("RGBA", "LA", "PA", "P"):
        if "transparency" not in image.info:
            return False
    alpha = image.convert("RGBA").getchannel("A")
    return alpha.getextrema()[0] < 255


def _encode_clean_png(
    image: Image.Image, source_info: dict, source_palette: list | None = None
) -> bytes:
    if image.mode == "P":
        palette = image.getpalette() or source_palette
        transparency = source_info.get("transparency", image.info.get("transparency"))
        clean = Image.new("P", image.size)
        if palette is not None:
            clean.putpalette(palette)
        clean.putdata(list(image.getdata()))
        output = io.BytesIO()
        save_kwargs = {"optimize": True}
        if transparency is not None:
            save_kwargs["transparency"] = transparency
        clean.save(output, format="PNG", **save_kwargs)
        return output.getvalue()
    if image.mode in ("RGB", "RGBA", "L", "LA"):
        clean = Image.new(image.mode, image.size)
        clean.paste(image)
        output = io.BytesIO()
        clean.save(output, format="PNG", optimize=True)
        return output.getvalue()
    target = "RGBA" if "A" in image.getbands() or "transparency" in source_info else "RGB"
    converted = image.convert(target)
    clean = Image.new(target, converted.size)
    clean.paste(converted)
    output = io.BytesIO()
    clean.save(output, format="PNG", optimize=True)
    return output.getvalue()


def _process_image(data: bytes, kind: str | None = None) -> tuple[bytes, str, str, int, int]:
    settings = get_settings()
    divider = is_divider_kind(kind)
    try:
        with Image.open(io.BytesIO(data)) as probe:
            source_format = probe.format
            width, height = probe.size
            frames = int(getattr(probe, "n_frames", 1))
            if source_format != "GIF":
                probe.verify()
    except (UnidentifiedImageError, OSError) as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "文件不是有效图片") from exc
    if source_format not in _FORMAT_INFO:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "仅接受 PNG、JPEG、WebP、GIF 图片")
    if width <= 0 or height <= 0 or width * height > settings.max_image_pixels:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "图片像素尺寸超出限制")
    if divider and (source_format != "PNG" or frames != 1):
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "分割图必须是单帧 PNG")
    if source_format == "GIF":
        try:
            with Image.open(io.BytesIO(data)) as image:
                image.load()
        except (UnidentifiedImageError, OSError) as exc:
            raise HTTPException(status.HTTP_400_BAD_REQUEST, "文件不是有效图片") from exc
        extension, content_type = _FORMAT_INFO[source_format]
        return data, extension, content_type, width, height
    with Image.open(io.BytesIO(data)) as image:
        if source_format == "PNG":
            image.load()
            source_info = dict(image.info)
            source_palette = image.getpalette() if image.mode == "P" else None
            image = ImageOps.exif_transpose(image)
            width, height = image.size
            processed = _encode_clean_png(image, source_info, source_palette)
            if divider:
                with Image.open(io.BytesIO(processed)) as cleaned:
                    cleaned.load()
                    if not _has_transparency(cleaned):
                        raise HTTPException(
                            status.HTTP_400_BAD_REQUEST, "分割图必须包含透明区域"
                        )
            extension, content_type = _FORMAT_INFO[source_format]
            return processed, extension, content_type, width, height
        image = ImageOps.exif_transpose(image)
        width, height = image.size
        if image.mode not in ("RGB", "RGBA", "L"):
            image = image.convert("RGBA" if "A" in image.getbands() else "RGB")
        clean = Image.new(image.mode, image.size)
        clean.paste(image)
        output = io.BytesIO()
        save_kwargs = {}
        if source_format == "JPEG":
            if clean.mode != "RGB":
                clean = clean.convert("RGB")
            save_kwargs = {"quality": 92, "optimize": True}
        elif source_format == "WEBP":
            save_kwargs = {"quality": 92, "method": 4}
        else:
            save_kwargs = {"optimize": True}
        clean.save(output, format=source_format, **save_kwargs)
        extension, content_type = _FORMAT_INFO[source_format]
        return output.getvalue(), extension, content_type, width, height


async def save_image(db: AsyncSession, data: bytes, filename: str, kind: str) -> MediaAsset:
    settings = get_settings()
    if not data:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "上传文件为空")
    if len(data) > settings.max_upload_bytes:
        raise HTTPException(status.HTTP_413_REQUEST_ENTITY_TOO_LARGE, "图片超过大小限制")
    processed, extension, content_type, width, height = await run_in_threadpool(
        _process_image, data, kind
    )
    digest = hashlib.sha256(processed).hexdigest()
    existing = await db.execute(select(MediaAsset).where(MediaAsset.sha256 == digest))
    asset = existing.scalars().first()
    if asset is not None:
        return asset
    relative_path = f"{digest[:2]}/{digest}{extension}"
    absolute_path = Path(settings.media_dir) / relative_path
    await run_in_threadpool(absolute_path.parent.mkdir, parents=True, exist_ok=True)
    await run_in_threadpool(absolute_path.write_bytes, processed)
    asset = MediaAsset(
        kind=kind,
        filename=_sanitize_filename(filename),
        content_type=content_type,
        storage_path=relative_path,
        sha256=digest,
        size_bytes=len(processed),
        width=width,
        height=height,
    )
    db.add(asset)
    await db.flush()
    return asset


def media_absolute_path(asset: MediaAsset) -> Path:
    return Path(get_settings().media_dir) / asset.storage_path


def inspect_media_asset(asset: MediaAsset) -> dict:
    path = media_absolute_path(asset)
    if not path.is_file():
        return {
            "exists": False,
            "contentType": asset.content_type,
            "width": asset.width,
            "height": asset.height,
        }
    try:
        with Image.open(path) as image:
            image.load()
            return {
                "exists": True,
                "contentType": asset.content_type,
                "format": image.format,
                "frames": int(getattr(image, "n_frames", 1)),
                "hasTransparency": _has_transparency(image),
                "width": image.width,
                "height": image.height,
            }
    except (UnidentifiedImageError, OSError):
        return {
            "exists": True,
            "invalid": True,
            "contentType": asset.content_type,
            "width": asset.width,
            "height": asset.height,
        }


def serialize_media(asset: MediaAsset) -> dict:
    return {
        "assetId": asset.id,
        "id": asset.id,
        "kind": asset.kind,
        "filename": asset.filename,
        "contentType": asset.content_type,
        "sha256": "sha256:" + asset.sha256,
        "sizeBytes": asset.size_bytes,
        "width": asset.width,
        "height": asset.height,
        "url": f"/media/{asset.id}",
    }
