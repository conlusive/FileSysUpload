"""Альбоми: набір файлів з одним тимчасовим публічним посиланням (керує власник)."""
from __future__ import annotations

import secrets
from datetime import datetime, timedelta, timezone

from fastapi import APIRouter, Depends, HTTPException, Path, Response, status
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.database import SQLITE_MAX_INT
from app.deps import get_current_user, get_db
from app.models import Album, AlbumFile, StoredFile, User
from app.routers.files import owned_records
from app.schemas import AlbumCreate, AlbumOut

router = APIRouter(prefix="/albums", tags=["albums"])


def album_out(album: Album, file_count: int, cover_ids: list[str] | None = None) -> AlbumOut:
    return AlbumOut(id=album.id, title=album.title, url=f"/s/{album.token}", created_at=album.created_at,
                    expires_at=album.expires_at, expired=album.expires_at <= datetime.now(timezone.utc),
                    file_count=file_count, cover_ids=cover_ids or [])


def visible_count(db: Session, album_id: int) -> int:
    """Скільки файлів альбому зараз видно: ті, що в кошику чи видалені, у галерею не потрапляють."""
    return db.scalar(
        select(func.count()).select_from(AlbumFile).join(StoredFile, StoredFile.id == AlbumFile.file_id)
        .where(AlbumFile.album_id == album_id, StoredFile.deleted_at.is_(None))
    ) or 0


def cover_ids(db: Session, album_id: int, limit: int = 4) -> list[str]:
    """Перші зображення альбому (до чотирьох), з яких інтерфейс складає обкладинку."""
    return list(db.scalars(
        select(StoredFile.id).join(AlbumFile, StoredFile.id == AlbumFile.file_id)
        .where(AlbumFile.album_id == album_id, StoredFile.deleted_at.is_(None), StoredFile.kind == "image")
        .order_by(AlbumFile.position).limit(limit)
    ))


@router.post("", response_model=AlbumOut, status_code=status.HTTP_201_CREATED)
def create_album(body: AlbumCreate, user: User = Depends(get_current_user), db: Session = Depends(get_db)) -> AlbumOut:
    """Створює альбом із власних файлів і повертає посилання на його сторінку."""
    records = owned_records(db, user, body.file_ids)
    now = datetime.now(timezone.utc)
    album = Album(owner_id=user.id, title=body.title, token=secrets.token_urlsafe(18),
                  created_at=now, expires_at=now + timedelta(seconds=body.expires_in))
    db.add(album)
    db.flush()
    db.add_all(AlbumFile(album_id=album.id, file_id=r.id, position=i) for i, r in enumerate(records))
    db.commit()
    return album_out(album, len(records), cover_ids(db, album.id))


@router.get("", response_model=list[AlbumOut])
def list_albums(user: User = Depends(get_current_user), db: Session = Depends(get_db)) -> list[AlbumOut]:
    """Власні альбоми (нові першими), у тому числі прострочені, щоб їх можна було прибрати."""
    albums = db.scalars(select(Album).where(Album.owner_id == user.id).order_by(Album.created_at.desc(), Album.id.desc()))
    return [album_out(a, visible_count(db, a.id), cover_ids(db, a.id)) for a in albums]


@router.delete("/{album_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_album(album_id: int = Path(ge=1, le=SQLITE_MAX_INT), user: User = Depends(get_current_user), db: Session = Depends(get_db)) -> Response:
    """Скасовує посилання: альбом зникає, самі файли лишаються."""
    album = db.get(Album, album_id)
    if album is None or album.owner_id != user.id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Album not found.")
    db.delete(album)
    db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)
