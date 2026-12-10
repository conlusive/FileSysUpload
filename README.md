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
- **temporary public links**: the owner can share one file for 1 hour, 24 hours or 7 days; the link is a signed token
  (not guessable, not usable for the API, stops working after expiry or deletion) and needs no sign-in;
- **storage statistics**: number of files, space used and how much the optimized copies saved;
- a web interface at `/app/` (plain HTML, CSS and JavaScript, no build step): sign-in, drag-and-drop upload
  with progress, file table with thumbnails, search and filters, a details panel with all variants, a public link generator and a statistics block;
- interactive Swagger UI documentation at `/docs`.

## Screenshots

The web interface (`/app/`): the statistics cards (files, space used, bytes saved by optimization) and the
table of uploaded files with thumbnails. The [search and filter](docs/images/ui-filter.png) screenshot shows how
a file whose content does not match its extension (415) and a file over the size limit are rejected:

![File list in the web interface](docs/images/ui-list-light.png)

The details panel: each variant's bar is proportional to its size in bytes. The optimized copy of this
3200×2100 image is 28.8 KB against 170.8 KB for the original, the thumbnail 3.2 KB:

![Details panel with image variants](docs/images/ui-panel-light.png)

The public link section of the panel and the statistics cards above the table (dark theme):

![Public link and statistics](docs/images/ui-share-dark.png)

More screenshots: [public link, light theme](docs/images/ui-share-light.png), [sign-in](docs/images/ui-login.png), [dark theme](docs/images/ui-panel-dark.png),
[search and filter](docs/images/ui-filter.png), [delete confirmation](docs/images/ui-delete-confirm.png),
[narrow screen](docs/images/ui-mobile.png).

All screenshots were taken from the running application. The photos of Lviv University used in them come from
Wikimedia Commons under CC BY-SA 4.0: [main building](https://commons.wikimedia.org/wiki/File:Main_building_of_Lviv_University,_Ukraine_(by_Pudelek).jpg)
by Pudelek, [entrance](https://commons.wikimedia.org/wiki/File:Main_building_of_Lviv_University._Door_(02).jpg) by Aeou,
[façade](https://commons.wikimedia.org/wiki/File:Ukraine-Lviv-University.jpg) by Alex Zelenko.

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

The suite has 132 tests (19 for authentication, 46 for files, 31 for public links and statistics, 6 for serving the web interface, 30 unit tests) and covers 98 % of the code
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

## API

| Method and path | Description |
|---|---|
| `GET /health` | health check |
| `POST /auth/register` | register (JSON: `username`, `password`) |
| `POST /auth/login` | log in (form data) → JWT |
| `GET /auth/me` | current user |
| `POST /files` | upload a file (`multipart/form-data`, field `file`) |
| `GET /files` | list: `limit`, `offset`, `kind`, `q` |
| `GET /files/{id}` | file metadata |
| `GET /files/{id}/download?variant=original\|optimized\|thumbnail` | download |
| `GET /files/stats` | storage statistics: files, images, documents, total size, bytes saved by optimization |
| `POST /files/{id}/share?expires_in=3600` | create a public link (60 s to 7 days) |
| `GET /public/{token}?variant=...` | open a shared file without authentication |
| `DELETE /files/{id}` | delete |

## Project structure

```
app/
  main.py          application factory, middleware
  middleware.py    upload body size limit while the request is being received
  asgi.py          entry point for uvicorn
  config.py        settings
  database.py      database connection
  models.py        ORM models User, StoredFile
  schemas.py       Pydantic schemas
  security.py      scrypt and JWT
  deps.py          FastAPI dependencies
  errors.py        exceptions
  web/             web interface: index.html, style.css, app.js
  routers/         auth.py, files.py, public.py
  services/        validation.py, images.py, storage.py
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
For real-world use, add HTTPS (reverse proxy), rate limiting and database migrations.
