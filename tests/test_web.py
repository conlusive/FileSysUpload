"""Вебінтерфейс: роздача статичних файлів тим самим сервером, що й API."""
from __future__ import annotations

from fastapi.testclient import TestClient
from starlette.staticfiles import StaticFiles

from app.main import WEB_DIR, create_app
from tests.conftest import make_settings


def test_root_redirects_to_web_ui(client):
    response = client.get("/", follow_redirects=False)
    assert response.status_code == 307
    assert response.headers["location"] == "/app/"


def test_web_ui_index_is_served(client):
    response = client.get("/app/")
    assert response.status_code == 200
    assert response.headers["content-type"].startswith("text/html")
    assert '<script src="app.js"' in response.text
    assert response.headers["x-content-type-options"] == "nosniff"


def test_web_ui_assets_have_correct_types(client):
    script = client.get("/app/app.js")
    style = client.get("/app/style.css")
    assert script.status_code == 200 and "javascript" in script.headers["content-type"]
    assert style.status_code == 200 and style.headers["content-type"].startswith("text/css")


def test_web_ui_unknown_asset_is_404(client):
    assert client.get("/app/missing.js").status_code == 404


def test_web_ui_does_not_expose_files_outside_its_folder(client):
    # httpx нормалізує "/app/../main.py" ще до відправки, тому шлях із ".." перевіряємо
    # на самому обробнику статики, а закодований варіант через HTTP.
    assert StaticFiles(directory=WEB_DIR).lookup_path("../main.py") == ("", None)
    response = client.get("/app/%2e%2e/main.py")
    assert response.status_code == 404
    assert "create_app" not in response.text


def test_health_reports_upload_limit(tmp_path):
    with TestClient(create_app(make_settings(tmp_path, max_upload_bytes=2048))) as client:
        assert client.get("/health").json()["max_upload_bytes"] == 2048
