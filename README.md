# File Upload Service

Coursework project: a server application for uploading and processing files. It is written in Python with FastAPI.
Users sign in, upload JPEG, PNG, GIF, WebP or PDF files, and the server checks what the file really is, makes a smaller
copy and a thumbnail of every image, and keeps the metadata in SQLite. There is a small web interface on top of the
REST API, and photos can be put into an album that is shared with one link.

## What it does

- Registration and login. Passwords are hashed with scrypt, the session is a JWT.
- Upload is read in chunks and stopped as soon as it goes over the size limit (413). A request that announces a
  too large body in `Content-Length` is rejected before the body is read.
- The file type is taken from the first bytes of the file, not from its name. The extension and the `Content-Type`
  header must agree with it, otherwise the answer is 415.
- Images go through Pillow: the EXIF orientation is applied, an optimized copy (long side up to 1600 px) and a
  thumbnail (up to 256 px) are saved, metadata is stripped, and images with too many pixels are refused.
- The database keeps the name, type, size, SHA-256, dimensions, owner and date of every file. A user can only see
  their own files; somebody else's file answers 404, as if it did not exist.
- Listing with pagination, a type filter and search by name. Download of the original, the optimized copy or the thumbnail.
- Albums: pick several files, give the album a title and get one link of the form `/s/<token>`. The page behind it is
  a gallery with a full-screen viewer and a button that downloads everything as a ZIP. It works without signing in.
  The token is random and stored in the database, so the owner can cancel the link at any time. The link lives from
  one hour to 30 days (7 by default). A wrong, cancelled or expired link always gives the same 404.
- Trash: a deleted file stays for 30 days (`TRASH_RETENTION_DAYS`) and can be restored, then it is removed for good.
- Favorites (a star on the file) and bulk actions on up to 100 files at once: ZIP, favorite, trash, restore, delete.
- Storage statistics: number of files, space used, size of the trash and how much the optimized copies saved.
- When the application starts it adds the columns that an older database file is missing, so no data is lost.
- A web interface at `/app/`, plain HTML, CSS and JavaScript without a build step.
- Swagger UI at `/docs`.

## Screenshots

The main screen. Photos are laid out in rows of equal height, like in common photo galleries. Sections are in the top
bar, the line under the title shows the storage statistics, and the star marks a favorite file:

![File list in the web interface](docs/images/ui-list.jpg)

Several photos are selected. A bar with actions appears at the bottom: album, ZIP, favorites, trash:

![Multi-select and bulk actions](docs/images/ui-selection.jpg)

Creating an album from the selected files:

![Album dialog](docs/images/ui-album-dialog.jpg)

The public gallery opens without signing in, and so does the full-screen viewer:

![Public album](docs/images/ui-public-album.jpg)

![Full-screen viewer](docs/images/ui-public-lightbox.jpg)

The details panel. The bar of each variant is proportional to its size in bytes. This photo is 3000×2002 and takes
1.5 MB; its optimized copy is 606.5 KB and the thumbnail 16.2 KB:

![Details panel with image variants](docs/images/ui-panel.jpg)

Other screens: [albums](docs/images/ui-albums.jpg), [favorites](docs/images/ui-favorites.jpg),
[trash](docs/images/ui-trash.jpg), [sign-in](docs/images/ui-login.jpg), [a narrow screen](docs/images/ui-mobile.jpg),
[the public album on a phone](docs/images/ui-public-mobile.jpg).

All screenshots were taken from the running application. The photos are from Unsplash, the authors are listed in
[`docs/PHOTO-CREDITS.md`](docs/PHOTO-CREDITS.md).

Swagger UI (`/docs`):

![Swagger UI overview](docs/images/swagger-overview.png)

Uploading a 3182×2122 photo (7.3 MB) with `POST /files` and the answer `201 Created`:

![Upload response in Swagger UI](docs/images/swagger-upload.png)

The output of the command-line demo is saved in [`docs/demo-output.txt`](docs/demo-output.txt).

## Architecture

The code is split into routers, dependencies, services (validation, image processing, storage) and the storage itself
(SQLite and the file system). Two middleware classes cut off oversized requests before the body reaches a handler.

![Architecture](docs/images/architecture.png)

Other diagrams, with Mermaid sources in [`docs/diagrams`](docs/diagrams):

| Diagram | Image |
|---|---|
| Classes | [`docs/images/class-diagram.png`](docs/images/class-diagram.png) |
| Deployment | [`docs/images/deployment.png`](docs/images/deployment.png) |
| `POST /files` sequence | [`docs/images/sequence-upload.png`](docs/images/sequence-upload.png) |
| JWT sequence | [`docs/images/sequence-jwt.png`](docs/images/sequence-jwt.png) |
| Upload validation | [`docs/images/validation-flow.png`](docs/images/validation-flow.png) |
| Database (ER) | [`docs/images/er-diagram.png`](docs/images/er-diagram.png) |

## Running it

Python 3.11 or newer is needed (it was developed on 3.13).

```bash
python -m venv .venv
source .venv/bin/activate            # Windows: .venv\Scripts\activate
pip install -r requirements.txt
uvicorn app.asgi:app --reload
```

The web interface is at <http://127.0.0.1:8000/app/> (the root address redirects there). To try the API by hand open
<http://127.0.0.1:8000/docs>, register with `POST /auth/register`, press Authorize, enter the same login and password
and upload a file with `POST /files`.

A console demo, which needs a running server:

```bash
pip install httpx
python scripts/demo.py
```

## Tests

```bash
pip install -r requirements-dev.txt
pytest --cov=app --cov-report=term-missing
```

There are 156 tests: 19 for authentication, 46 for files, 55 for albums, trash, favorites, bulk actions, statistics and
the schema upgrade, 6 for serving the web interface and 30 unit tests. Together they cover 98 % of the code, branches
included. Every test starts with a new application, its own SQLite file and its own storage folder, so the order
does not matter. The HTML report from `pytest --cov=app --cov-report=html`:

![Coverage report](docs/images/coverage-report.png)

## Settings

Settings come from environment variables, an example is in `.env.example`.

| Variable | Default | Meaning |
|---|---|---|
| `SECRET_KEY` | insecure development value | key for signing JWT, change it for any real use |
| `ACCESS_TOKEN_EXPIRE_MINUTES` | `60` | token lifetime |
| `DATABASE_URL` | `sqlite:///./data/app.db` | database connection string |
| `STORAGE_DIR` | `./data/storage` | folder for the files |
| `MAX_UPLOAD_MB` | `10` | largest allowed file |
| `MAX_IMAGE_PIXELS` | `40000000` | largest allowed image, in pixels |
| `OPTIMIZED_MAX_SIDE` / `THUMBNAIL_MAX_SIDE` | `1600` / `256` | long side of the generated copies |
| `JPEG_QUALITY` | `85` | JPEG quality |
| `TRASH_RETENTION_DAYS` | `30` | days a file stays in the trash |

## API

| Request | What it does |
|---|---|
| `GET /health` | health check |
| `POST /auth/register` | register (JSON with `username` and `password`) |
| `POST /auth/login` | log in (form data), returns a JWT |
| `GET /auth/me` | current user |
| `POST /files` | upload a file (`multipart/form-data`, field `file`) |
| `GET /files` | list; parameters `limit`, `offset`, `kind`, `q`, `favorite`, `trashed` |
| `GET /files/stats` | counters, total size, bytes saved by optimization, trash |
| `GET /files/{id}` | metadata of a file |
| `GET /files/{id}/download?variant=original\|optimized\|thumbnail` | download |
| `PATCH /files/{id}` | add to or remove from favorites |
| `POST /files/bulk` | one action on up to 100 files: `trash`, `restore`, `delete`, `favorite`, `unfavorite` |
| `POST /files/archive` | ZIP archive of the chosen files |
| `DELETE /files/{id}` | delete for good (also works for files in the trash) |
| `POST /albums` | create an album and its link (`title`, `file_ids`, `expires_in` from 60 s to 30 days) |
| `GET /albums` | albums of the current user, with up to four cover images |
| `DELETE /albums/{id}` | cancel the link |
| `GET /public/albums/{token}` | contents of an album, no sign-in |
| `GET /public/albums/{token}/files/{id}?variant=...&download=1` | one file of an album, no sign-in |
| `GET /public/albums/{token}/archive` | the whole album as a ZIP, no sign-in |
| `GET /s/{token}` | the gallery page |

## Project layout

```
app/
  main.py          application factory, middleware
  middleware.py    limit on the body size while the request is still being received
  asgi.py          entry point for uvicorn
  config.py        settings
  database.py      connection, upgrade of older database files
  models.py        User, StoredFile, Album, AlbumFile
  schemas.py       Pydantic schemas
  security.py      scrypt and JWT
  deps.py          FastAPI dependencies
  errors.py        exceptions
  web/             index.html, style.css, app.js; gallery: share.html, share.css, share.js; fonts/, img/
  routers/         auth.py, files.py, albums.py, public.py
  services/        validation.py, images.py, storage.py, archive.py, trash.py
tests/             pytest tests
scripts/           demo.py (console demo), benchmark.py (timings)
docs/              diagrams, screenshots, demo output, appendices to the paper
```

## Documentation

- Swagger UI at `/docs`, the schema in JSON at `/openapi.json`.
- Every module, class and function has a docstring, written in Ukrainian.
- Diagrams are in [`docs/images`](docs/images), their Mermaid sources in [`docs/diagrams`](docs/diagrams).
- Appendices to the paper (how to run, file list, commit history, code listings): [`docs/appendices.pdf`](docs/appendices.pdf),
  also as [Word](docs/appendices.docx).
- `scripts/demo.py` goes through the whole scenario, `scripts/benchmark.py` measures upload times.
- Photo and font credits: [`docs/PHOTO-CREDITS.md`](docs/PHOTO-CREDITS.md).

## Commits

The history of `main` is a straight line. One commit is one change, with a short message in the imperative, for example
`Harden scrypt parameters to OWASP-recommended values`. Features, fixes and documentation go into separate commits.
`git log --oneline` shows the whole list.

## Limits

Files live on the disk of one server. There is no CDN, no resumable upload and no antivirus check. For a real
deployment it needs HTTPS (a reverse proxy in front), request rate limiting and a proper migration tool such as Alembic.
