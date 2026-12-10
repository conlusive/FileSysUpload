"""Публічний доступ до файлу за тимчасовим посиланням, без автентифікації."""
from __future__ import annotations

import jwt
from fastapi import APIRouter, Depends, HTTPException, status
from fastapi.responses import FileResponse
from sqlalchemy.orm import Session

from app.config import Settings
from app.deps import get_db, get_settings, get_storage
from app.models import StoredFile
from app.routers.files import Variant, variant_info
from app.security import decode_share_token
from app.services.storage import FileStorage

router = APIRouter(prefix="/public", tags=["public"])

# Будь-яка причина відмови дає однакову відповідь, щоб за нею не можна було вгадати стан файлу.
_GONE = "Link is invalid or has expired."


@router.get("/{token}")
def open_shared_file(
    token: str,
    variant: Variant = "original",
    db: Session = Depends(get_db),
    storage: FileStorage = Depends(get_storage),
    settings: Settings = Depends(get_settings),
) -> FileResponse:
    """Віддає файл за посиланням, створеним власником; зображення відкриваються просто в браузері."""
    try:
        file_id = decode_share_token(token, settings)
    except (jwt.PyJWTError, ValueError):
        raise HTTPException(status.HTTP_404_NOT_FOUND, _GONE) from None
    record = db.get(StoredFile, file_id)
    if record is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, _GONE)
    try:
        name, media_type, download_name = variant_info(record, variant)
    except HTTPException:
        raise HTTPException(status.HTTP_404_NOT_FOUND, _GONE) from None
    path = storage.path_of(record.owner_id, name)
    if not path.is_file():
        raise HTTPException(status.HTTP_404_NOT_FOUND, _GONE)
    return FileResponse(path, media_type=media_type, filename=download_name, content_disposition_type="inline",
                        headers={"Cache-Control": "private, max-age=0"})
