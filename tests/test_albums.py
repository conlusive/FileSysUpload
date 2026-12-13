"""Тести альбомів і публічної галереї."""
from __future__ import annotations

import io
import zipfile
from datetime import datetime, timedelta, timezone

import pytest
from sqlalchemy import update

from app.models import Album
from tests.conftest import image_bytes, pdf_bytes, upload


def _file(client, auth, name="a.jpg", data=None):
    data = data if data is not None else image_bytes("JPEG", (1200, 900))
    response = upload(client, auth, name, data)
    assert response.status_code == 201, response.text
    return response.json(), data


def _album(client, auth, ids, **extra):
    body = {"title": "Поїздка до Львова", "file_ids": ids, **extra}
    return client.post("/albums", json=body, headers=auth)


def _token(album: dict) -> str:
    return album["url"].removeprefix("/s/")


@pytest.fixture
def two_photos(client, auth):
    first, d1 = _file(client, auth, "first.jpg", image_bytes("JPEG", (1200, 900), color=(200, 40, 40)))
    second, d2 = _file(client, auth, "second.jpg", image_bytes("JPEG", (900, 1200), color=(40, 200, 40)))
    return first, second, d1, d2


# ---------- створення та керування ----------

def test_create_album_returns_page_url_and_expiry(client, auth, two_photos):
    first, second, *_ = two_photos
    response = _album(client, auth, [first["id"], second["id"]], expires_in=3600)
    assert response.status_code == 201
    body = response.json()
    assert body["url"].startswith("/s/") and len(_token(body)) >= 16
    assert body["title"] == "Поїздка до Львова"
    assert body["file_count"] == 2 and body["expired"] is False
    expires = datetime.fromisoformat(body["expires_at"])
    assert timedelta(minutes=59) < expires - datetime.now(timezone.utc) <= timedelta(hours=1)


def test_album_list_returns_cover_ids_of_visible_images_only(client, auth, two_photos):
    first, second, *_ = two_photos
    doc = _file(client, auth, "note.pdf", pdf_bytes())[0]
    _album(client, auth, [doc["id"], first["id"], second["id"]])
    assert client.get("/albums", headers=auth).json()[0]["cover_ids"] == [first["id"], second["id"]]
    client.post("/files/bulk", json={"action": "trash", "ids": [first["id"]]}, headers=auth)
    assert client.get("/albums", headers=auth).json()[0]["cover_ids"] == [second["id"]]


def test_create_album_removes_duplicate_ids_and_trims_title(client, auth, two_photos):
    first, *_ = two_photos
    body = _album(client, auth, [first["id"], first["id"]], title="  Мій альбом  ").json()
    assert body["file_count"] == 1 and body["title"] == "Мій альбом"


@pytest.mark.parametrize("payload", [
    {"title": "", "file_ids": ["a" * 32]},
    {"title": "   ", "file_ids": ["a" * 32]},
    {"title": "x", "file_ids": []},
    {"title": "x", "file_ids": ["not-an-id"]},
    {"title": "x", "file_ids": ["a" * 32], "expires_in": 10},
    {"title": "x", "file_ids": ["a" * 32], "expires_in": 31 * 24 * 3600},
    {"title": "x" * 101, "file_ids": ["a" * 32]},
])
def test_create_album_validates_input(client, auth, payload):
    assert client.post("/albums", json=payload, headers=auth).status_code == 422


def test_album_cannot_include_foreign_or_missing_file(client, auth, auth_bob, two_photos):
    first, *_ = two_photos
    assert _album(client, auth_bob, [first["id"]]).status_code == 404
    assert _album(client, auth, [first["id"], "0" * 32]).status_code == 404


def test_album_cannot_include_trashed_file(client, auth, two_photos):
    first, *_ = two_photos
    client.post("/files/bulk", json={"action": "trash", "ids": [first["id"]]}, headers=auth)
    assert _album(client, auth, [first["id"]]).status_code == 404


def test_album_endpoints_require_authentication(client):
    assert client.post("/albums", json={"title": "x", "file_ids": ["a" * 32]}).status_code == 401
    assert client.get("/albums").status_code == 401
    assert client.delete("/albums/1").status_code == 401


def test_list_albums_shows_only_own(client, auth, auth_bob, two_photos):
    first, *_ = two_photos
    _album(client, auth, [first["id"]], title="Мій")
    assert [a["title"] for a in client.get("/albums", headers=auth).json()] == ["Мій"]
    assert client.get("/albums", headers=auth_bob).json() == []


def test_delete_album_revokes_link_but_keeps_files(client, auth, two_photos):
    first, *_ = two_photos
    album = _album(client, auth, [first["id"]]).json()
    token = _token(album)
    assert client.get(f"/public/albums/{token}").status_code == 200
    assert client.delete(f"/albums/{album['id']}", headers=auth).status_code == 204
    assert client.get(f"/public/albums/{token}").status_code == 404
    assert client.get(f"/files/{first['id']}", headers=auth).status_code == 200


def test_cannot_delete_foreign_album(client, auth, auth_bob, two_photos):
    first, *_ = two_photos
    album = _album(client, auth, [first["id"]]).json()
    assert client.delete(f"/albums/{album['id']}", headers=auth_bob).status_code == 404
    assert client.delete("/albums/9999", headers=auth).status_code == 404


# ---------- публічна галерея ----------

def test_gallery_lists_items_in_selected_order_without_auth(client, auth, two_photos):
    first, second, *_ = two_photos
    token = _token(_album(client, auth, [second["id"], first["id"]]).json())
    body = client.get(f"/public/albums/{token}").json()          # без заголовка Authorization
    assert body["title"] == "Поїздка до Львова"
    assert [i["name"] for i in body["items"]] == ["second.jpg", "first.jpg"]
    item = body["items"][0]
    assert item["thumbnail_url"].endswith("variant=thumbnail") and item["preview_url"].endswith("variant=optimized")
    assert body["total_bytes"] == first["size_bytes"] + second["size_bytes"]
    assert "owner" not in str(body).lower() and "sha256" not in str(body)


def test_gallery_serves_files_inline_and_as_download(client, auth, two_photos):
    first, _, d1, _ = two_photos
    token = _token(_album(client, auth, [first["id"]]).json())
    base = f"/public/albums/{token}/files/{first['id']}"
    shown = client.get(base)
    assert shown.status_code == 200 and shown.content == d1
    assert shown.headers["content-disposition"].startswith("inline")
    assert shown.headers["x-content-type-options"] == "nosniff"
    assert client.get(base, params={"download": 1}).headers["content-disposition"].startswith("attachment")
    assert client.get(base, params={"variant": "thumbnail"}).status_code == 200


def test_gallery_pdf_has_original_preview_and_no_thumbnail(client, auth):
    pdf, data = _file(client, auth, "doc.pdf", pdf_bytes())
    token = _token(_album(client, auth, [pdf["id"]]).json())
    item = client.get(f"/public/albums/{token}").json()["items"][0]
    assert item["thumbnail_url"] is None and item["preview_url"].endswith("variant=original")
    base = f"/public/albums/{token}/files/{pdf['id']}"
    assert client.get(base, params={"variant": "thumbnail"}).status_code == 404
    assert client.get(base).content == data


def test_gallery_rejects_file_that_is_not_in_album(client, auth, two_photos):
    first, second, *_ = two_photos
    token = _token(_album(client, auth, [first["id"]]).json())
    assert client.get(f"/public/albums/{token}/files/{second['id']}").status_code == 404


@pytest.mark.parametrize("token", ["short", "x" * 70, "a" * 24, "bad token with spaces!"])
def test_unknown_or_malformed_token_gives_not_found_or_validation_error(client, token):
    assert client.get(f"/public/albums/{token}").status_code in (404, 422)


def test_unknown_token_message_is_uniform(client, auth, two_photos):
    first, *_ = two_photos
    token = _token(_album(client, auth, [first["id"]]).json())
    missing = client.get("/public/albums/" + "q" * 24)
    assert missing.status_code == 404
    assert missing.json() == {"detail": "Link is invalid or has expired."}
    assert client.get(f"/public/albums/{token}/files/{'0' * 32}").json() == missing.json()


def test_expired_album_is_not_available(client, auth, two_photos):
    first, *_ = two_photos
    album = _album(client, auth, [first["id"]]).json()
    session = client.app.state.session_factory()
    session.execute(update(Album).values(expires_at=datetime.now(timezone.utc) - timedelta(minutes=1)))
    session.commit()
    session.close()
    token = _token(album)
    assert client.get(f"/public/albums/{token}").status_code == 404
    assert client.get(f"/public/albums/{token}/archive").status_code == 404
    listed = client.get("/albums", headers=auth).json()[0]
    assert listed["expired"] is True                      # власник ще бачить альбом і може його прибрати


def test_trashed_file_disappears_from_gallery_and_returns_after_restore(client, auth, two_photos):
    first, second, *_ = two_photos
    token = _token(_album(client, auth, [first["id"], second["id"]]).json())
    client.post("/files/bulk", json={"action": "trash", "ids": [first["id"]]}, headers=auth)
    assert [i["name"] for i in client.get(f"/public/albums/{token}").json()["items"]] == ["second.jpg"]
    assert client.get(f"/public/albums/{token}/files/{first['id']}").status_code == 404
    assert client.get("/albums", headers=auth).json()[0]["file_count"] == 1
    client.post("/files/bulk", json={"action": "restore", "ids": [first["id"]]}, headers=auth)
    assert len(client.get(f"/public/albums/{token}").json()["items"]) == 2


def test_deleting_file_forever_removes_it_from_album(client, auth, two_photos):
    first, second, *_ = two_photos
    token = _token(_album(client, auth, [first["id"], second["id"]]).json())
    assert client.delete(f"/files/{first['id']}", headers=auth).status_code == 204
    assert [i["name"] for i in client.get(f"/public/albums/{token}").json()["items"]] == ["second.jpg"]


def test_album_page_is_served_for_any_token(client):
    response = client.get("/s/whatever-token")
    assert response.status_code == 200 and "text/html" in response.headers["content-type"]
    assert response.headers["referrer-policy"] == "no-referrer"


# ---------- ZIP ----------

def _names(response) -> list[str]:
    assert response.status_code == 200 and response.headers["content-type"] == "application/zip"
    with zipfile.ZipFile(io.BytesIO(response.content)) as zf:
        assert zf.testzip() is None
        return sorted(zf.namelist())


def test_album_archive_contains_all_originals(client, auth, two_photos):
    first, second, d1, d2 = two_photos
    token = _token(_album(client, auth, [first["id"], second["id"]], title="Фото/альбом").json())
    response = client.get(f"/public/albums/{token}/archive")
    assert _names(response) == ["first.jpg", "second.jpg"]
    assert "filename*=utf-8''" in response.headers["content-disposition"]
    with zipfile.ZipFile(io.BytesIO(response.content)) as zf:
        assert zf.read("first.jpg") == d1 and zf.read("second.jpg") == d2


def test_archive_of_album_without_visible_files_is_404(client, auth, two_photos):
    first, *_ = two_photos
    token = _token(_album(client, auth, [first["id"]]).json())
    client.post("/files/bulk", json={"action": "trash", "ids": [first["id"]]}, headers=auth)
    assert client.get(f"/public/albums/{token}/archive").status_code == 404


def test_owner_archive_renames_duplicate_names(client, auth):
    a, _ = _file(client, auth, "same.jpg", image_bytes("JPEG", (300, 300), color=(1, 2, 3)))
    b, _ = _file(client, auth, "same.jpg", image_bytes("JPEG", (300, 300), color=(9, 8, 7)))
    response = client.post("/files/archive", json={"ids": [a["id"], b["id"]]}, headers=auth)
    assert _names(response) == ["same (2).jpg", "same.jpg"]


def test_owner_archive_rejects_foreign_and_unauthenticated(client, auth, auth_bob, two_photos):
    first, *_ = two_photos
    assert client.post("/files/archive", json={"ids": [first["id"]]}, headers=auth_bob).status_code == 404
    assert client.post("/files/archive", json={"ids": [first["id"]]}).status_code == 401
    assert client.post("/files/archive", json={"ids": []}, headers=auth).status_code == 422


def test_huge_album_id_is_422(client, auth):
    assert client.delete(f"/albums/{10**25}", headers=auth).status_code == 422
