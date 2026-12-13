"""Точка входу: фабрика застосунку FastAPI."""
from __future__ import annotations

import logging
import secrets
from contextlib import asynccontextmanager
from dataclasses import replace
from pathlib import Path

from fastapi import FastAPI, Request
from fastapi.responses import FileResponse, JSONResponse, RedirectResponse
from fastapi.staticfiles import StaticFiles

from app import __version__
from app.config import Settings
from app.database import Base, make_engine, make_session_factory, upgrade_schema
from app.errors import too_large
from app.middleware import UploadBodyLimitMiddleware
from app.routers import albums, auth, files, public
from app.services.storage import FileStorage

logger = logging.getLogger("app")

MULTIPART_OVERHEAD = 64 * 1024  # запас на межі multipart і службові поля
MAX_OTHER_BODY_BYTES = 64 * 1024  # тіло будь-якого запиту, крім завантаження файлу
WEB_DIR = Path(__file__).parent / "web"  # статичний вебінтерфейс (HTML, CSS, JS)


def create_app(settings: Settings | None = None) -> FastAPI:
    """Створює та налаштовує застосунок. Параметр дозволяє підставляти налаштування в тестах."""
    settings = settings or Settings.from_env()
    if settings.uses_default_secret:
        # Типовий ключ лежить у відкритому репозиторії, тому підписувати ним токени не можна.
        logger.warning("SECRET_KEY is not set: using a random key, tokens will not survive a restart.")
        settings = replace(settings, secret_key=secrets.token_urlsafe(48))

    engine = make_engine(settings.database_url)
    Base.metadata.create_all(engine)
    upgrade_schema(engine)
    storage = FileStorage(settings.storage_dir)

    @asynccontextmanager
    async def lifespan(_app: FastAPI):
        yield
        engine.dispose()

    app = FastAPI(
        title="File Upload Service",
        description="Серверний застосунок для завантаження та обробки файлів (курсова робота).",
        version=__version__,
        lifespan=lifespan,
    )
    app.state.settings = settings
    app.state.engine = engine
    app.state.session_factory = make_session_factory(engine)
    app.state.storage = storage

    # Додається першим, тому лишається всередині шару guard_and_harden і відповідь 413 теж отримує nosniff.
    app.add_middleware(
        UploadBodyLimitMiddleware,
        max_body_bytes=settings.max_upload_bytes + MULTIPART_OVERHEAD,
        max_file_bytes=settings.max_upload_bytes,
        max_other_bytes=MAX_OTHER_BODY_BYTES,
    )

    @app.middleware("http")
    async def guard_and_harden(request: Request, call_next):
        # Рання відмова за заголовком Content-Length, до того як тіло буде прочитане.
        if request.method == "POST" and request.url.path == "/files":
            length = request.headers.get("content-length")
            if length and length.isdigit() and int(length) > settings.max_upload_bytes + MULTIPART_OVERHEAD:
                exc = too_large(settings.max_upload_bytes)
                return JSONResponse({"detail": exc.detail}, status_code=exc.status_code)
        response = await call_next(request)
        response.headers.setdefault("X-Content-Type-Options", "nosniff")
        return response

    @app.get("/health", tags=["service"])
    def health() -> dict[str, str | int]:
        """Перевірка працездатності сервісу; ліміт розміру потрібен вебінтерфейсу для підказки."""
        return {"status": "ok", "version": __version__, "max_upload_bytes": settings.max_upload_bytes,
                "trash_retention_days": settings.trash_retention_days}

    @app.get("/", include_in_schema=False)
    def root() -> RedirectResponse:
        return RedirectResponse("/app/")

    app.include_router(auth.router)
    app.include_router(files.router)
    app.include_router(albums.router)
    app.include_router(public.router)

    @app.get("/s/{token}", include_in_schema=False)
    def album_page(token: str) -> FileResponse:
        """Сторінка галереї: це та сама статична сторінка для будь-якого токена, дані вона бере з /public/albums."""
        return FileResponse(WEB_DIR / "share.html", headers={"Cache-Control": "no-store", "Referrer-Policy": "no-referrer"})
    # Вебінтерфейс віддає той самий сервер, тому окремий CORS не потрібен.
    app.mount("/app", StaticFiles(directory=WEB_DIR, html=True), name="web")
    return app


