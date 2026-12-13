"""Збирання ZIP-архіву з файлів сховища для скачування кількох файлів одразу."""
from __future__ import annotations

import tempfile
import zipfile
from collections.abc import Iterator
from pathlib import PurePath
from urllib.parse import quote

from app.models import StoredFile
from app.services.storage import FileStorage

CHUNK = 1024 * 1024


def unique_names(names: list[str]) -> list[str]:
    """Робить імена всередині архіву унікальними: photo.jpg, photo (2).jpg, ..."""
    used: set[str] = set()
    result = []
    for name in names:
        path = PurePath(name)
        candidate, number = name, 1
        while candidate in used:  # «photo (2).jpg» може вже бути іменем іншого файлу
            number += 1
            candidate = f"{path.stem} ({number}){path.suffix}"
        used.add(candidate)
        result.append(candidate)
    return result


def build_zip(records: list[StoredFile], storage: FileStorage):
    """Пакує оригінали у тимчасовий файл. Зображення й PDF уже стиснені, тому ZIP_STORED не марнує процесор."""
    archive = tempfile.TemporaryFile()
    names = unique_names([record.original_name for record in records])
    with zipfile.ZipFile(archive, "w", zipfile.ZIP_STORED) as zf:
        for record, name in zip(records, names):
            path = storage.path_of(record.owner_id, record.stored_name)
            if path.is_file():
                zf.write(path, arcname=name)
    archive.seek(0)
    return archive


def iter_and_close(file) -> Iterator[bytes]:
    """Віддає файл порціями й закриває його (тимчасовий файл при цьому видаляється)."""
    try:
        while chunk := file.read(CHUNK):
            yield chunk
    finally:
        file.close()


def attachment_header(filename: str) -> dict[str, str]:
    """Content-Disposition з іменем у UTF-8 (RFC 6266), щоб українські назви не ламалися."""
    return {"Content-Disposition": f"attachment; filename*=utf-8''{quote(filename)}"}
