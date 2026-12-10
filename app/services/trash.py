"""Кошик: остаточне видалення записів і файлів та очищення прострочених."""
from __future__ import annotations

from datetime import datetime, timedelta, timezone

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models import StoredFile
from app.services.storage import FileStorage


def delete_records(db: Session, storage: FileStorage, records: list[StoredFile]) -> int:
    """Видаляє записи з БД, а потім усі їхні файли з диска. Зв'язки з альбомами зникають каскадно."""
    paths = []
    for record in records:
        names = (record.stored_name, record.optimized_name, record.thumbnail_name)
        paths.extend(storage.path_of(record.owner_id, name) for name in names if name)
        db.delete(record)
    db.commit()
    storage.remove(*paths)
    return len(records)


def purge_expired(db: Session, storage: FileStorage, retention_days: int, owner_id: int | None = None,
                  now: datetime | None = None) -> int:
    """Остаточно видаляє файли, що лежать у кошику довше за retention_days діб."""
    cutoff = (now or datetime.now(timezone.utc)) - timedelta(days=retention_days)
    query = select(StoredFile).where(StoredFile.deleted_at.is_not(None), StoredFile.deleted_at < cutoff)
    if owner_id is not None:
        query = query.where(StoredFile.owner_id == owner_id)
    return delete_records(db, storage, list(db.scalars(query)))
