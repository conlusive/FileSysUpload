"""Тести публічних посилань на файли та статистики сховища."""
from __future__ import annotations

import io
from datetime import datetime, timedelta, timezone

import pytest
from PIL import Image

from app.security import create_access_token, create_share_token, decode_share_token
from tests.conftest import image_bytes, pdf_bytes, upload


def _share(client, auth, file_id, **params):
    return client.post(f"/files/{file_id}/share", params=params, headers=auth)


def _uploaded(client, auth, name="photo.jpg", data=None):
    data = data if data is not None else image_bytes("JPEG", (1200, 900))
    response = upload(client, auth, name, data)
    assert response.status_code == 201, response.text
    return response.json(), data


# ---------- публічні посилання ----------

def test_share_returns_relative_url_and_expiry(client, auth):
    item, _ = _uploaded(client, auth)
    response = _share(client, auth, item["id"], expires_in=600)
    assert response.status_code == 200
    body = response.json()
    assert body["url"].startswith("/public/")
    assert body["expires_in"] == 600
    expires = datetime.fromisoformat(body["expires_at"])
    assert timedelta(minutes=9) < expires - datetime.now(timezone.utc) <= timedelta(minutes=10)


def test_public_link_serves_original_without_auth(client, auth):
    item, data = _uploaded(client, auth)
    url = _share(client, auth, item["id"]).json()["url"]
    response = client.get(url)  # без заголовка Authorization
    assert response.status_code == 200
    assert response.content == data
    assert response.headers["content-type"] == "image/jpeg"
    assert response.headers["content-disposition"].startswith("inline")
    assert response.headers["x-content-type-options"] == "nosniff"


def test_public_link_serves_thumbnail_variant(client, auth):
    item, data = _uploaded(client, auth)
    url = _share(client, auth, item["id"]).json()["url"]
    response = client.get(url, params={"variant": "thumbnail"})
    assert response.status_code == 200
    assert response.content != data
    assert len(response.content) == item["thumbnail_size"]


def test_public_link_serves_pdf(client, auth):
    data = pdf_bytes()
    item, _ = _uploaded(client, auth, "doc.pdf", data)
    url = _share(client, auth, item["id"]).json()["url"]
    response = client.get(url)
    assert response.status_code == 200
    assert response.content == data


def test_public_link_for_pdf_has_no_thumbnail(client, auth):
    item, _ = _uploaded(client, auth, "doc.pdf", pdf_bytes())
    url = _share(client, auth, item["id"]).json()["url"]
    assert client.get(url, params={"variant": "thumbnail"}).status_code == 404


def test_public_link_rejects_unknown_variant(client, auth):
    item, _ = _uploaded(client, auth)
    url = _share(client, auth, item["id"]).json()["url"]
    assert client.get(url, params={"variant": "huge"}).status_code == 422


def test_garbage_token_gives_same_404(client, auth):
    response = client.get("/public/not-a-token")
    assert response.status_code == 404
    assert response.json() == {"detail": "Link is invalid or has expired."}


def test_tampered_token_is_rejected(client, auth):
    item, _ = _uploaded(client, auth)
    token = _share(client, auth, item["id"]).json()["url"].removeprefix("/public/")
    head, payload, signature = token.split(".")
    broken = f"{head}.{payload}.{signature[:-3]}abc"
    assert client.get(f"/public/{broken}").status_code == 404


def test_token_signed_with_other_key_is_rejected(client, auth, settings):
    item, _ = _uploaded(client, auth)
    other = settings.__class__(**{**settings.__dict__, "secret_key": "another-secret-key-0123456789-abcdef"})
    token = create_share_token(item["id"], other, 600)
    assert client.get(f"/public/{token}").status_code == 404


def test_expired_link_gives_404(client, auth, settings):
    item, _ = _uploaded(client, auth)
    past = datetime.now(timezone.utc) - timedelta(hours=2)
    token = create_share_token(item["id"], settings, 3600, now=past)
    response = client.get(f"/public/{token}")
    assert response.status_code == 404
    assert response.json()["detail"] == "Link is invalid or has expired."


def test_access_token_cannot_be_used_as_share_link(client, auth, settings):
    token = create_access_token(1, settings)
    assert client.get(f"/public/{token}").status_code == 404
    with pytest.raises(Exception):
        decode_share_token(token, settings)


def test_share_token_cannot_authenticate_api(client, auth, settings):
    item, _ = _uploaded(client, auth)
    token = create_share_token(item["id"], settings, 600)
    response = client.get("/files", headers={"Authorization": f"Bearer {token}"})
    assert response.status_code == 401


def test_link_stops_working_after_delete(client, auth):
    item, _ = _uploaded(client, auth)
    url = _share(client, auth, item["id"]).json()["url"]
    assert client.get(url).status_code == 200
    assert client.delete(f"/files/{item['id']}", headers=auth).status_code == 204
    assert client.get(url).status_code == 404


def test_cannot_share_foreign_file(client, auth, auth_bob):
    item, _ = _uploaded(client, auth)
    assert _share(client, auth_bob, item["id"]).status_code == 404


def test_share_requires_authentication(client, auth):
    item, _ = _uploaded(client, auth)
    assert client.post(f"/files/{item['id']}/share").status_code == 401


def test_share_unknown_file_is_404(client, auth):
    assert _share(client, auth, "0" * 32).status_code == 404


@pytest.mark.parametrize("value", [10, 59, 604801, -5])
def test_share_validates_lifetime(client, auth, value):
    item, _ = _uploaded(client, auth)
    assert _share(client, auth, item["id"], expires_in=value).status_code == 422


@pytest.mark.parametrize("value", [60, 604800])
def test_share_accepts_boundary_lifetime(client, auth, value):
    item, _ = _uploaded(client, auth)
    assert _share(client, auth, item["id"], expires_in=value).status_code == 200


# ---------- статистика ----------

def test_stats_for_empty_storage(client, auth):
    response = client.get("/files/stats", headers=auth)
    assert response.status_code == 200
    assert response.json() == {"files_total": 0, "images": 0, "documents": 0, "size_total": 0, "saved_bytes": 0}


def test_stats_counts_and_sizes(client, auth):
    img, img_data = _uploaded(client, auth)
    pdf = pdf_bytes(4096)
    _uploaded(client, auth, "doc.pdf", pdf)
    stats = client.get("/files/stats", headers=auth).json()
    assert stats["files_total"] == 2
    assert stats["images"] == 1
    assert stats["documents"] == 1
    assert stats["size_total"] == len(img_data) + len(pdf)
    expected_saved = max(0, img["size_bytes"] - (img["optimized_size"] or img["size_bytes"]))
    assert stats["saved_bytes"] == expected_saved


def test_stats_saved_bytes_is_positive_for_large_photo(client, auth):
    noisy = Image.effect_noise((1200, 900), 40).convert("RGB")  # PNG шумного знімка добре стискається JPEG-копією
    buffer = io.BytesIO()
    noisy.save(buffer, "PNG")
    item, _ = _uploaded(client, auth, "big.png", buffer.getvalue())
    assert item["optimized_size"] < item["size_bytes"]
    stats = client.get("/files/stats", headers=auth).json()
    assert stats["saved_bytes"] == item["size_bytes"] - item["optimized_size"]


def test_stats_are_isolated_between_users(client, auth, auth_bob):
    _uploaded(client, auth)
    assert client.get("/files/stats", headers=auth_bob).json()["files_total"] == 0
    assert client.get("/files/stats", headers=auth).json()["files_total"] == 1


def test_stats_update_after_delete(client, auth):
    item, _ = _uploaded(client, auth)
    client.delete(f"/files/{item['id']}", headers=auth)
    assert client.get("/files/stats", headers=auth).json()["files_total"] == 0


def test_stats_requires_authentication(client):
    assert client.get("/files/stats").status_code == 401


def test_stats_route_does_not_clash_with_file_id(client, auth):
    # «stats» не схожий на 32 hex-символи, тому не може бути сприйнятий як id файлу
    assert client.get("/files/stats", headers=auth).status_code == 200
    assert client.get("/files/" + "a" * 32, headers=auth).status_code == 404


def test_missing_content_on_disk_gives_same_404(client, auth, settings):
    from tests.conftest import storage_files

    item, _ = _uploaded(client, auth, "doc.pdf", pdf_bytes())
    url = _share(client, auth, item["id"]).json()["url"]
    for path in storage_files(settings):
        path.unlink()
    assert client.get(url).status_code == 404


def test_share_token_with_non_string_file_id_is_rejected(settings):
    import jwt

    now = int(datetime.now(timezone.utc).timestamp())
    token = jwt.encode({"fid": 5, "typ": "share", "exp": now + 600}, settings.secret_key, algorithm=settings.algorithm)
    with pytest.raises(ValueError):
        decode_share_token(token, settings)
