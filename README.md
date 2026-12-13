# 📘 File Upload Service

> *Серверний застосунок на Python і FastAPI для завантаження та обробки файлів: перевірка вмісту, оптимізовані копії зображень, альбоми з публічним посиланням і вебінтерфейс.*

---

## 👤 Автор

- **ПІБ**: Козопас Ярослав Вікторович
- **Група**: ФеІ-24
- **Керівник**: Цудзенко Ю., асистент кафедри системного проектування
- **Дата виконання**: 13.12.2026

---

## 📌 Загальна інформація

- **Тип проєкту**: Серверний застосунок (REST API) із вебінтерфейсом
- **Мова програмування**: Python 3.11+ (розробка й перевірка на 3.13)
- **Фреймворки / Бібліотеки**: FastAPI, Uvicorn, SQLAlchemy, Pydantic, PyJWT, Pillow, SQLite

---

## 🧠 Опис функціоналу

- 🔐 Реєстрація та вхід користувачів (паролі зберігаються як хеш scrypt, сесія це JWT)
- 📤 Завантаження файлів JPEG, PNG, GIF, WebP і PDF з обмеженням розміру (413)
- 🛡️ Тип файлу визначається за першими байтами, а не за іменем: розширення і `Content-Type` мають збігатися з вмістом, інакше 415
- 🖼️ Обробка зображень через Pillow: поворот за EXIF, оптимізована копія (до 1600 px), мініатюра (до 256 px), видалення метаданих
- 💾 Збереження метаданих (ім'я, тип, розмір, SHA-256, розміри зображення) у базі даних SQLite, кожен користувач бачить лише власні файли
- 🔎 Список файлів із пагінацією, фільтром за типом і пошуком за назвою, скачування оригіналу, копії чи мініатюри
- 🗂️ Альбоми: вибрати кілька файлів і отримати одне посилання `/s/<токен>` на публічну галерею з переглядом на весь екран та архівом ZIP; посилання діє від 1 хвилини до 30 днів, його можна скасувати
- 🗑️ Кошик на 30 днів із відновленням, ⭐ вибране і масові дії над 100 файлами одразу
- 📊 Статистика сховища: кількість файлів, зайнятий обсяг, скільки заощадили копії
- 🌐 REST API з інтерактивною документацією Swagger UI (`/docs`)
- 📱 Вебінтерфейс (`/app/`), який працює і на телефоні
- 🧪 161 автоматичний тест pytest, покриття коду 98 %

---

## 🧱 Опис основних класів / файлів

| Клас / Файл | Призначення |
|---|---|
| `app/asgi.py` | Точка входу для uvicorn |
| `app/main.py` | Фабрика застосунку, підключення маршрутів і проміжних шарів |
| `app/middleware.py` | Обмеження розміру тіла запиту під час приймання |
| `app/config.py` | Налаштування зі змінних середовища |
| `app/database.py` | З'єднання з БД і оновлення схеми старих баз |
| `app/models.py` | ORM-моделі `User`, `StoredFile`, `Album`, `AlbumFile` |
| `app/schemas.py` | Схеми запитів і відповідей (Pydantic) |
| `app/security.py` | Хешування паролів (scrypt) і JWT |
| `app/deps.py` | Залежності FastAPI: сесія БД, поточний користувач |
| `app/routers/auth.py` | Реєстрація, вхід, поточний користувач |
| `app/routers/files.py` | Завантаження, список, статистика, скачування, масові дії, ZIP |
| `app/routers/albums.py` | Створення, список і скасування альбомів |
| `app/routers/public.py` | Публічні маршрути альбому та сторінка галереї |
| `app/services/validation.py` | Перевірка типу за вмістом, розширення та імені |
| `app/services/images.py` | Обробка зображень, оптимізована копія й мініатюра |
| `app/services/storage.py` | Безпечне збереження файлів на диску |
| `app/services/archive.py` | Побудова ZIP-архівів |
| `app/services/trash.py` | Остаточне видалення прострочених файлів кошика |
| `app/web/index.html`, `style.css`, `app.js` | Вебінтерфейс користувача |
| `app/web/share.html`, `share.css`, `share.js` | Публічна галерея альбому |
| `tests/` | Автоматичні тести pytest |
| `scripts/demo.py` | Консольна демонстрація повного сценарію |
| `docs/` | Діаграми (`docs/images`), додатки до роботи, подяки за фото |

---

## ▶️ Як запустити проєкт "з нуля"

### 1. Встановлення інструментів

- Python 3.11 або новіший
- Git

### 2. Клонування репозиторію

```bash
git clone https://github.com/conlusive/FileSysUpload.git
cd FileSysUpload
```

### 3. Встановлення залежностей

```bash
python -m venv .venv
source .venv/bin/activate        # Windows: .venv\Scripts\activate
pip install -r requirements.txt
```

### 4. Створення `.env` файлу

Приклад лежить у `.env.example`, його треба скопіювати в `.env` (`cp .env.example .env`). Без `.env` працюють
значення за замовчуванням. Виняток — `SECRET_KEY`: якщо його не задано, сервер щоразу генерує випадковий ключ,
тому після перезапуску треба входити знову.

```
SECRET_KEY=довгий-випадковий-рядок-не-менше-32-символів
ACCESS_TOKEN_EXPIRE_MINUTES=60
DATABASE_URL=sqlite:///./data/app.db
STORAGE_DIR=./data/storage
MAX_UPLOAD_MB=10
MAX_IMAGE_PIXELS=40000000
OPTIMIZED_MAX_SIDE=1600
THUMBNAIL_MAX_SIDE=256
JPEG_QUALITY=85
TRASH_RETENTION_DAYS=30
```

### 5. Запуск

```bash
uvicorn app.asgi:app --reload --env-file .env
```

Сам застосунок читає лише змінні середовища, тому файл `.env` передається параметром `--env-file`.

Вебінтерфейс: <http://127.0.0.1:8000/app/>, документація API: <http://127.0.0.1:8000/docs>.
Тести: `pip install -r requirements-dev.txt`, потім `pytest --cov=app`.

---

## 🔌 API приклади

### 🔐 Авторизація

**POST /auth/register**

```json
{
  "username": "student",
  "password": "Str0ngPass!2026"
}
```

**Response:**

```json
{
  "id": 1,
  "username": "student",
  "created_at": "2026-12-12T22:13:15.058785Z"
}
```

**POST /auth/login** (дані форми: `username`, `password`)

**Response:**

```json
{
  "access_token": "jwt_token_here",
  "token_type": "bearer",
  "expires_in": 3600
}
```

Далі токен передається в заголовку `Authorization: Bearer <токен>`.

---

### 📋 Файли

**POST /files** (`multipart/form-data`, поле `file`)

```bash
curl -H "Authorization: Bearer $TOKEN" -F "file=@photo.jpg" http://127.0.0.1:8000/files
```

**Response:**

```json
{
  "id": "d65cf3639485452f9fe4ffe5244124d3",
  "original_name": "photo.jpg",
  "content_type": "image/jpeg",
  "kind": "image",
  "size_bytes": 8229,
  "sha256": "46bc44872d9d5a12761058449cc972f6e4e75073d11cee291ec7f2e93e33cd5a",
  "width": 800,
  "height": 600,
  "optimized_size": 3379,
  "thumbnail_size": 813,
  "favorite": false,
  "deleted_at": null,
  "created_at": "2026-12-12T22:13:15.342821Z",
  "download_url": "/files/d65cf3639485452f9fe4ffe5244124d3/download",
  "thumbnail_url": "/files/d65cf3639485452f9fe4ffe5244124d3/download?variant=thumbnail"
}
```

**GET /files**

Отримати список файлів (параметри `limit`, `offset`, `kind`, `q`, `favorite`, `trashed`).

**GET /files/{id}/download?variant=original|optimized|thumbnail**

Скачати файл, його оптимізовану копію або мініатюру.

**PATCH /files/{id}**

```json
{
  "favorite": true
}
```

**POST /files/bulk**

```json
{
  "action": "trash",
  "ids": ["d65cf3639485452f9fe4ffe5244124d3"]
}
```

Дії: `trash`, `restore`, `delete`, `favorite`, `unfavorite`, до 100 файлів за запит.

**DELETE /files/{id}**

Остаточне видалення файлу.

**GET /files/stats**

Кількість файлів, зайнятий обсяг, заощаджені байти, кошик.

---

### 🖼️ Альбоми

**POST /albums**

```json
{
  "title": "Подорож у гори",
  "file_ids": ["d65cf3639485452f9fe4ffe5244124d3"],
  "expires_in": 604800
}
```

**Response:**

```json
{
  "id": 1,
  "title": "Подорож у гори",
  "url": "/s/_9KUW39Ngp9lcRRm2mNsAPbt",
  "created_at": "2026-12-12T22:13:15.364909Z",
  "expires_at": "2026-12-19T22:13:15.364909Z",
  "expired": false,
  "file_count": 1,
  "cover_ids": ["d65cf3639485452f9fe4ffe5244124d3"]
}
```

**GET /albums**

Альбоми поточного користувача.

**DELETE /albums/{id}**

Скасувати посилання на альбом.

**GET /s/{токен}**, **GET /public/albums/{токен}**, **GET /public/albums/{токен}/archive**

Публічна галерея, вміст альбому та ZIP-архів. Входити не потрібно, а невірне, скасоване чи прострочене посилання
завжди дає однакову відповідь 404.

---

## 🖱️ Інструкція для користувача

1. **Сторінка входу** (`/app/`):
   - 🔐 `Вхід` — авторизація існуючого користувача
   - 📝 `Реєстрація` — створення нового профілю

2. **Після входу**:
   - 📤 Кнопка `Завантажити` відкриває вибір файлів (їх також можна перетягнути на сторінку)
   - 🗂️ Розділи `Усі файли`, `Вибране`, `Альбоми` та `Кошик` перемикаються у верхній смузі
   - 🔎 Поле `Пошук` і фільтри `Усі`, `Зображення`, `Документи` допомагають знайти файл
   - ℹ️ Клік на файлі відкриває панель з оригіналом, оптимізованою копією, мініатюрою та кнопками `У вибране`,
     `Створити альбом`, `Видалити`

3. **Масові дії**:
   - ☑️ Кружечок у кутку фото позначає файл, внизу з'являється панель
   - 🗂️ `Альбом` — створює одне посилання на вибрані фото
   - 📦 `ZIP` — завантажує вибрані файли архівом
   - ⭐ `У вибране` та 🗑️ `У кошик` — застосовуються до всіх позначених файлів

4. **Альбоми і кошик**:
   - 🔗 `Копіювати`, `Відкрити`, `Скасувати посилання` — керування посиланням на альбом
   - ♻️ `Відновити` повертає файл із кошика, `Видалити назавжди` стирає його

5. **Публічна галерея** (за посиланням, без входу):
   - 🖼️ Клік на фото — перегляд на весь екран, стрілки на клавіатурі перемикають знімки
   - 📦 `Завантажити все` — архів ZIP усього альбому

6. **Інші функції**:
   - 🚪 `Вийти` — завершує сесію користувача

---

## 📷 Приклади / скриншоти

- Сторінка входу — `screenshots/ui-login.jpg`
- Головний екран зі списком файлів — `screenshots/ui-list.jpg`
- Вибір кількох фото та панель дій — `screenshots/ui-selection.jpg`
- Діалог створення альбому — `screenshots/ui-album-dialog.jpg`
- Панель файлу — `screenshots/ui-panel.jpg`
- Альбоми, вибране, кошик — `screenshots/ui-albums.jpg`, `ui-favorites.jpg`, `ui-trash.jpg`
- Публічна галерея та перегляд на весь екран — `screenshots/ui-public-album.jpg`, `ui-public-lightbox.jpg`
- Вузький екран — `screenshots/ui-mobile.jpg`, `ui-public-mobile.jpg`
- Swagger UI — `screenshots/swagger-overview.png`, `swagger-upload.png`
- Звіт покриття тестами — `screenshots/coverage-report.png`

Зображення додано в папку [`screenshots/`](screenshots/). Фотографії на знімках з Unsplash, авторів наведено
в [`docs/PHOTO-CREDITS.md`](docs/PHOTO-CREDITS.md).

---

## 🧪 Проблеми і рішення

| Проблема | Рішення |
|---|---|
| 401 Unauthorized | Токен відсутній або прострочений (живе 60 хвилин). Увійти знову |
| 413 Payload Too Large | Файл більший за `MAX_UPLOAD_MB` (10 МБ). Зменшити файл або збільшити ліміт у `.env` |
| 415 Unsupported Media Type | Вміст не JPEG, PNG, GIF, WebP чи PDF або не збігається з розширенням |
| 422 Unprocessable Entity | Зображення пошкоджене або завелике за кількістю пікселів (`MAX_IMAGE_PIXELS`) |
| 404 для власного файлу | Файл у кошику. Перевірити розділ `Кошик` |
| Посилання на альбом дає 404 | Строк дії минув або посилання скасовано. Створити нове |
| Токен не діє після перезапуску | Змінився `SECRET_KEY`. Задати постійне значення в `.env` |
| `ModuleNotFoundError` | Не активовано віртуальне середовище або не встановлено залежності |

---

## 🧾 Використані джерела / література

- FastAPI, офіційна документація: <https://fastapi.tiangolo.com/>
- SQLAlchemy 2.1, документація: <https://docs.sqlalchemy.org/en/21/>
- Pillow, документація: <https://pillow.readthedocs.io/>
- Starlette: <https://starlette.dev/>
- RFC 7519, JSON Web Token: <https://www.rfc-editor.org/rfc/rfc7519>
- RFC 7914, scrypt: <https://www.rfc-editor.org/rfc/rfc7914>
- OWASP, File Upload Cheat Sheet: <https://cheatsheetseries.owasp.org/cheatsheets/File_Upload_Cheat_Sheet.html>
- Повний список із 20 джерел наведено в пояснювальній записці до курсової роботи

---

## Screenshots

![Головний екран](screenshots/ui-list.jpg)

![Вибір кількох фото](screenshots/ui-selection.jpg)

![Діалог альбому](screenshots/ui-album-dialog.jpg)

![Публічна галерея](screenshots/ui-public-album.jpg)

![Панель файлу](screenshots/ui-panel.jpg)

![Swagger UI](screenshots/swagger-overview.png)
