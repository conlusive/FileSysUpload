"""Ендпоінти керування файлами: завантаження, список, метадані, скачування, видалення."""
from __future__ import annotations

from datetime import datetime, timezone
from pathlib import PurePath
from typing import Literal

from fastapi import APIRouter, Depends, File, HTTPException, Path, Query, Response, UploadFile, status
from fastapi.responses import FileResponse, StreamingResponse
from sqlalchemy import case, func, select, update
from sqlalchemy.orm import Session

from app.config import Settings
from app.database import SQLITE_MAX_INT
from app.deps import get_current_user, get_db, get_settings, get_storage
from app.models import StoredFile, User
from app.schemas import ArchiveIn, BulkIn, BulkOut, FileList, FileOut, FileUpdate, StatsOut
from app.services.archive import attachment_header, build_zip, iter_and_close
from app.services.storage import FileStorage, ingest_upload
from app.services.trash import delete_records, purge_expired

router = APIRouter(prefix="/files", tags=["files"])

FileId = Path(pattern=r"^[0-9a-f]{32}$", description="Ідентифікатор файлу (32 hex-символи)")
Variant = Literal["original", "optimized", "thumbnail"]


def variant_info(record: StoredFile, variant: str) -> tuple[str, str, str]:
    """Повертає (ім'я на диску, MIME-тип, ім'я для користувача) для варіанта файлу або кидає 404."""
    if variant == "original":
        return record.stored_name, record.content_type, record.original_name
    name = record.optimized_name if variant == "optimized" else record.thumbnail_name
    if not name:
        raise HTTPException(status.HTTP_404_NOT_FOUND, f"Variant '{variant}' is not available for this file.")
    media_type = record.variant_mime or "application/octet-stream"
    return name, media_type, f"{PurePath(record.original_name).stem}_{variant}{PurePath(name).suffix}"


def _get_owned(db: Session, user: User, file_id: str, include_trashed: bool = False) -> StoredFile:
    """Повертає файл власника; чужі, неіснуючі й (за замовчуванням) вилучені до кошика файли дають 404."""
    record = db.get(StoredFile, file_id)
    if record is None or record.owner_id != user.id or (record.deleted_at is not None and not include_trashed):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "File not found.")
    return record


def owned_records(db: Session, user: User, ids: list[str]) -> list[StoredFile]:
    """Файли власника (не з кошика) у порядку ids; якщо хоч одного немає, відповідь 404."""
    rows = {r.id: r for r in db.scalars(select(StoredFile).where(
        StoredFile.id.in_(ids), StoredFile.owner_id == user.id, StoredFile.deleted_at.is_(None)))}
    if len(rows) != len(ids):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "File not found.")
    return [rows[i] for i in ids]


@router.post("", response_model=FileOut, status_code=status.HTTP_201_CREATED)
def upload_file(
    file: UploadFile = File(..., description="Файл для завантаження (multipart/form-data)"),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
    storage: FileStorage = Depends(get_storage),
    settings: Settings = Depends(get_settings),
) -> StoredFile:
    """Завантажує файл, перевіряє його, обробляє зображення та зберігає метадані."""
    return ingest_upload(file, user, db, storage, settings)


@router.get("", response_model=FileList)
def list_files(
    limit: int = Query(20, ge=1, le=100),
    offset: int = Query(0, ge=0, le=SQLITE_MAX_INT),
    kind: Literal["image", "document"] | None = None,
    q: str | None = Query(None, min_length=1, max_length=100, description="Пошук за частиною імені"),
    favorite: bool | None = Query(None, description="true: лише вибрані"),
    trashed: bool = Query(False, description="true: показати вміст кошика"),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
    storage: FileStorage = Depends(get_storage),
    settings: Settings = Depends(get_settings),
) -> FileList:
    """Список власних файлів (нові першими) з пагінацією та фільтрами; trashed=true показує кошик."""
    purge_expired(db, storage, settings.trash_retention_days, owner_id=user.id)
    conditions = [StoredFile.owner_id == user.id,
                  StoredFile.deleted_at.is_not(None) if trashed else StoredFile.deleted_at.is_(None)]
    if favorite is not None:
        conditions.append(StoredFile.favorite == favorite)
    if kind:
        conditions.append(StoredFile.kind == kind)
    if q:
        conditions.append(StoredFile.original_name.icontains(q, autoescape=True))
    total = db.scalar(select(func.count()).select_from(StoredFile).where(*conditions)) or 0
    rows = db.scalars(
        select(StoredFile)
        .where(*conditions)
        .order_by((StoredFile.deleted_at if trashed else StoredFile.created_at).desc(), StoredFile.id)
        .limit(limit)
        .offset(offset)
    ).all()
    return FileList(items=[FileOut.model_validate(r) for r in rows], total=total, limit=limit, offset=offset)


@router.get("/stats", response_model=StatsOut)
def storage_stats(user: User = Depends(get_current_user), db: Session = Depends(get_db)) -> StatsOut:
    """Зведення за власним сховищем: кількість, обсяг, виграш від оптимізації; кошик рахується окремо."""
    live = StoredFile.deleted_at.is_(None)
    saved = case((StoredFile.optimized_size < StoredFile.size_bytes, StoredFile.size_bytes - StoredFile.optimized_size), else_=0)
    row = db.execute(
        select(
            func.count(),
            func.coalesce(func.sum(case((StoredFile.kind == "image", 1), else_=0)), 0),
            func.coalesce(func.sum(case((StoredFile.favorite.is_(True), 1), else_=0)), 0),
            func.coalesce(func.sum(StoredFile.size_bytes), 0),
            func.coalesce(func.sum(saved), 0),
        ).where(StoredFile.owner_id == user.id, live)
    ).one()
    total, images, favorites, size_total, saved_bytes = (int(v) for v in row)
    trash_count, trash_bytes = db.execute(
        select(func.count(), func.coalesce(func.sum(StoredFile.size_bytes), 0))
        .where(StoredFile.owner_id == user.id, ~live)
    ).one()
    return StatsOut(files_total=total, images=images, documents=total - images, favorites=favorites,
                    size_total=size_total, saved_bytes=saved_bytes,
                    trashed_files=int(trash_count), trashed_bytes=int(trash_bytes))


@router.post("/bulk", response_model=BulkOut)
def bulk_action(body: BulkIn, user: User = Depends(get_current_user), db: Session = Depends(get_db),
                storage: FileStorage = Depends(get_storage)) -> BulkOut:
    """Масова дія над власними файлами: у кошик, відновити, видалити назавжди, додати до вибраного чи прибрати.

    Чужі й неіснуючі ідентифікатори мовчки пропускаються, а відповідь містить кількість змінених файлів.
    """
    own = select(StoredFile).where(StoredFile.id.in_(body.ids), StoredFile.owner_id == user.id)
    if body.action == "delete":
        return BulkOut(affected=delete_records(db, storage, list(db.scalars(own))))
    values, condition = {
        "trash": ({"deleted_at": datetime.now(timezone.utc)}, StoredFile.deleted_at.is_(None)),
        "restore": ({"deleted_at": None}, StoredFile.deleted_at.is_not(None)),
        "favorite": ({"favorite": True}, StoredFile.deleted_at.is_(None)),
        "unfavorite": ({"favorite": False}, StoredFile.deleted_at.is_(None)),
    }[body.action]
    result = db.execute(update(StoredFile).where(StoredFile.id.in_(body.ids), StoredFile.owner_id == user.id, condition).values(**values))
    db.commit()
    return BulkOut(affected=result.rowcount)


@router.post("/archive")
def download_archive(body: ArchiveIn, user: User = Depends(get_current_user), db: Session = Depends(get_db),
                    storage: FileStorage = Depends(get_storage)) -> StreamingResponse:
    """Віддає оригінали вибраних файлів одним ZIP-архівом."""
    records = owned_records(db, user, body.ids)
    return StreamingResponse(iter_and_close(build_zip(records, storage)), media_type="application/zip",
                             headers=attachment_header("files.zip"))


@router.get("/{file_id}", response_model=FileOut)
def get_file_info(file_id: str = FileId, user: User = Depends(get_current_user), db: Session = Depends(get_db)) -> StoredFile:
    """Метадані одного файлу (файл у кошику теж доступний власнику)."""
    return _get_owned(db, user, file_id, include_trashed=True)


@router.patch("/{file_id}", response_model=FileOut)
def update_file(body: FileUpdate, file_id: str = FileId, user: User = Depends(get_current_user),
                db: Session = Depends(get_db)) -> StoredFile:
    """Додає файл до вибраного або прибирає його звідти."""
    record = _get_owned(db, user, file_id)
    record.favorite = body.favorite
    db.commit()
    return record


@router.get("/{file_id}/download")
def download_file(
    file_id: str = FileId,
    variant: Variant = "original",
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
    storage: FileStorage = Depends(get_storage),
) -> FileResponse:
    """Віддає файл (оригінал, оптимізовану копію або мініатюру) як вкладення."""
    record = _get_owned(db, user, file_id, include_trashed=True)
    name, media_type, download_name = variant_info(record, variant)
    path = storage.path_of(record.owner_id, name)
    if not path.is_file():
        raise HTTPException(status.HTTP_404_NOT_FOUND, "File content is missing on the server.")
    return FileResponse(path, media_type=media_type, filename=download_name,
                        headers={"Cache-Control": "private, max-age=0"})


@router.delete("/{file_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_file(
    file_id: str = FileId,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
    storage: FileStorage = Depends(get_storage),
) -> Response:
    """Остаточно видаляє запис у БД і всі пов'язані файли на диску (файл у кошику теж)."""
    record = _get_owned(db, user, file_id, include_trashed=True)
    delete_records(db, storage, [record])
    return Response(status_code=status.HTTP_204_NO_CONTENT)
