"""Публічна галерея альбому за секретним посиланням, без автентифікації."""
from __future__ import annotations

from datetime import datetime, timezone
from pathlib import PurePath

from fastapi import APIRouter, Depends, HTTPException, Path, status
from fastapi.responses import FileResponse, StreamingResponse
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.deps import get_db, get_storage
from app.models import Album, AlbumFile, StoredFile
from app.routers.files import FileId, Variant, variant_info
from app.schemas import PublicAlbum, PublicItem
from app.services.archive import attachment_header, build_zip, iter_and_close
from app.services.storage import FileStorage

router = APIRouter(prefix="/public", tags=["public"])

Token = Path(pattern=r"^[A-Za-z0-9_-]{16,64}$", description="Секретна частина посилання")

# Будь-яка причина відмови дає однакову відповідь, щоб за нею не можна було вгадати стан альбому чи файлів.
_GONE = "Link is invalid or has expired."


def _open_album(db: Session, token: str) -> tuple[Album, list[StoredFile]]:
    album = db.scalar(select(Album).where(Album.token == token))
    if album is None or album.expires_at <= datetime.now(timezone.utc):
        raise HTTPException(status.HTTP_404_NOT_FOUND, _GONE)
    records = list(db.scalars(
        select(StoredFile).join(AlbumFile, AlbumFile.file_id == StoredFile.id)
        .where(AlbumFile.album_id == album.id, StoredFile.deleted_at.is_(None))
        .order_by(AlbumFile.position)
    ))
    return album, records


@router.get("/albums/{token}", response_model=PublicAlbum)
def open_album(token: str = Token, db: Session = Depends(get_db)) -> PublicAlbum:
    """Вміст альбому: назва, строк дії та список файлів із посиланнями на перегляд і скачування."""
    album, records = _open_album(db, token)
    base = f"/public/albums/{token}"
    items = [
        PublicItem(
            id=r.id, name=r.original_name, kind=r.kind, content_type=r.content_type, size_bytes=r.size_bytes,
            width=r.width, height=r.height,
            thumbnail_url=f"{base}/files/{r.id}?variant=thumbnail" if r.thumbnail_size else None,
            preview_url=f"{base}/files/{r.id}?variant=" + ("optimized" if r.optimized_size else "original"),
            download_url=f"{base}/files/{r.id}?variant=original&download=1",
        )
        for r in records
    ]
    return PublicAlbum(title=album.title, expires_at=album.expires_at, total_bytes=sum(r.size_bytes for r in records),
                       archive_url=f"{base}/archive", items=items)


@router.get("/albums/{token}/files/{file_id}")
def open_album_file(
    token: str = Token,
    file_id: str = FileId,
    variant: Variant = "original",
    download: bool = False,
    db: Session = Depends(get_db),
    storage: FileStorage = Depends(get_storage),
) -> FileResponse:
    """Віддає один файл альбому: у браузері або (download=1) як вкладення."""
    _, records = _open_album(db, token)
    record = next((r for r in records if r.id == file_id), None)
    if record is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, _GONE)
    try:
        name, media_type, download_name = variant_info(record, variant)
    except HTTPException:
        raise HTTPException(status.HTTP_404_NOT_FOUND, _GONE) from None
    path = storage.path_of(record.owner_id, name)
    if not path.is_file():
        raise HTTPException(status.HTTP_404_NOT_FOUND, _GONE)
    return FileResponse(path, media_type=media_type, filename=download_name,
                        content_disposition_type="attachment" if download else "inline",
                        headers={"Cache-Control": "private, max-age=0"})


@router.get("/albums/{token}/archive")
def album_archive(token: str = Token, db: Session = Depends(get_db),
                  storage: FileStorage = Depends(get_storage)) -> StreamingResponse:
    """Усі файли альбому одним ZIP-архівом."""
    album, records = _open_album(db, token)
    if not records:
        raise HTTPException(status.HTTP_404_NOT_FOUND, _GONE)
    stem = PurePath(album.title.replace("/", "_").replace("\\", "_")).name or "album"
    return StreamingResponse(iter_and_close(build_zip(records, storage)), media_type="application/zip",
                             headers=attachment_header(f"{stem}.zip"))
