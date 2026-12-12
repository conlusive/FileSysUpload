// Клієнт файлового сховища: працює з тим самим REST API, що описаний у /docs.
// Дані користувача вставляються в DOM лише через textContent, щоб назва файлу не могла стати розміткою.
"use strict";

const PAGE_SIZE = 24;
const TOKEN_KEY = "fsu.token";
const LAYOUT_KEY = "fsu.layout";
const ACCEPTED = new Set(["image/jpeg", "image/png", "image/gif", "image/webp", "application/pdf"]);
const TYPE_LABELS = {
  "image/jpeg": "JPEG", "image/png": "PNG", "image/gif": "GIF",
  "image/webp": "WebP", "application/pdf": "PDF",
};
const VIEW_TITLES = { files: "Усі файли", favorites: "Вибране", albums: "Альбоми", trash: "Кошик" };

const state = {
  token: sessionStorage.getItem(TOKEN_KEY),
  mode: "login",
  maxBytes: null,
  retentionDays: 30,
  view: "files",
  kind: "",
  query: "",
  layout: localStorage.getItem(LAYOUT_KEY) === "list" ? "list" : "grid",
  offset: 0,
  total: 0,
  items: [],
  selection: new Set(),   // id вибраних файлів (прапорці на плитках)
  selectedId: null,       // файл, відкритий у бічній панелі
  thumbs: new Map(),      // id -> object URL мініатюри
  previewUrl: null,
  listRequest: 0,         // номер останнього запиту списку, щоб ігнорувати застарілі відповіді
  uploads: new Set(),     // XHR завантажень, що ще тривають; скасовуються при виході
  returnFocus: null,      // елемент, на який повертається фокус після закриття панелі
  albumFileIds: [],       // файли, з яких створюється альбом
  coverUrls: [],          // object URL обкладинок альбомів
};

const $ = (id) => document.getElementById(id);

// ---------- Форматування й допоміжні функції ----------

const numberFmt = new Intl.NumberFormat("uk-UA", { maximumFractionDigits: 1 });
const dateFmt = new Intl.DateTimeFormat("uk-UA", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
const untilFmt = new Intl.DateTimeFormat("uk-UA", { day: "numeric", month: "long", year: "numeric", hour: "2-digit", minute: "2-digit" });

function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} Б`;
  const units = ["КБ", "МБ", "ГБ"];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) { value /= 1024; unit += 1; }
  return `${numberFmt.format(value)} ${units[unit]}`;
}

function plural(n, one, few, many) {
  const mod10 = n % 10, mod100 = n % 100;
  if (mod10 === 1 && mod100 !== 11) return one;
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return few;
  return many;
}
const filesWord = (n) => plural(n, "файл", "файли", "файлів");

function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (key === "class") node.className = value;
    else if (key === "text") node.textContent = value;
    else if (key.startsWith("on")) node.addEventListener(key.slice(2), value);
    else node.setAttribute(key, value);
  }
  node.append(...children.filter(Boolean));
  return node;
}

function icon(name) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("aria-hidden", "true");
  const use = document.createElementNS("http://www.w3.org/2000/svg", "use");
  use.setAttribute("href", `#i-${name}`);
  svg.append(use);
  return svg;
}

let toastTimer;
function toast(message, action) {
  const box = $("toast");
  box.replaceChildren(message);
  if (action) box.append(el("button", { type: "button", text: action.label, onclick: () => { box.hidden = true; action.run(); } }));
  box.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { box.hidden = true; }, action ? 6500 : 3500);
}

async function copyText(text, input) {
  try { await navigator.clipboard.writeText(text); toast("Скопійовано."); }
  catch { if (input) input.select(); toast("Виділено текст, скопіюйте його вручну."); }
}

// ---------- Робота з API ----------

class ApiError extends Error {
  constructor(status, detail) {
    super(typeof detail === "string" ? detail : `HTTP ${status}`);
    this.status = status;
    this.detail = detail;
  }
}

async function api(path, options = {}) {
  const headers = new Headers(options.headers || {});
  if (state.token) headers.set("Authorization", `Bearer ${state.token}`);
  const response = await fetch(path, { ...options, headers });
  if (response.status === 401 && state.token) {
    signOut("Сесія завершилась. Увійдіть знову.");
    throw new ApiError(401, "unauthorized");
  }
  if (!response.ok) {
    let detail = null;
    try { detail = (await response.json()).detail; } catch { /* тіло без JSON */ }
    throw new ApiError(response.status, detail);
  }
  return response;
}

const postJson = (path, body) => api(path, {
  method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
});

const isUnauthorized = (error) => error instanceof ApiError && error.status === 401;

// Повідомлення для людини за кодом відповіді сервера.
function uploadErrorText(status, detail) {
  switch (status) {
    case 400: return "Файл порожній.";
    case 413: return state.maxBytes ? `Файл більший за ${formatBytes(state.maxBytes)}.` : "Файл завеликий.";
    case 415: return "Тип не підтримується або вміст не збігається з розширенням.";
    case 422: return typeof detail === "string" && detail.includes("too large")
      ? "Зображення має завелику роздільність."
      : "Файл пошкоджено, його не вдалося прочитати.";
    case 0: return "Немає зв'язку з сервером.";
    default: return `Помилка сервера (${status}).`;
  }
}

// ---------- Вхід і реєстрація ----------

function setMode(mode) {
  state.mode = mode;
  const isLogin = mode === "login";
  $("tab-login").setAttribute("aria-pressed", String(isLogin));
  $("tab-register").setAttribute("aria-pressed", String(!isLogin));
  $("auth-submit").textContent = isLogin ? "Увійти" : "Створити обліковий запис";
  $("password").autocomplete = isLogin ? "current-password" : "new-password";
  $("username-hint").hidden = isLogin;
  $("password-hint").hidden = isLogin;
  showAuthError(null);
}

function showAuthError(message) {
  $("auth-error").textContent = message || "";
  $("auth-error").hidden = !message;
}

async function login(username, password) {
  const body = new URLSearchParams({ username, password });
  const response = await api("/auth/login", { method: "POST", body });
  const data = await response.json();
  state.token = data.access_token;
  sessionStorage.setItem(TOKEN_KEY, state.token);
}

async function onAuthSubmit(event) {
  event.preventDefault();
  const username = $("username").value.trim();
  const password = $("password").value;
  if (!username || !password) { showAuthError("Заповніть логін і пароль."); return; }

  const submit = $("auth-submit");
  submit.disabled = true;
  showAuthError(null);
  try {
    if (state.mode === "register") await postJson("/auth/register", { username, password });
    await login(username, password);
    $("password").value = "";
    await enterApp();
  } catch (error) {
    if (!(error instanceof ApiError)) showAuthError("Немає зв'язку з сервером.");
    else if (error.status === 401) showAuthError("Неправильний логін або пароль.");
    else if (error.status === 409) showAuthError("Такий логін уже зайнято.");
    else if (error.status === 422) showAuthError("Логін: 3–32 латинські літери, цифри, «_», «.», «-». Пароль: від 8 символів.");
    else showAuthError(`Помилка сервера (${error.status}).`);
  } finally {
    submit.disabled = false;
  }
}

function showAuth(message) {
  $("app-view").hidden = true;
  $("auth-view").hidden = false;
  setMode("login");
  if (message) showAuthError(message);
  $("username").focus();
}

function signOut(message) {
  state.token = null;
  sessionStorage.removeItem(TOKEN_KEY);
  // Відповіді на запити, надіслані до виходу, не мають потрапити в інтерфейс.
  state.listRequest += 1;
  for (const xhr of state.uploads) xhr.abort();
  state.uploads.clear();
  $("queue").replaceChildren();
  closePanel();
  closeAlbumDialog();
  clearSelection();
  releaseThumbs(new Set());
  releaseCovers();
  showAuth(message);
}

async function enterApp() {
  const me = await (await api("/auth/me")).json();
  $("user-name").textContent = me.username;
  $("auth-view").hidden = true;
  $("app-view").hidden = false;
  state.offset = 0;
  applyLayout();
  await switchView(state.view, true);
}

// ---------- Розділи, статистика ----------

async function switchView(view, force = false) {
  if (view === state.view && !force) return;
  state.view = view;
  state.offset = 0;
  clearSelection();
  closePanel();
  for (const button of $("nav").querySelectorAll("button")) {
    if (button.dataset.view === view) button.setAttribute("aria-current", "page");
    else button.removeAttribute("aria-current");
  }
  $("view-title").textContent = VIEW_TITLES[view];
  const isAlbums = view === "albums";
  $("files-view").hidden = isAlbums;
  $("albums-view").hidden = !isAlbums;
  $("head-tools").hidden = isAlbums;
  $("kind").hidden = false;
  $("trash-note").hidden = view !== "trash";
  $("trash-note").textContent = `Файли з кошика видаляються назавжди через ${state.retentionDays} ${plural(state.retentionDays, "день", "дні", "днів")}. Їх можна відновити.`;
  await Promise.all([isAlbums ? loadAlbums() : loadList(), loadStats()]);
}

async function loadStats() {
  try {
    const stats = await (await api("/files/stats")).json();
    $("stat-files").textContent = String(stats.files_total);
    $("stat-size").textContent = formatBytes(stats.size_total);
    $("stat-saved").textContent = formatBytes(stats.saved_bytes);
    $("count-files").textContent = stats.files_total || "";
    $("count-favorites").textContent = stats.favorites || "";
    $("count-trash").textContent = stats.trashed_files || "";
    $("stats").hidden = false;
  } catch { /* статистика не обов'язкова, тому без повідомлення про помилку */ }
}

// ---------- Список файлів ----------

function applyLayout() {
  const grid = state.layout === "grid";
  $("grid").hidden = !grid;
  $("list-wrap").hidden = grid;
  for (const button of $("layout").querySelectorAll("button")) {
    button.setAttribute("aria-pressed", String(button.dataset.layout === state.layout));
  }
  if (grid) layoutGrid(true);
}

// Ряди однакової висоти, як у галереях фото: ширина плитки пропорційна кадру, ряд розтягується на всю ширину.
const GAP = 6;
let gridWidth = 0;

function ratioOf(item) {
  if (item.kind === "document" || !item.width || !item.height) return 0.8;
  return Math.min(2.4, Math.max(0.55, item.width / item.height));
}

function layoutGrid(force = false) {
  const grid = $("grid");
  if (grid.hidden) return;
  const width = Math.floor(grid.clientWidth);
  if (!width || (!force && width === gridWidth)) return;
  gridWidth = width;
  const target = width < 560 ? 130 : 190;
  const cards = [...grid.querySelectorAll(".card")];
  let row = [];
  let sum = 0;
  const flush = (last) => {
    let height = (width - GAP * (row.length - 1)) / sum;
    if (last && height > target * 1.3) height = target;     // неповний останній ряд не розтягуємо
    let used = 0;
    row.forEach((entry, i) => {
      // Останній у ряду забирає залишок від округлення, щоб правий край був рівним.
      const w = !last && i === row.length - 1 ? width - used : Math.floor(entry.ratio * height);
      used += w + GAP;
      entry.card.style.width = `${w}px`;
      entry.card.style.height = `${Math.round(height)}px`;
    });
    row = []; sum = 0;
  };
  for (const card of cards) {
    const ratio = Number(card.dataset.ratio) || 1;
    row.push({ card, ratio });
    sum += ratio;
    if ((width - GAP * (row.length - 1)) / sum <= target) flush(false);
  }
  if (row.length) flush(true);
}

function renderSkeleton() {
  $("rows").replaceChildren();
  const grid = $("grid");
  grid.replaceChildren(...Array.from({ length: 8 }, () => el("li", { class: "skeleton", "aria-hidden": "true" })));
  $("empty").hidden = true;
}

async function loadList() {
  const requestId = ++state.listRequest;
  renderSkeleton();
  $("list-error").hidden = true;
  const params = new URLSearchParams({ limit: PAGE_SIZE, offset: state.offset });
  if (state.kind) params.set("kind", state.kind);
  if (state.query) params.set("q", state.query);
  if (state.view === "favorites") params.set("favorite", "true");
  if (state.view === "trash") params.set("trashed", "true");
  try {
    const data = await (await api(`/files?${params}`)).json();
    if (requestId !== state.listRequest) return;
    // Забрали останній файл на сторінці: переходимо на попередню.
    if (data.items.length === 0 && data.total > 0 && state.offset > 0) {
      state.offset = Math.max(0, state.offset - PAGE_SIZE);
      return loadList();
    }
    state.items = data.items;
    state.total = data.total;
    renderList();
  } catch (error) {
    if (requestId !== state.listRequest || isUnauthorized(error)) return;
    $("rows").replaceChildren();
    $("grid").replaceChildren();
    $("list-error").textContent = "Не вдалося отримати список файлів. Оновіть сторінку.";
    $("list-error").hidden = false;
  }
}

function thumbImg(item, className) {
  if (item.kind === "document") return el("div", { class: className === "thumb" ? "thumb thumb-doc" : "card-doc", text: "PDF", "aria-hidden": "true" });
  const img = el("img", { class: className === "thumb" ? "thumb" : "", alt: "", loading: "lazy" });
  const cached = state.thumbs.get(item.id);
  if (cached) img.src = cached;
  else if (item.thumbnail_url) {
    fetchBlobUrl(item.thumbnail_url).then((url) => {
      // Поки мініатюра вантажилась, список могли перемалювати або користувач вийшов.
      if (state.thumbs.has(item.id) || !state.items.some((i) => i.id === item.id)) {
        URL.revokeObjectURL(url);
        if (state.thumbs.has(item.id)) img.src = state.thumbs.get(item.id);
        return;
      }
      state.thumbs.set(item.id, url);
      img.src = url;
    }).catch(() => { /* без мініатюри елемент лишається робочим */ });
  }
  return img;
}

function checkbox(className, item) {
  const selected = state.selection.has(item.id);
  const box = el("button", { type: "button", class: className, role: "checkbox", "aria-checked": String(selected), "aria-label": `Вибрати ${item.original_name}` });
  box.append(icon("check"));
  box.addEventListener("click", (event) => { event.stopPropagation(); toggleSelect(item.id); });
  return box;
}

function starButton(className, item) {
  const star = el("button", { type: "button", class: className, "aria-pressed": String(item.favorite),
    "aria-label": item.favorite ? `Прибрати ${item.original_name} із вибраного` : `Додати ${item.original_name} до вибраного` });
  star.append(icon("star"));
  star.addEventListener("click", (event) => { event.stopPropagation(); toggleFavorite(item); });
  return star;
}

function subline(item) {
  const parts = [formatBytes(item.size_bytes)];
  if (item.width) parts.push(`${item.width} × ${item.height}`);
  return parts.join(" · ");
}

function renderList() {
  const rows = $("rows");
  const grid = $("grid");
  rows.replaceChildren();
  grid.replaceChildren();
  releaseThumbs(new Set(state.items.map((item) => item.id)));
  const inTrash = state.view === "trash";

  for (const item of state.items) {
    const open = () => openPanel(item.id);
    const selected = state.selection.has(item.id);

    const card = el("li", { class: item.kind === "document" ? "card is-doc" : "card", "data-id": item.id });
    card.dataset.ratio = String(ratioOf(item));
    card.classList.toggle("is-selected", selected);
    card.append(
      el("button", { type: "button", class: "card-open", "aria-label": `Відкрити ${item.original_name}`, onclick: open },
        el("div", { class: "card-thumb" }, thumbImg(item, "card")),
        el("div", { class: "card-meta" },
          el("span", { class: "card-name", text: item.original_name, title: item.original_name }),
          el("span", { class: "card-sub", text: subline(item) }))),
      checkbox("card-check", item),
    );
    if (!inTrash) card.append(starButton("card-star", item));
    grid.append(card);

    const tr = el("tr", { "data-id": item.id, onclick: open });
    tr.classList.toggle("is-selected", selected || item.id === state.selectedId);
    tr.append(
      el("td", {}, checkbox("row-check", item)),
      el("td", {}, thumbImg(item, "thumb")),
      el("td", { class: "name-cell" },
        el("button", { type: "button", text: item.original_name, title: item.original_name, onclick: (e) => { e.stopPropagation(); open(); } })),
      el("td", { class: "col-type", text: TYPE_LABELS[item.content_type] || item.content_type }),
      el("td", { class: "col-num", text: formatBytes(item.size_bytes) }),
      el("td", { class: "col-num col-dims", text: item.width ? `${item.width} × ${item.height}` : "" }),
      el("td", { class: "col-date", text: dateFmt.format(new Date(item.created_at)) }),
      el("td", {}, inTrash ? null : starButton("row-star", item)),
    );
    rows.append(tr);
  }

  const filtered = Boolean(state.query || state.kind);
  const empty = $("empty");
  empty.hidden = state.items.length > 0;
  if (!state.items.length) {
    const [title, hint] = filtered ? ["Нічого не знайдено", "Змініть запит або тип файлів."]
      : state.view === "favorites" ? ["У вибраному поки порожньо", "Позначте файл зірочкою, і він з’явиться тут."]
      : state.view === "trash" ? ["Кошик порожній", "Видалені файли зберігаються тут, поки їх не відновлять."]
      : ["Тут поки порожньо", "Перетягніть зображення або PDF у вікно чи натисніть «Завантажити»."];
    empty.replaceChildren(el("p", {}, el("strong", { text: title }), hint));
  }

  $("count").textContent = state.total ? `${state.total} ${filesWord(state.total)}` : "";
  const pages = Math.ceil(state.total / PAGE_SIZE);
  $("pager").hidden = pages <= 1;
  const from = state.offset + 1;
  const to = Math.min(state.offset + PAGE_SIZE, state.total);
  $("page-info").textContent = `${from}–${to} з ${state.total}`;
  $("prev").disabled = state.offset === 0;
  $("next").disabled = to >= state.total;
  layoutGrid(true);
  updateSelectionBar();
}

function releaseThumbs(keep) {
  for (const [id, url] of state.thumbs) {
    if (!keep.has(id)) { URL.revokeObjectURL(url); state.thumbs.delete(id); }
  }
}

async function fetchBlobUrl(path) {
  const response = await api(path);
  return URL.createObjectURL(await response.blob());
}

let searchTimer;
function onSearch(event) {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => {
    state.query = event.target.value.trim();
    state.offset = 0;
    if (state.view === "albums") switchView("files");
    else loadList();
  }, 250);
}

function onKind(event) {
  const button = event.target.closest("button[data-kind]");
  if (!button) return;
  state.kind = button.dataset.kind;
  for (const b of $("kind").querySelectorAll("button")) b.setAttribute("aria-pressed", String(b === button));
  state.offset = 0;
  loadList();
}

function onLayout(event) {
  const button = event.target.closest("button[data-layout]");
  if (!button) return;
  state.layout = button.dataset.layout;
  localStorage.setItem(LAYOUT_KEY, state.layout);
  applyLayout();
}

// ---------- Вибір файлів і масові дії ----------

function toggleSelect(id) {
  if (state.selection.has(id)) state.selection.delete(id);
  else state.selection.add(id);
  for (const node of document.querySelectorAll(`[data-id="${id}"]`)) {
    const on = state.selection.has(id);
    node.classList.toggle("is-selected", on);
    const box = node.querySelector("[role=checkbox]");
    if (box) box.setAttribute("aria-checked", String(on));
  }
  updateSelectionBar();
}

function clearSelection() {
  state.selection.clear();
  for (const node of document.querySelectorAll(".is-selected")) node.classList.remove("is-selected");
  for (const box of document.querySelectorAll("[role=checkbox]")) box.setAttribute("aria-checked", "false");
  updateSelectionBar();
}

function updateSelectionBar() {
  const n = state.selection.size;
  const inTrash = state.view === "trash";
  $("selection").hidden = n === 0;
  document.querySelector(".content").classList.toggle("selecting", n > 0);
  $("sel-count").textContent = `Вибрано: ${n}`;
  for (const id of ["sel-album", "sel-zip", "sel-fav", "sel-trash"]) $(id).hidden = inTrash;
  for (const id of ["sel-restore", "sel-delete"]) $(id).hidden = !inTrash;
  $("sel-fav").lastChild.textContent = state.view === "favorites" ? "Прибрати з вибраного" : "У вибране";
}

async function bulk(action, ids, message, undo) {
  try {
    const result = await (await postJson("/files/bulk", { action, ids })).json();
    clearSelection();
    closePanel();
    toast(message(result.affected), undo && { label: "Скасувати", run: () => bulk(undo, ids, () => "Відновлено.") });
    await Promise.all([loadList(), loadStats()]);
  } catch (error) {
    if (!isUnauthorized(error)) toast("Не вдалося виконати дію.");
  }
}

const selectedIds = () => [...state.selection];

async function downloadZip(ids) {
  try {
    const response = await postJson("/files/archive", { ids });
    saveBlob(await response.blob(), "files.zip");
  } catch (error) {
    if (!isUnauthorized(error)) toast("Не вдалося підготувати архів.");
  }
}

function saveBlob(blob, name) {
  const url = URL.createObjectURL(blob);
  const link = el("a", { href: url, download: name });
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function toggleFavorite(item) {
  try {
    const updated = await (await api(`/files/${item.id}`, {
      method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ favorite: !item.favorite }),
    })).json();
    item.favorite = updated.favorite;
    if (state.view === "favorites" && !item.favorite) { closePanel(); await loadList(); }
    else {
      for (const node of document.querySelectorAll(`[data-id="${item.id}"] [aria-pressed][class*="star"]`)) {
        node.setAttribute("aria-pressed", String(item.favorite));
        node.setAttribute("aria-label", item.favorite ? `Прибрати ${item.original_name} із вибраного` : `Додати ${item.original_name} до вибраного`);
      }
      if (state.selectedId === item.id) renderFavButton(item);
    }
    loadStats();
  } catch (error) {
    if (!isUnauthorized(error)) toast("Не вдалося змінити вибране.");
  }
}

// ---------- Завантаження ----------

function addFiles(fileList) {
  for (const file of fileList) uploadFile(file);
}

function uploadFile(file) {
  const state_ = el("span", { class: "job-state", text: "Очікує" });
  const bar = el("span");
  const close = el("button", { type: "button", class: "btn btn-icon", "aria-label": `Прибрати ${file.name} з черги`, hidden: "" }, icon("close"));
  const progress = el("div", { class: "job-bar", role: "progressbar", "aria-label": `Завантаження ${file.name}`,
    "aria-valuemin": "0", "aria-valuemax": "100", "aria-valuenow": "0" }, bar);
  const job = el("li", { class: "job" },
    el("span", { class: "job-name", text: file.name, title: file.name }),
    state_, close, progress);
  close.addEventListener("click", () => job.remove());
  $("queue").append(job);

  // Скрінрідер чує лише підсумок, а не кожен відсоток прогресу.
  const announce = (message) => { $("upload-status").textContent = `${file.name}: ${message}`; };
  const fail = (message) => {
    job.classList.add("is-error");
    state_.textContent = message;
    close.hidden = false;
    announce(message);
  };

  // Попередня перевірка лише економить трафік; остаточно файл перевіряє сервер.
  if (state.maxBytes && file.size > state.maxBytes) { fail(uploadErrorText(413)); return; }
  if (file.type && !ACCEPTED.has(file.type)) { fail(uploadErrorText(415)); return; }

  const form = new FormData();
  form.append("file", file);
  const xhr = new XMLHttpRequest();
  xhr.open("POST", "/files");
  xhr.setRequestHeader("Authorization", `Bearer ${state.token}`);
  xhr.upload.addEventListener("progress", (e) => {
    if (!e.lengthComputable) return;
    const percent = Math.round((e.loaded / e.total) * 100);
    bar.style.width = `${percent}%`;
    progress.setAttribute("aria-valuenow", String(percent));
    state_.textContent = percent < 100 ? `${percent} %` : "Обробка на сервері";
  });
  xhr.addEventListener("loadend", () => state.uploads.delete(xhr));
  xhr.addEventListener("load", () => {
    if (xhr.status === 201) {
      const saved = JSON.parse(xhr.responseText);
      job.classList.add("is-done");
      state_.textContent = saved.optimized_size
        ? `Збережено, копія ${formatBytes(saved.optimized_size)}`
        : `Збережено, ${formatBytes(saved.size_bytes)}`;
      announce(state_.textContent);
      setTimeout(() => job.remove(), 5000);
      if (state.view === "files" || state.view === "favorites" || state.view === "trash") {
        state.offset = 0;
        if (state.view !== "files") { switchView("files"); return; }
        loadList();
      } else switchView("files");
      loadStats();
      return;
    }
    if (xhr.status === 401) { signOut("Сесія завершилась. Увійдіть знову."); return; }
    let detail = null;
    try { detail = JSON.parse(xhr.responseText).detail; } catch { /* тіло без JSON */ }
    fail(uploadErrorText(xhr.status, detail));
  });
  // Сервер, що відхиляє завеликий файл посеред передачі, браузер бачить як розірване з'єднання.
  xhr.addEventListener("error", () => fail(state.maxBytes
    ? uploadErrorText(0)
    : "З'єднання перервано. Можливо, файл завеликий."));
  state_.textContent = "0 %";
  state.uploads.add(xhr);
  xhr.send(form);
}

function setupDropzone() {
  const zone = $("dropzone");
  let depth = 0;
  // Перетягування приймаємо по всьому вікну, щоб файл не відкрився у браузері замість завантаження.
  window.addEventListener("dragenter", (e) => {
    if (!e.dataTransfer?.types.includes("Files")) return;
    depth += 1;
    if (!$("app-view").hidden) zone.hidden = false;
  });
  window.addEventListener("dragleave", () => {
    depth = Math.max(0, depth - 1);
    if (!depth) zone.hidden = true;
  });
  window.addEventListener("dragover", (e) => e.preventDefault());
  window.addEventListener("drop", (e) => {
    e.preventDefault();
    depth = 0;
    zone.hidden = true;
    if (!$("app-view").hidden && e.dataTransfer?.files.length) addFiles(e.dataTransfer.files);
  });
  $("upload-btn").addEventListener("click", () => $("file-input").click());
  $("file-input").addEventListener("change", (e) => {
    addFiles(e.target.files);
    e.target.value = "";
  });
}

// ---------- Панель деталей ----------

function currentItem() { return state.items.find((i) => i.id === state.selectedId); }

function openPanel(id) {
  const item = state.items.find((i) => i.id === id);
  if (!item) return;
  if ($("panel").hidden) state.returnFocus = document.activeElement;
  state.selectedId = id;
  for (const tr of $("rows").querySelectorAll("tr[data-id]")) tr.classList.toggle("is-selected", tr.dataset.id === id || state.selection.has(tr.dataset.id));

  const inTrash = state.view === "trash";
  $("panel-title").textContent = item.original_name;
  $("confirm").hidden = true;
  $("panel-actions").hidden = inTrash;
  $("delete").hidden = inTrash ? false : false;
  $("delete-label").textContent = inTrash ? "Видалити назавжди" : "У кошик";
  $("restore").hidden = !inTrash;
  renderFavButton(item);
  renderPreview(item);
  renderVariants(item);
  renderMeta(item);
  $("panel").hidden = false;
  $("panel-close").focus();
}

function renderFavButton(item) {
  const button = $("fav-toggle");
  button.setAttribute("aria-pressed", String(item.favorite));
  button.querySelector("span").textContent = item.favorite ? "У вибраному" : "У вибране";
}

function closePanel() {
  const wasOpen = !$("panel").hidden;
  $("panel").hidden = true;
  state.selectedId = null;
  if (state.previewUrl) { URL.revokeObjectURL(state.previewUrl); state.previewUrl = null; }
  for (const tr of $("rows").querySelectorAll("tr.is-selected")) {
    if (!state.selection.has(tr.dataset.id)) tr.classList.remove("is-selected");
  }
  // Фокус повертається туди, звідки відкрили панель; якщо елемента вже немає, на пошук.
  const target = state.returnFocus;
  state.returnFocus = null;
  if (wasOpen && !$("app-view").hidden) (target?.isConnected ? target : $("search")).focus();
}

function renderPreview(item) {
  const figure = $("preview");
  if (state.previewUrl) { URL.revokeObjectURL(state.previewUrl); state.previewUrl = null; }
  if (item.kind === "document") {
    figure.replaceChildren(el("div", { class: "doc-preview" },
      el("b", { text: "PDF" }), `Документ зберігається без змін, ${formatBytes(item.size_bytes)}.`));
    return;
  }
  figure.replaceChildren(el("div", { class: "doc-preview", text: "Завантаження перегляду" }));
  fetchBlobUrl(`/files/${item.id}/download?variant=optimized`).then((url) => {
    if (state.selectedId !== item.id) { URL.revokeObjectURL(url); return; }
    state.previewUrl = url;
    figure.replaceChildren(el("img", { src: url, alt: `Перегляд: ${item.original_name}` }));
  }).catch(() => {
    figure.replaceChildren(el("div", { class: "doc-preview", text: "Перегляд недоступний." }));
  });
}

function renderVariants(item) {
  const list = $("variants");
  list.replaceChildren();
  const variants = [
    { key: "original", label: "Оригінал", note: item.width ? `${item.width} × ${item.height}` : TYPE_LABELS[item.content_type], size: item.size_bytes },
  ];
  if (item.optimized_size) variants.push({ key: "optimized", label: "Оптимізована копія", size: item.optimized_size });
  if (item.thumbnail_size) variants.push({ key: "thumbnail", label: "Мініатюра", size: item.thumbnail_size });

  const largest = Math.max(...variants.map((v) => v.size));
  for (const v of variants) {
    const fill = el("span");
    fill.style.width = `${(v.size / largest) * 100}%`;
    list.append(el("li", { class: "variant" },
      el("span", { class: "variant-label", text: v.label }, v.note && el("small", { text: v.note })),
      el("span", { class: "variant-size", text: formatBytes(v.size) }),
      el("div", { class: "variant-bar", role: "img", "aria-label": `${v.label}: ${formatBytes(v.size)}` }, fill),
      el("button", { type: "button", class: "btn btn-quiet", text: "Завантажити", onclick: () => download(item, v.key) }),
    ));
  }

  const previous = $("variants-block").querySelector(".saving");
  if (previous) previous.remove();
  if (item.optimized_size && item.optimized_size < item.size_bytes) {
    const percent = Math.round((1 - item.optimized_size / item.size_bytes) * 100);
    $("variants-block").append(el("p", { class: "saving", text: `Оптимізована копія на ${percent} % менша за оригінал.` }));
  }
}

function renderMeta(item) {
  const rows = [
    ["Тип", `${TYPE_LABELS[item.content_type] || ""} (${item.content_type})`],
    ["Розмір", `${formatBytes(item.size_bytes)} (${item.size_bytes.toLocaleString("uk-UA")} байт)`],
    ["Додано", dateFmt.format(new Date(item.created_at))],
  ];
  if (item.deleted_at) rows.push(["У кошику з", dateFmt.format(new Date(item.deleted_at))]);
  rows.push(["Ідентифікатор", item.id]);
  const meta = $("meta");
  meta.replaceChildren();
  for (const [term, value] of rows) meta.append(el("dt", { text: term }), el("dd", { text: value }));
  const copy = el("button", { type: "button", class: "copy", text: "Копіювати", onclick: () => copyText(item.sha256) });
  meta.append(el("dt", { text: "SHA-256" }), el("dd", {}, el("span", { class: "hash", text: item.sha256 }), " ", copy));
}

async function download(item, variant) {
  try {
    const response = await api(`/files/${item.id}/download?variant=${variant}`);
    const blob = await response.blob();
    const disposition = response.headers.get("content-disposition") || "";
    const match = /filename\*=utf-8''([^;]+)/i.exec(disposition) || /filename="?([^";]+)"?/i.exec(disposition);
    saveBlob(blob, match ? decodeURIComponent(match[1]) : item.original_name);
  } catch (error) {
    if (!isUnauthorized(error)) toast("Не вдалося завантажити файл.");
  }
}

async function onPanelDelete() {
  const item = currentItem();
  if (!item) return;
  if (state.view === "trash") { $("delete").hidden = true; $("confirm").hidden = false; $("cancel-delete").focus(); return; }
  await bulk("trash", [item.id], () => "Файл у кошику.", "restore");
}

// ---------- Альбоми ----------

function openAlbumDialog(ids) {
  if (!ids.length) return;
  state.albumFileIds = ids;
  const n = ids.length;
  $("album-lead").textContent = `${n} ${filesWord(n)} для альбому. Будь-хто з посиланням зможе переглянути їх і завантажити без входу.`;
  const preview = $("album-preview");
  preview.replaceChildren();
  const known = ids.map((id) => state.items.find((i) => i.id === id)).filter(Boolean);
  for (const item of known.slice(0, 5)) {
    const url = state.thumbs.get(item.id);
    preview.append(url ? el("img", { class: "thumb", src: url, alt: "" }) : el("div", { class: "thumb thumb-doc", text: item.kind === "document" ? "PDF" : "" }));
  }
  if (n > 5) preview.append(el("div", { class: "more", text: `+${n - 5}` }));
  $("album-title").value = `Альбом від ${new Intl.DateTimeFormat("uk-UA", { day: "numeric", month: "long" }).format(new Date())}`;
  $("album-fields").hidden = false;
  $("album-result").hidden = true;
  $("album-error").hidden = true;
  $("album-create").hidden = false;
  $("album-create").disabled = false;
  $("album-open").hidden = true;
  $("album-cancel").textContent = "Скасувати";
  $("album-dialog").showModal();
  $("album-title").select();
}

function closeAlbumDialog() {
  const dialog = $("album-dialog");
  if (dialog.open) dialog.close();
}

async function createAlbum(event) {
  event.preventDefault();
  const title = $("album-title").value.trim();
  if (!title) { $("album-error").textContent = "Введіть назву альбому."; $("album-error").hidden = false; return; }
  const button = $("album-create");
  button.disabled = true;
  try {
    const album = await (await postJson("/albums", {
      title, file_ids: state.albumFileIds, expires_in: Number($("album-ttl").value),
    })).json();
    const url = location.origin + album.url;
    $("album-url").value = url;
    $("album-until").textContent = `Діє до ${untilFmt.format(new Date(album.expires_at))}. Скасувати посилання можна в розділі «Альбоми».`;
    $("album-open").href = url;
    $("album-fields").hidden = true;
    $("album-result").hidden = false;
    $("album-create").hidden = true;
    $("album-open").hidden = false;
    $("album-cancel").textContent = "Готово";
    $("album-dialog-title").textContent = "Альбом створено";
    clearSelection();
    closePanel();
    loadStats();
    refreshAlbumCount();
  } catch (error) {
    if (isUnauthorized(error)) return;
    $("album-error").textContent = error.status === 404 ? "Один із файлів уже недоступний. Оновіть список." : "Не вдалося створити альбом.";
    $("album-error").hidden = false;
    button.disabled = false;
  }
}

async function refreshAlbumCount() {
  try {
    const albums = await (await api("/albums")).json();
    $("count-albums").textContent = albums.length || "";
    return albums;
  } catch { return []; }
}

function releaseCovers() {
  for (const url of state.coverUrls) URL.revokeObjectURL(url);
  state.coverUrls = [];
}

function albumCover(album) {
  const ids = album.cover_ids || [];
  const cover = el("div", { class: ids.length ? `album-cover n${ids.length}` : "album-cover is-empty", "aria-hidden": "true" });
  if (!ids.length) { cover.textContent = "Без зображень"; return cover; }
  for (const id of ids) {
    const img = el("img", { alt: "", loading: "lazy" });
    cover.append(img);
    fetchBlobUrl(`/files/${id}/download?variant=thumbnail`).then((url) => {
      if (!img.isConnected) { URL.revokeObjectURL(url); return; }
      state.coverUrls.push(url);
      img.src = url;
    }).catch(() => { /* обкладинка не критична */ });
  }
  return cover;
}

async function loadAlbums() {
  releaseCovers();
  const list = $("albums");
  $("count").textContent = "";
  const albums = await refreshAlbumCount();
  list.replaceChildren();
  const empty = $("albums-empty");
  empty.hidden = albums.length > 0;
  if (!albums.length) {
    empty.replaceChildren(el("p", {}, el("strong", { text: "Альбомів ще немає" }),
      "Виберіть кілька файлів і натисніть «Альбом», щоб отримати одне посилання на всі."));
  }
  $("count").textContent = albums.length ? `${albums.length} ${plural(albums.length, "альбом", "альбоми", "альбомів")}` : "";
  for (const album of albums) {
    const url = location.origin + album.url;
    const sub = el("span", { class: "album-sub" },
      `${album.file_count} ${filesWord(album.file_count)} · `,
      album.expired ? el("span", { class: "is-expired-text", text: "термін дії минув" }) : `діє до ${untilFmt.format(new Date(album.expires_at))}`);
    const actions = el("div", { class: "album-actions" });
    if (!album.expired) {
      actions.append(
        el("button", { type: "button", class: "btn btn-quiet", onclick: () => copyText(url) }, icon("copy"), "Копіювати"),
        el("a", { class: "btn btn-quiet", href: url, target: "_blank", rel: "noopener" }, icon("external"), "Відкрити"));
    }
    actions.append(el("button", { type: "button", class: "btn btn-quiet", onclick: () => revokeAlbum(album) }, icon("close"), album.expired ? "Прибрати" : "Скасувати посилання"));
    const card = el("li", { class: "album" }, albumCover(album),
      el("div", { class: "album-body" }, el("div", { class: "album-title", text: album.title, title: album.title }), sub, actions));
    card.classList.toggle("is-expired", album.expired);
    list.append(card);
  }
}

async function revokeAlbum(album) {
  try {
    await api(`/albums/${album.id}`, { method: "DELETE" });
    toast("Посилання скасовано. Файли лишились у сховищі.");
    await loadAlbums();
  } catch (error) {
    if (!isUnauthorized(error)) toast("Не вдалося скасувати посилання.");
  }
}

// ---------- Запуск ----------

async function loadLimits() {
  try {
    const health = await (await fetch("/health")).json();
    state.maxBytes = health.max_upload_bytes;
    state.retentionDays = health.trash_retention_days ?? state.retentionDays;
    $("limits-note").textContent = `JPEG, PNG, GIF, WebP або PDF, до ${formatBytes(state.maxBytes)}.`;
  } catch { /* підказка без ліміту, сервер усе одно перевірить розмір */ }
}

function bind() {
  new ResizeObserver(() => layoutGrid()).observe($("grid"));
  for (const tab of document.querySelectorAll(".tabs button")) tab.addEventListener("click", () => setMode(tab.dataset.mode));
  $("auth-form").addEventListener("submit", onAuthSubmit);
  $("logout").addEventListener("click", () => signOut());
  $("search").addEventListener("input", onSearch);
  $("kind").addEventListener("click", onKind);
  $("layout").addEventListener("click", onLayout);
  $("nav").addEventListener("click", (e) => { const b = e.target.closest("button[data-view]"); if (b) switchView(b.dataset.view); });
  $("prev").addEventListener("click", () => { state.offset = Math.max(0, state.offset - PAGE_SIZE); loadList(); });
  $("next").addEventListener("click", () => { state.offset += PAGE_SIZE; loadList(); });

  $("panel-close").addEventListener("click", closePanel);
  $("fav-toggle").addEventListener("click", () => { const item = currentItem(); if (item) toggleFavorite(item); });
  $("panel-album").addEventListener("click", () => { if (state.selectedId) openAlbumDialog([state.selectedId]); });
  $("delete").addEventListener("click", onPanelDelete);
  $("restore").addEventListener("click", () => { const item = currentItem(); if (item) bulk("restore", [item.id], () => "Файл відновлено."); });
  $("cancel-delete").addEventListener("click", () => { $("confirm").hidden = true; $("delete").hidden = false; });
  $("confirm-delete").addEventListener("click", () => { const item = currentItem(); if (item) bulk("delete", [item.id], () => "Файл видалено назавжди."); });

  $("sel-album").addEventListener("click", () => openAlbumDialog(selectedIds()));
  $("sel-zip").addEventListener("click", () => downloadZip(selectedIds()));
  $("sel-fav").addEventListener("click", () => bulk(state.view === "favorites" ? "unfavorite" : "favorite", selectedIds(),
    (n) => state.view === "favorites" ? `Прибрано з вибраного: ${n}.` : `Додано до вибраного: ${n}.`));
  $("sel-trash").addEventListener("click", () => bulk("trash", selectedIds(), (n) => `У кошику: ${n} ${filesWord(n)}.`, "restore"));
  $("sel-restore").addEventListener("click", () => bulk("restore", selectedIds(), (n) => `Відновлено: ${n}.`));
  $("sel-delete").addEventListener("click", () => {
    const ids = selectedIds();
    if (confirm(`Видалити назавжди ${ids.length} ${filesWord(ids.length)}? Це не можна скасувати.`)) bulk("delete", ids, (n) => `Видалено назавжди: ${n}.`);
  });
  $("sel-clear").addEventListener("click", clearSelection);

  $("album-form").addEventListener("submit", createAlbum);
  $("album-cancel").addEventListener("click", () => { closeAlbumDialog(); $("album-dialog-title").textContent = "Новий альбом"; });
  $("album-copy").addEventListener("click", () => copyText($("album-url").value, $("album-url")));
  $("album-dialog").addEventListener("close", () => { $("album-dialog-title").textContent = "Новий альбом"; });

  document.addEventListener("keydown", (e) => {
    if (e.key !== "Escape" || $("album-dialog").open) return;
    if (!$("panel").hidden) closePanel();
    else if (state.selection.size) clearSelection();
  });
  setupDropzone();
}

async function start() {
  bind();
  loadLimits();
  if (!state.token) { showAuth(); return; }
  try {
    await enterApp();
  } catch (error) {
    // На 401 api() уже вийшов і пояснив чому. Інша помилка не означає, що токен недійсний.
    if (isUnauthorized(error)) return;
    showAuth("Сервер недоступний. Оновіть сторінку трохи згодом.");
  }
}

start();
