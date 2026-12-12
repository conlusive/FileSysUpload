"""Pydantic-схеми запитів і відповідей API."""
from __future__ import annotations

import re
from datetime import datetime
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, computed_field, field_validator

USERNAME_PATTERN = r"^[A-Za-z0-9_.-]+$"


class UserCreate(BaseModel):
    username: str = Field(min_length=3, max_length=32, pattern=USERNAME_PATTERN)
    password: str = Field(min_length=8, max_length=128)

    @field_validator("username")
    @classmethod
    def _lower(cls, value: str) -> str:
        return value.lower()


class UserOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    username: str
    created_at: datetime


class TokenOut(BaseModel):
    access_token: str
    token_type: Literal["bearer"] = "bearer"
    expires_in: int = Field(description="Час життя токена, секунд")


class FileOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: str
    original_name: str
    content_type: str
    kind: Literal["image", "document"]
    size_bytes: int
    sha256: str
    width: int | None = None
    height: int | None = None
    optimized_size: int | None = None
    thumbnail_size: int | None = None
    favorite: bool = False
    deleted_at: datetime | None = None
    created_at: datetime

    @computed_field  # type: ignore[prop-decorator]
    @property
    def download_url(self) -> str:
        return f"/files/{self.id}/download"

    @computed_field  # type: ignore[prop-decorator]
    @property
    def thumbnail_url(self) -> str | None:
        return f"/files/{self.id}/download?variant=thumbnail" if self.thumbnail_size else None


class FileList(BaseModel):
    items: list[FileOut]
    total: int
    limit: int
    offset: int



FILE_ID_PATTERN = r"^[0-9a-f]{32}$"
MAX_BATCH = 100


def _clean_ids(value: list[str]) -> list[str]:
    if not all(re.fullmatch(FILE_ID_PATTERN, item) for item in value):
        raise ValueError("every id must be 32 hex characters")
    return list(dict.fromkeys(value))   # без повторів, порядок зберігається


class FileUpdate(BaseModel):
    favorite: bool


class BulkIn(BaseModel):
    action: Literal["trash", "restore", "delete", "favorite", "unfavorite"]
    ids: list[str] = Field(min_length=1, max_length=MAX_BATCH)

    _ids = field_validator("ids")(classmethod(lambda cls, value: _clean_ids(value)))


class BulkOut(BaseModel):
    affected: int


class ArchiveIn(BaseModel):
    ids: list[str] = Field(min_length=1, max_length=MAX_BATCH)

    _ids = field_validator("ids")(classmethod(lambda cls, value: _clean_ids(value)))


class AlbumCreate(BaseModel):
    title: str = Field(min_length=1, max_length=100)
    file_ids: list[str] = Field(min_length=1, max_length=MAX_BATCH)
    expires_in: int = Field(7 * 24 * 3600, ge=60, le=30 * 24 * 3600, description="Час життя посилання, секунд")

    @field_validator("title")
    @classmethod
    def _strip_title(cls, value: str) -> str:
        value = value.strip()
        if not value:
            raise ValueError("title must not be blank")
        return value

    _ids = field_validator("file_ids")(classmethod(lambda cls, value: _clean_ids(value)))


class AlbumOut(BaseModel):
    id: int
    title: str
    url: str = Field(description="Відносний шлях сторінки альбому, наприклад /s/<токен>")
    created_at: datetime
    expires_at: datetime
    expired: bool
    file_count: int
    cover_ids: list[str] = Field(default_factory=list, description="Ідентифікатори перших зображень для обкладинки")


class PublicItem(BaseModel):
    id: str
    name: str
    kind: Literal["image", "document"]
    content_type: str
    size_bytes: int
    width: int | None = None
    height: int | None = None
    thumbnail_url: str | None = None
    preview_url: str
    download_url: str


class PublicAlbum(BaseModel):
    title: str
    expires_at: datetime
    total_bytes: int
    archive_url: str
    items: list[PublicItem]


class StatsOut(BaseModel):
    files_total: int
    images: int
    documents: int
    favorites: int
    size_total: int = Field(description="Сумарний розмір оригіналів, байт")
    saved_bytes: int = Field(description="Скільки байт заощаджено оптимізованими копіями порівняно з оригіналами")
    trashed_files: int
    trashed_bytes: int
