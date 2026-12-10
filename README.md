# File Upload Service

A server application for **uploading and processing files** (coursework project).
Written in Python with FastAPI. It provides a REST API for authenticated users: it accepts files
(`multipart/form-data`), validates them by their real content, processes images
(an optimized copy and a thumbnail), stores metadata in a SQLite database, and serves/deletes files.

## Features

- registration and login, **JWT** authentication (OAuth2 password flow), passwords hashed with **scrypt**;
- streaming upload read in chunks with a size limit (413) and early rejection by `Content-Length`;
- file type detection by **signature** (JPEG, PNG, GIF, WebP, PDF), cross-checked against the extension and `Content-Type` (415);
- image processing (Pillow): EXIF orientation fix, optimized copy (long side ≤ 1600 px),
  thumbnail (≤ 256 px), compression, metadata stripping; protection against decompression bombs;
- metadata in the database: name, type, size, SHA-256, image dimensions, owner, date;
- file listing with pagination, type filter and name search; download (original / optimized / thumbnail); deletion;
- every user sees only their own files (other users' files return 404);
- **albums with a public link**: the owner selects several photos (or any files), gives the album a title and gets one
  link `/s/<token>`; the page is a responsive gallery with a full-screen viewer (arrow keys, swipe, download) and a
  **Download all (ZIP)** button, and needs no sign-in. The token is random, stored in the database, can be revoked at any
  time and expires after 1 hour to 30 days (7 days by default); an invalid, revoked or expired link always gives the same 404;
- **trash**: deleted files stay for 30 days (`TRASH_RETENTION_DAYS`) and can be restored; after that they are removed for good;
- **favorites** (star) with a separate section, and **bulk actions** on up to 100 files: ZIP, favorite, trash, restore, delete;
- **storage statistics**: number of files, space used, trash size and how much the optimized copies saved;
- a lightweight schema upgrade at start-up, so a database created by an earlier version gets the new columns without data loss;
- a web interface at `/app/` (plain HTML, CSS and JavaScript, no build step): light minimalist design, sign-in, drag-and-drop upload
  with progress, tiles or table with thumbnails, search and filters, multi-select with a bottom action bar, a details panel with all variants,
  an album dialog, sections *All files*, *Favorites*, *Albums*, *Trash* and a statistics block;
- interactive Swagger UI documentation at `/docs`.

## Screenshots

The web interface (`/app/`): sections in the sidebar with counters, the storage statistics, a search field,
filters and a tiles/table switch. The star marks a favorite file:

![File list in the web interface](docs/images/ui-list-light.png)

Several photos selected: the bottom bar offers an album, a ZIP archive, favorites and the trash:

![Multi-select and bulk actions](docs/images/ui-selection.png)

Creating an album gives one public link; the owner can copy it, open it or revoke it in the *Albums* section:

![Album created](docs/images/ui-album-dialog.png)

The public gallery opened without signing in (the link from the previous step) and its full-screen viewer:

![Public album](docs/images/ui-public-album.png)

![Full-screen viewer](docs/images/ui-public-lightbox.png)

The details panel: each variant's bar is proportional to its size in bytes. The optimized copy of this
2000×3000 image is 104.4 KB against 1.1 MB for the original, the thumbnail 3.7 KB:

![Details panel with image variants](docs/images/ui-panel-light.png)

More screenshots: [albums](docs/images/ui-albums.png), [favorites](docs/images/ui-favorites.png),
[trash](docs/images/ui-trash.png), [sign-in](docs/images/ui-login.png), [narrow screen](docs/images/ui-mobile.png),
[public album on a phone](docs/images/ui-public-mobile.png).

All screenshots were taken from the running application. The pictures in them are simple landscapes generated for the
demonstration (plus a logo and a PDF report).

Interactive API documentation (Swagger UI, `/docs`):

![Swagger UI overview](docs/images/swagger-overview.png)

Uploading a 3182×2122 photo (7.3 MB) through `POST /files` and the server response (`201 Created`):

![Upload response in Swagger UI](docs/images/swagger-upload.png)

The full output of the command-line demo scenario is in [`docs/demo-output.txt`](docs/demo-output.txt).

## Architecture

The application is split into layers: routers, dependencies, services (validation, image processing, storage)
and the persistence layer (SQLite and the file system). Two middleware components limit the request size
before the body reaches the handler.

![Architecture](docs/images/architecture.png)

More diagrams (Mermaid sources are in [`docs/diagrams`](docs/diagrams)):

| Diagram | Image |
|---|---|
| Class diagram | [`docs/images/class-diagram.png`](docs/images/class-diagram.png) |
| Deployment diagram | [`docs/images/deployment.png`](docs/images/deployment.png) |
| `POST /files` sequence | [`docs/images/sequence-upload.png`](docs/images/sequence-upload.png) |
| JWT authentication sequence | [`docs/images/sequence-jwt.png`](docs/images/sequence-jwt.png) |
| Upload validation flow | [`docs/images/validation-flow.png`](docs/images/validation-flow.png) |
| Database (ER) diagram | [`docs/images/er-diagram.png`](docs/images/er-diagram.png) |

## Quick start

Requires Python 3.11+ (tested on 3.13).

```bash
python -m venv .venv
source .venv/bin/activate            # Windows: .venv\Scripts\activate
pip install -r requirements.txt
uvicorn app.asgi:app --reload
```

Open <http://127.0.0.1:8000/app/> for the web interface (the root `/` redirects there).
To try the API directly, open <http://127.0.0.1:8000/docs>: register (`POST /auth/register`), click **Authorize**,
enter your username and password, then upload a file via `POST /files`.

Command-line demo scenario (the server must be running):

```bash
pip install httpx
python scripts/demo.py
```

## Tests

```bash
pip install -r requirements-dev.txt
pytest --cov=app --cov-report=term-missing
```

The suite has 155 tests (19 for authentication, 46 for files, 54 for albums, trash, favorites, bulk actions, statistics and the schema upgrade, 6 for serving the web interface, 30 unit tests) and covers 98 % of the code
(branch coverage included). The tests create a fresh application with its own SQLite database and storage
directory, so they do not depend on each other. The HTML report from `pytest --cov=app --cov-report=html`:

![Coverage report](docs/images/coverage-report.png)

## Configuration

Settings are read from environment variables (see `.env.example`).

| Variable | Default | Purpose |
|---|---|---|
| `SECRET_KEY` | insecure development value | JWT signing key (**you must change it** for real use) |
| `ACCESS_TOKEN_EXPIRE_MINUTES` | `60` | token lifetime |
| `DATABASE_URL` | `sqlite:///./data/app.db` | database connection string |
| `STORAGE_DIR` | `./data/storage` | directory for stored files |
| `MAX_UPLOAD_MB` | `10` | maximum file size |
| `MAX_IMAGE_PIXELS` | `40000000` | maximum number of pixels in an image |
| `OPTIMIZED_MAX_SIDE` / `THUMBNAIL_MAX_SIDE` | `1600` / `256` | sizes of the generated copies |
| `JPEG_QUALITY` | `85` | JPEG quality |
| `TRASH_RETENTION_DAYS` | `30` | how long files stay in the trash before they are removed |

## API

| Method and path | Description |
|---|---|
| `GET /health` | health check |
| `POST /auth/register` | register (JSON: `username`, `password`) |
| `POST /auth/login` | log in (form data) → JWT |
| `GET /auth/me` | current user |
| `POST /files` | upload a file (`multipart/form-data`, field `file`) |
| `GET /files` | list: `limit`, `offset`, `kind`, `q`, `favorite`, `trashed` |
| `GET /files/stats` | statistics: files, images, documents, favorites, total size, bytes saved by optimization, trash |
| `GET /files/{id}` | file metadata |
| `GET /files/{id}/download?variant=original\|optimized\|thumbnail` | download |
| `PATCH /files/{id}` | mark or unmark as favorite |
| `POST /files/bulk` | action on up to 100 files: `trash`, `restore`, `delete`, `favorite`, `unfavorite` |
| `POST /files/archive` | ZIP archive of the selected files |
| `DELETE /files/{id}` | delete permanently (also from the trash) |
| `POST /albums` | create an album and a public link (`title`, `file_ids`, `expires_in` 60 s to 30 days) |
| `GET /albums` | the owner's albums |
| `DELETE /albums/{id}` | revoke the link |
| `GET /public/albums/{token}` | album contents (no authentication) |
| `GET /public/albums/{token}/files/{id}?variant=...&download=1` | a file of the album (no authentication) |
| `GET /public/albums/{token}/archive` | ZIP archive of the whole album (no authentication) |
| `GET /s/{token}` | the public gallery page |

## Project structure

```
app/
  main.py          application factory, middleware
  middleware.py    upload body size limit while the request is being received
  asgi.py          entry point for uvicorn
  config.py        settings
  database.py      database connection, schema upgrade for older databases
  models.py        ORM models User, StoredFile, Album, AlbumFile
  schemas.py       Pydantic schemas
  security.py      scrypt and JWT
  deps.py          FastAPI dependencies
  errors.py        exceptions
  web/             web interface: index.html, style.css, app.js; public gallery: share.html, share.css, share.js
  routers/         auth.py, files.py, albums.py, public.py
  services/        validation.py, images.py, storage.py, archive.py (ZIP), trash.py
tests/             automated tests (pytest)
scripts/           demo.py (demo client), benchmark.py (timings)
docs/              diagrams (Mermaid sources and images), screenshots, demo output, appendices to the paper
```

## Documentation

- Interactive API documentation: `/docs` (Swagger UI), machine-readable schema: `/openapi.json`.
- Every module, class and function has a docstring (in Ukrainian).
- Architecture diagrams: [`docs/images`](docs/images), Mermaid sources: [`docs/diagrams`](docs/diagrams).
- Appendices to the coursework paper (run instructions, file overview, commit history, code excerpts): [`docs/appendices.pdf`](docs/appendices.pdf) ([Word version](docs/appendices.docx)).
- Scripts: `scripts/demo.py` (end-to-end scenario) and `scripts/benchmark.py` (upload timings).

## Commit conventions

The history of the `main` branch is linear. Each commit is one logical change with a short imperative
summary, for example `Harden scrypt parameters to OWASP-recommended values`. Documentation changes,
security fixes and new features are kept in separate commits. Run `git log --oneline` to see the history.

## Limitations

Files are stored on the disk of a single server; there is no CDN, resumable upload or antivirus scanning.
For real-world use, add HTTPS (reverse proxy), rate limiting and a full migration tool such as Alembic.
