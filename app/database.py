"""Підключення до бази даних (SQLAlchemy) та базовий клас моделей."""
from __future__ import annotations

from pathlib import Path

from sqlalchemy import Engine, create_engine, event, inspect, text
from sqlalchemy.engine import make_url
from sqlalchemy.orm import DeclarativeBase, Session, sessionmaker

SQLITE_MAX_INT = 2**63 - 1  # більші числа з запиту SQLite не приймає


class Base(DeclarativeBase):
    """Базовий клас для всіх ORM-моделей."""


def make_engine(database_url: str) -> Engine:
    """Створює Engine; для SQLite вмикає зовнішні ключі та багатопотоковість."""
    kwargs: dict = {}
    if database_url.startswith("sqlite"):
        kwargs["connect_args"] = {"check_same_thread": False}
        db_file = make_url(database_url).database
        if db_file and db_file != ":memory:":
            Path(db_file).parent.mkdir(parents=True, exist_ok=True)   # каталог для файлу БД має існувати
    engine = create_engine(database_url, **kwargs)

    if database_url.startswith("sqlite"):
        @event.listens_for(engine, "connect")
        def _enable_sqlite_fk(dbapi_connection, _record) -> None:  # pragma: no cover - тривіальна обгортка
            cursor = dbapi_connection.cursor()
            cursor.execute("PRAGMA foreign_keys=ON")
            cursor.close()

    return engine


def make_session_factory(engine: Engine) -> sessionmaker[Session]:
    return sessionmaker(bind=engine, autoflush=False, expire_on_commit=False)


# Стовпці, додані після першого випуску: create_all не змінює вже наявних таблиць, тому їх дописуємо самі.
_ADDED_COLUMNS = {
    "files": {
        "favorite": "BOOLEAN NOT NULL DEFAULT 0",
        "deleted_at": "DATETIME",
    },
}


def upgrade_schema(engine: Engine) -> None:
    """Додає до старої бази нові стовпці, щоб застосунок працював із файлом БД попередньої версії."""
    inspector = inspect(engine)
    with engine.begin() as connection:
        for table, columns in _ADDED_COLUMNS.items():
            if not inspector.has_table(table):
                continue
            present = {column["name"] for column in inspector.get_columns(table)}
            for name, ddl in columns.items():
                if name not in present:
                    connection.execute(text(f"ALTER TABLE {table} ADD COLUMN {name} {ddl}"))
