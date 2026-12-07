"""Image uploads (assistant avatar, app logo).

Files are identified by their first bytes, not by the name or the browser's
declared type, saved under a random name, and served from /media/<kind>/<name>.
SVG is not accepted: it can carry script.
"""

import json
import logging
import os
import re
import urllib.error
import urllib.request
import uuid
from pathlib import Path

from flask import current_app

log = logging.getLogger(__name__)

MAX_IMAGE_BYTES = 2 * 1024 * 1024
PUBLIC_KINDS = {"avatars", "logos"}
FILENAME_RE = re.compile(r"^[a-f0-9]{32}\.(png|jpg|gif|webp)$")
IMAGE_CONTENT_TYPES = {
    "png": "image/png",
    "jpg": "image/jpeg",
    "gif": "image/gif",
    "webp": "image/webp",
}


class UploadError(ValueError):
    pass


def sniff_image_type(head: bytes):
    if head.startswith(b"\x89PNG\r\n\x1a\n"):
        return "png"
    if head.startswith(b"\xff\xd8\xff"):
        return "jpg"
    if head[:6] in (b"GIF87a", b"GIF89a"):
        return "gif"
    if head[:4] == b"RIFF" and head[8:12] == b"WEBP":
        return "webp"
    return None


def upload_dir(kind):
    if kind not in PUBLIC_KINDS:
        raise ValueError(f"Unknown upload kind: {kind}")
    path = Path(current_app.config["UPLOAD_FOLDER"]) / kind
    path.mkdir(parents=True, exist_ok=True)
    return path


def save_image(file_storage, kind):
    """Validate and store an uploaded image. Returns its public URL path."""
    if file_storage is None or not file_storage.filename:
        raise UploadError("Choose an image to upload.")
    data = file_storage.stream.read(MAX_IMAGE_BYTES + 1)
    if len(data) > MAX_IMAGE_BYTES:
        raise UploadError("The image must be 2 MB or smaller.")
    if not data:
        raise UploadError("The file is empty.")
    extension = sniff_image_type(data[:16])
    if extension is None:
        raise UploadError("Use a PNG, JPG, GIF or WebP image.")
    name = f"{uuid.uuid4().hex}.{extension}"
    blob_token = os.getenv("BLOB_READ_WRITE_TOKEN", "").strip()
    if blob_token:
        req = urllib.request.Request(
            f"https://blob.vercel-storage.com/{kind}/{name}",
            data=data,
            method="PUT",
            headers={
                "Authorization": f"Bearer {blob_token}",
                "x-api-version": "7",
                "x-content-type": IMAGE_CONTENT_TYPES[extension],
            },
        )
        try:
            with urllib.request.urlopen(req, timeout=15) as resp:
                payload = json.loads(resp.read().decode("utf-8"))
                return payload["url"]
        except (urllib.error.URLError, KeyError, json.JSONDecodeError) as error:
            log.warning("Vercel Blob upload failed", exc_info=True)
            raise UploadError("Could not upload the image right now. Please try again.") from error
    (upload_dir(kind) / name).write_bytes(data)
    return f"/media/{kind}/{name}"


def delete_upload(url):
    """Remove a file previously returned by save_image. Ignores anything else."""
    if not url:
        return
    blob_token = os.getenv("BLOB_READ_WRITE_TOKEN", "").strip()
    if blob_token and url.startswith("https://"):
        body = json.dumps({"urls": [url]}).encode("utf-8")
        req = urllib.request.Request(
            "https://blob.vercel-storage.com/delete",
            data=body,
            method="POST",
            headers={
                "Authorization": f"Bearer {blob_token}",
                "x-api-version": "7",
                "Content-Type": "application/json",
            },
        )
        try:
            with urllib.request.urlopen(req, timeout=10):
                return
        except urllib.error.URLError:
            log.warning("Could not delete old blob upload %s", url, exc_info=True)
            return
    match = re.match(r"^/media/([a-z]+)/([^/]+)$", url)
    if not match or match.group(1) not in PUBLIC_KINDS or not FILENAME_RE.match(match.group(2)):
        return
    path = upload_dir(match.group(1)) / match.group(2)
    try:
        path.unlink(missing_ok=True)
    except OSError:
        # e.g. Windows refuses while the file is being downloaded. The new image is
        # already saved, so a leftover old file is harmless: log it and move on.
        log.warning("Could not delete old upload %s", path, exc_info=True)
