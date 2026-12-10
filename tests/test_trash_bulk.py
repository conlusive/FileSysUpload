"""Тести кошика, вибраного, масових дій, статистики та оновлення старої бази."""
from __future__ import annotations

import sqlite3
from datetime import datetime, timedelta, timezone

import pytest
from fastapi.testclient import TestClient
from PIL import Image
from sqlalchemy import update

from app.main import create_app
from app.models import StoredFile
from tests.conftest import image_bytes, make_settings, pdf_bytes, storage_files, upload


def _file(client, auth, name="a.jpg", data=None):
    response = upload(client, auth, name, data if data is not None else image_bytes("JPEG", (1000, 800)))
    assert response.status_code == 201, response.text
    return response.json()


def _bulk(client, auth, action, ids):
    return client.post("/files/bulk", json={"action": action, "ids": ids}, headers=auth)


def _ids(client, auth, **params):
    return [f["id"] for f in client.get("/files", params=params, headers=auth).json()["items"]]


# ---------- кошик ----------

def test_trash_hides_file_from_list_and_shows_it_in_trash(client, auth):
    item = _file(client, auth)
    assert _bulk(client, auth, "trash", [item["id"]]).json() == {"affected": 1}
    assert _ids(client, auth) == [] and _ids(client, auth, trashed="true") == [item["id"]]
    assert client.get("/files", params={"trashed": "true"}, headers=auth).json()["items"][0]["deleted_at"]


def test_trashed_file_keeps_files_on_disk_and_is_viewable_by_owner(client, auth, settings):
    item = _file(client, auth)
    _bulk(client, auth, "trash", [item["id"]])
    assert len(storage_files(settings)) == 3
    assert client.get(f"/files/{item['id']}/download?variant=thumbnail", headers=auth).status_code == 200
    assert client.get(f"/files/{item['id']}", headers=auth).status_code == 200


def test_restore_returns_file_to_list(client, auth):
    item = _file(client, auth)
    _bulk(client, auth, "trash", [item["id"]])
    assert _bulk(client, auth, "restore", [item["id"]]).json() == {"affected": 1}
    assert _ids(client, auth) == [item["id"]] and _ids(client, auth, trashed="true") == []
    assert client.get(f"/files/{item['id']}", headers=auth).json()["deleted_at"] is None


def test_trash_and_restore_are_idempotent(client, auth):
    item = _file(client, auth)
    assert _bulk(client, auth, "restore", [item["id"]]).json() == {"affected": 0}
    _bulk(client, auth, "trash", [item["id"]])
    assert _bulk(client, auth, "trash", [item["id"]]).json() == {"affected": 0}


def test_bulk_delete_removes_records_and_files_forever(client, auth, settings):
    a, b = _file(client, auth, "a.jpg"), _file(client, auth, "b.pdf", pdf_bytes())
    _bulk(client, auth, "trash", [a["id"]])
    assert _bulk(client, auth, "delete", [a["id"], b["id"]]).json() == {"affected": 2}
    assert _ids(client, auth) == [] and _ids(client, auth, trashed="true") == []
    assert storage_files(settings) == []


def test_delete_endpoint_works_for_trashed_file(client, auth, settings):
    item = _file(client, auth)
    _bulk(client, auth, "trash", [item["id"]])
    assert client.delete(f"/files/{item['id']}", headers=auth).status_code == 204
    assert storage_files(settings) == []


def test_expired_trash_is_purged_when_listing(client, auth, settings):
    old, fresh = _file(client, auth, "old.jpg"), _file(client, auth, "fresh.jpg", image_bytes("JPEG", (500, 500), color=(5, 5, 5)))
    _bulk(client, auth, "trash", [old["id"], fresh["id"]])
    session = client.app.state.session_factory()
    session.execute(update(StoredFile).where(StoredFile.id == old["id"])
                    .values(deleted_at=datetime.now(timezone.utc) - timedelta(days=31)))
    session.commit()
    session.close()
    assert _ids(client, auth, trashed="true") == [fresh["id"]]
    assert len(storage_files(settings)) == 3          # лишився тільки комплект свіжого файлу


def test_trash_retention_is_configurable(tmp_path):
    settings = make_settings(tmp_path, trash_retention_days=0)
    with TestClient(create_app(settings)) as client:
        client.post("/auth/register", json={"username": "alice", "password": "correct-horse-battery"})
        token = client.post("/auth/login", data={"username": "alice", "password": "correct-horse-battery"}).json()["access_token"]
        auth = {"Authorization": f"Bearer {token}"}
        item = _file(client, auth)
        _bulk(client, auth, "trash", [item["id"]])
        assert _ids(client, auth, trashed="true") == []


def test_bulk_never_touches_foreign_files(client, auth, auth_bob):
    mine = _file(client, auth)
    for action in ("trash", "favorite", "delete"):
        assert _bulk(client, auth_bob, action, [mine["id"]]).json() == {"affected": 0}
    assert _ids(client, auth) == [mine["id"]]
    assert client.get(f"/files/{mine['id']}", headers=auth).json()["favorite"] is False


@pytest.mark.parametrize("payload", [
    {"action": "explode", "ids": ["a" * 32]},
    {"action": "trash", "ids": []},
    {"action": "trash", "ids": ["zzz"]},
    {"action": "trash", "ids": ["a" * 32] * 0 + [f"{i:032x}" for i in range(101)]},
])
def test_bulk_validates_input(client, auth, payload):
    assert client.post("/files/bulk", json=payload, headers=auth).status_code == 422


def test_bulk_requires_authentication(client):
    assert client.post("/files/bulk", json={"action": "trash", "ids": ["a" * 32]}).status_code == 401


# ---------- вибране ----------

def test_favorite_toggle_and_filter(client, auth):
    a, b = _file(client, auth, "a.jpg"), _file(client, auth, "b.jpg", image_bytes("JPEG", (400, 400), color=(9, 9, 9)))
    response = client.patch(f"/files/{a['id']}", json={"favorite": True}, headers=auth)
    assert response.status_code == 200 and response.json()["favorite"] is True
    assert _ids(client, auth, favorite="true") == [a["id"]]
    assert _ids(client, auth, favorite="false") == [b["id"]]
    client.patch(f"/files/{a['id']}", json={"favorite": False}, headers=auth)
    assert _ids(client, auth, favorite="true") == []


def test_bulk_favorite_and_unfavorite(client, auth):
    a, b = _file(client, auth, "a.jpg"), _file(client, auth, "b.jpg", image_bytes("JPEG", (400, 400), color=(9, 9, 9)))
    assert _bulk(client, auth, "favorite", [a["id"], b["id"]]).json() == {"affected": 2}
    assert len(_ids(client, auth, favorite="true")) == 2
    assert _bulk(client, auth, "unfavorite", [a["id"]]).json() == {"affected": 1}
    assert _ids(client, auth, favorite="true") == [b["id"]]


def test_favorite_cannot_be_set_on_foreign_or_trashed_file(client, auth, auth_bob):
    item = _file(client, auth)
    assert client.patch(f"/files/{item['id']}", json={"favorite": True}, headers=auth_bob).status_code == 404
    _bulk(client, auth, "trash", [item["id"]])
    assert client.patch(f"/files/{item['id']}", json={"favorite": True}, headers=auth).status_code == 404
    assert client.patch(f"/files/{item['id']}", json={"favorite": "maybe"}, headers=auth).status_code in (404, 422)


# ---------- статистика ----------

def test_stats_for_empty_storage(client, auth):
    assert client.get("/files/stats", headers=auth).json() == {
        "files_total": 0, "images": 0, "documents": 0, "favorites": 0, "size_total": 0,
        "saved_bytes": 0, "trashed_files": 0, "trashed_bytes": 0}


def test_stats_counts_sizes_favorites_and_trash(client, auth):
    img = _file(client, auth)
    pdf = _file(client, auth, "doc.pdf", pdf_bytes(4096))
    gone = _file(client, auth, "gone.jpg", image_bytes("JPEG", (300, 300), color=(1, 1, 1)))
    _bulk(client, auth, "favorite", [pdf["id"]])
    _bulk(client, auth, "trash", [gone["id"]])
    stats = client.get("/files/stats", headers=auth).json()
    assert (stats["files_total"], stats["images"], stats["documents"], stats["favorites"]) == (2, 1, 1, 1)
    assert stats["size_total"] == img["size_bytes"] + 4096
    assert stats["trashed_files"] == 1 and stats["trashed_bytes"] == gone["size_bytes"]
    assert stats["saved_bytes"] == max(0, img["size_bytes"] - (img["optimized_size"] or img["size_bytes"]))


def test_stats_saved_bytes_is_positive_for_noisy_png(client, auth):
    import io

    buffer = io.BytesIO()
    Image.effect_noise((1200, 900), 40).convert("RGB").save(buffer, "PNG")
    item = _file(client, auth, "noise.png", buffer.getvalue())
    assert item["optimized_size"] < item["size_bytes"]
    assert client.get("/files/stats", headers=auth).json()["saved_bytes"] == item["size_bytes"] - item["optimized_size"]


def test_stats_are_isolated_and_require_auth(client, auth, auth_bob):
    _file(client, auth)
    assert client.get("/files/stats", headers=auth_bob).json()["files_total"] == 0
    assert client.get("/files/stats").status_code == 401


# ---------- оновлення бази попередньої версії ----------

def test_old_database_without_new_columns_is_upgraded(tmp_path):
    db_file = tmp_path / "old.db"
    connection = sqlite3.connect(db_file)
    connection.executescript("""
        CREATE TABLE users (id INTEGER PRIMARY KEY, username VARCHAR(32) NOT NULL UNIQUE,
                            password_hash VARCHAR(255) NOT NULL, created_at DATETIME NOT NULL);
        CREATE TABLE files (id VARCHAR(32) PRIMARY KEY, owner_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            original_name VARCHAR(255) NOT NULL, content_type VARCHAR(100) NOT NULL, kind VARCHAR(16) NOT NULL,
            size_bytes BIGINT NOT NULL, sha256 VARCHAR(64) NOT NULL, width INTEGER, height INTEGER,
            stored_name VARCHAR(64) NOT NULL, optimized_name VARCHAR(64), optimized_size BIGINT,
            thumbnail_name VARCHAR(64), thumbnail_size BIGINT, variant_mime VARCHAR(100), created_at DATETIME NOT NULL);
        INSERT INTO users VALUES (1, 'old', 'x', '2026-11-01 10:00:00');
        INSERT INTO files (id, owner_id, original_name, content_type, kind, size_bytes, sha256, stored_name, created_at)
            VALUES ('%s', 1, 'legacy.pdf', 'application/pdf', 'document', 10, 'ab', 'legacy.pdf', '2026-11-01 10:00:00');
    """ % ("c" * 32))
    connection.commit()
    connection.close()
    settings = make_settings(tmp_path, database_url=f"sqlite:///{db_file}")
    with TestClient(create_app(settings)) as client:
        client.post("/auth/register", json={"username": "newbie", "password": "correct-horse-battery"})
        session = client.app.state.session_factory()
        legacy = session.get(StoredFile, "c" * 32)
        assert legacy.favorite is False and legacy.deleted_at is None
        session.close()
    with TestClient(create_app(settings)):      # повторний запуск не ламається на вже доданих стовпцях
        pass
