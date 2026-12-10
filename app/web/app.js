// Клієнт файлового сховища: працює з тим самим REST API, що описаний у /docs.
// Дані користувача вставляються в DOM лише через textContent, щоб назва файлу не могла стати розміткою.
"use strict";

const PAGE_SIZE = 12;
const TOKEN_KEY = "fsu.token";
const ACCEPTED = new Set(["image/jpeg", "image/png", "image/gif", "image/webp", "application/pdf"]);
const TYPE_LABELS = {
  "image/jpeg": "JPEG", "image/png": "PNG", "image/gif": "GIF",
  "image/webp": "WebP", "application/pdf": "PDF",
};

const state = {
  token: sessionStorage.getItem(TOKEN_KEY),
  mode: "login",
  maxBytes: null,
  query: "",
  kind: "",
  offset: 0,
  total: 0,
  items: [],
  selectedId: null,
  thumbs: new Map(),    // id -> object URL мініатюри
  previewUrl: null,
  listRequest: 0,       // номер останнього запиту списку, щоб ігнорувати застарілі відповіді
  uploads: new Set(),   // XHR завантажень, що ще тривають; скасовуються при виході
  returnFocus: null,    // елемент, на який повертається фокус після закриття панелі
};

const $ = (id) => document.getElementById(id);

// ---------- Форматування ----------

const numberFmt = new Intl.NumberFormat("uk-UA", { maximumFractionDigits: 1 });
const dateFmt = new Intl.DateTimeFormat("uk-UA", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });

function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} Б`;
  const units = ["КБ", "МБ", "ГБ"];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) { value /= 1024; unit += 1; }
  return `${numberFmt.format(value)} ${units[unit]}`;
}

function filesWord(n) {
  const mod10 = n % 10, mod100 = n % 100;
  if (mod10 === 1 && mod100 !== 11) return "файл";
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return "файли";
  return "файлів";
}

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

let toastTimer;
function toast(message) {
  const box = $("toast");
  box.textContent = message;
  box.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { box.hidden = true; }, 3500);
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
    if (state.mode === "register") {
      await api("/auth/register", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username, password }),
      });
    }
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
  releaseThumbs(new Set());
  showAuth(message);
}

async function enterApp() {
  const me = await (await api("/auth/me")).json();
  $("user-name").textContent = me.username;
  $("auth-view").hidden = true;
  $("app-view").hidden = false;
  state.offset = 0;
  await Promise.all([loadList(), loadStats()]);
}

// ---------- Список файлів ----------

function renderSkeleton() {
  const rows = $("rows");
  rows.replaceChildren();
  for (let i = 0; i < 5; i += 1) {
    const tr = el("tr", { class: "skeleton", "aria-hidden": "true" });
    for (const width of ["", "60%", "3rem", "4rem", "5rem", "7rem"]) {
      const span = el("span");
      if (width) span.style.width = width;
      tr.append(el("td", {}, span));
    }
    rows.append(tr);
  }
  $("empty").hidden = true;
}

async function loadList() {
  const requestId = ++state.listRequest;
  renderSkeleton();
  $("list-error").hidden = true;
  const params = new URLSearchParams({ limit: PAGE_SIZE, offset: state.offset });
  if (state.kind) params.set("kind", state.kind);
  if (state.query) params.set("q", state.query);
  try {
    const data = await (await api(`/files?${params}`)).json();
    if (requestId !== state.listRequest) return;
    // Видалили останній файл на сторінці: переходимо на попередню.
    if (data.items.length === 0 && data.total > 0 && state.offset > 0) {
      state.offset = Math.max(0, state.offset - PAGE_SIZE);
      return loadList();
    }
    state.items = data.items;
    state.total = data.total;
    renderList();
  } catch (error) {
    if (requestId !== state.listRequest || (error instanceof ApiError && error.status === 401)) return;
    $("rows").replaceChildren();
    $("list-error").textContent = "Не вдалося отримати список файлів. Оновіть сторінку.";
    $("list-error").hidden = false;
  }
}

// ---------- Статистика ----------

async function loadStats() {
  try {
    const stats = await (await api("/files/stats")).json();
    $("stat-files").textContent = String(stats.files_total);
    $("stat-kinds").textContent = stats.files_total ? `${stats.images} зобр., ${stats.documents} док.` : "";
    $("stat-size").textContent = formatBytes(stats.size_total);
    $("stat-saved").textContent = formatBytes(stats.saved_bytes);
    $("stats").hidden = false;
  } catch { /* блок статистики не обов'язковий, тому без повідомлення про помилку */ }
}

function thumbCell(item) {
  if (item.kind === "document") return el("div", { class: "thumb thumb-doc", text: "PDF", "aria-hidden": "true" });
  const img = el("img", { class: "thumb", alt: "", loading: "lazy" });
  const cached = state.thumbs.get(item.id);
  if (cached) img.src = cached;
  else if (item.thumbnail_url) {
    fetchBlobUrl(item.thumbnail_url).then((url) => {
      // Поки мініатюра вантажилась, список могли перемалювати або користувач вийшов.
      if (state.thumbs.has(item.id) || !state.items.some((i) => i.id === item.id)) {
        URL.revokeObjectURL(url);
        return;
      }
      state.thumbs.set(item.id, url);
      img.src = url;
    }).catch(() => { /* без мініатюри рядок лишається робочим */ });
  }
  return img;
}

function renderList() {
  const rows = $("rows");
  rows.replaceChildren();
  releaseThumbs(new Set(state.items.map((item) => item.id)));

  for (const item of state.items) {
    const open = () => openPanel(item.id);
    const tr = el("tr", { "data-id": item.id, onclick: open });
    if (item.id === state.selectedId) tr.classList.add("is-selected");
    tr.append(
      el("td", {}, thumbCell(item)),
      el("td", { class: "name-cell" },
        el("button", { type: "button", text: item.original_name, title: item.original_name, onclick: (e) => { e.stopPropagation(); open(); } })),
      el("td", { class: "col-type", text: TYPE_LABELS[item.content_type] || item.content_type }),
      el("td", { class: "col-num", text: formatBytes(item.size_bytes) }),
      el("td", { class: "col-num col-dims", text: item.width ? `${item.width} × ${item.height}` : "" }),
      el("td", { class: "col-date", text: dateFmt.format(new Date(item.created_at)) }),
    );
    rows.append(tr);
  }

  const filtered = Boolean(state.query || state.kind);
  const empty = $("empty");
  empty.hidden = state.items.length > 0;
  if (!state.items.length) {
    empty.replaceChildren(filtered
      ? el("p", {}, el("strong", { text: "Нічого не знайдено" }), "Змініть запит або тип файлів.")
      : el("p", {}, el("strong", { text: "Тут поки порожньо" }), "Перетягніть зображення або PDF у поле вгорі."));
  }

  $("count").textContent = state.total ? `${state.total} ${filesWord(state.total)}` : "";
  const pages = Math.ceil(state.total / PAGE_SIZE);
  $("pager").hidden = pages <= 1;
  const from = state.offset + 1;
  const to = Math.min(state.offset + PAGE_SIZE, state.total);
  $("page-info").textContent = `${from}–${to} з ${state.total}`;
  $("prev").disabled = state.offset === 0;
  $("next").disabled = to >= state.total;
}

function releaseThumbs(keep) {
  for (const [id, url] of state.thumbs) {
    if (!keep.has(id)) { URL.revokeObjectURL(url); state.thumbs.delete(id); }
  }
}

async function fetchBlobUrl(path) {
  const blob = await (await api(path)).blob();
  return URL.createObjectURL(blob);
}

let searchTimer;
function onSearch(event) {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => {
    state.query = event.target.value.trim();
    state.offset = 0;
    loadList();
  }, 300);
}

function onKind(event) {
  const button = event.target.closest("button[data-kind]");
  if (!button) return;
  for (const b of document.querySelectorAll(".segmented button")) b.setAttribute("aria-pressed", String(b === button));
  state.kind = button.dataset.kind;
  state.offset = 0;
  loadList();
}

// ---------- Завантаження ----------

function addFiles(fileList) {
  for (const file of fileList) uploadFile(file);
}

function uploadFile(file) {
  const state_ = el("span", { class: "job-state", text: "Очікує" });
  const bar = el("span");
  const close = el("button", { type: "button", class: "btn btn-icon", "aria-label": `Прибрати ${file.name} з черги`, hidden: "" });
  close.innerHTML = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="m4 4 8 8m0-8-8 8"/></svg>';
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
      state.offset = 0;
      loadList();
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
    zone.classList.add("is-over");
  });
  window.addEventListener("dragleave", () => {
    depth = Math.max(0, depth - 1);
    if (!depth) zone.classList.remove("is-over");
  });
  window.addEventListener("dragover", (e) => e.preventDefault());
  window.addEventListener("drop", (e) => {
    e.preventDefault();
    depth = 0;
    zone.classList.remove("is-over");
    if (!$("app-view").hidden && e.dataTransfer?.files.length) addFiles(e.dataTransfer.files);
  });
  $("file-input").addEventListener("change", (e) => {
    addFiles(e.target.files);
    e.target.value = "";
  });
}

// ---------- Панель деталей ----------

async function openPanel(id) {
  const item = state.items.find((i) => i.id === id);
  if (!item) return;
  if ($("panel").hidden) state.returnFocus = document.activeElement;
  state.selectedId = id;
  for (const tr of $("rows").querySelectorAll("tr[data-id]")) tr.classList.toggle("is-selected", tr.dataset.id === id);

  $("panel-title").textContent = item.original_name;
  $("confirm").hidden = true;
  $("delete").hidden = false;
  renderPreview(item);
  renderVariants(item);
  renderMeta(item);
  resetShare();
  $("panel").hidden = false;
  $("panel-close").focus();
}

function closePanel() {
  const wasOpen = !$("panel").hidden;
  $("panel").hidden = true;
  state.selectedId = null;
  if (state.previewUrl) { URL.revokeObjectURL(state.previewUrl); state.previewUrl = null; }
  for (const tr of $("rows").querySelectorAll("tr.is-selected")) tr.classList.remove("is-selected");
  // Фокус повертається туди, звідки відкрили панель; якщо рядка вже немає, на пошук.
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
    ["Ідентифікатор", item.id],
  ];
  const meta = $("meta");
  meta.replaceChildren();
  for (const [term, value] of rows) meta.append(el("dt", { text: term }), el("dd", { text: value }));
  const copy = el("button", { type: "button", class: "copy", text: "Копіювати", onclick: async () => {
    try { await navigator.clipboard.writeText(item.sha256); toast("SHA-256 скопійовано."); }
    catch { toast("Не вдалося скопіювати."); }
  } });
  meta.append(el("dt", { text: "SHA-256" }), el("dd", {}, el("span", { class: "hash", text: item.sha256 }), " ", copy));
}

// ---------- Публічне посилання ----------

const untilFmt = new Intl.DateTimeFormat("uk-UA", { day: "numeric", month: "long", hour: "2-digit", minute: "2-digit" });

function resetShare() {
  $("share-result").hidden = true;
  $("share-url").value = "";
  $("share-create").disabled = false;
}

async function createShare() {
  const id = state.selectedId;
  if (!id) return;
  const button = $("share-create");
  button.disabled = true;
  try {
    const response = await api(`/files/${id}/share?expires_in=${encodeURIComponent($("share-ttl").value)}`, { method: "POST" });
    const share = await response.json();
    if (state.selectedId !== id) return;  // панель вже показує інший файл
    $("share-url").value = location.origin + share.url;
    $("share-until").textContent = `Діє до ${untilFmt.format(new Date(share.expires_at))}.`;
    $("share-result").hidden = false;
  } catch (error) {
    if (!(error instanceof ApiError && error.status === 401)) toast("Не вдалося створити посилання.");
  } finally {
    button.disabled = false;
  }
}

async function copyShare() {
  try { await navigator.clipboard.writeText($("share-url").value); toast("Посилання скопійовано."); }
  catch { $("share-url").select(); toast("Виділено посилання, скопіюйте його вручну."); }
}

async function download(item, variant) {
  try {
    const response = await api(`/files/${item.id}/download?variant=${variant}`);
    const blob = await response.blob();
    const disposition = response.headers.get("content-disposition") || "";
    const match = /filename\*=utf-8''([^;]+)/i.exec(disposition) || /filename="?([^";]+)"?/i.exec(disposition);
    const name = match ? decodeURIComponent(match[1]) : item.original_name;
    const url = URL.createObjectURL(blob);
    const link = el("a", { href: url, download: name });
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  } catch (error) {
    if (!(error instanceof ApiError && error.status === 401)) toast("Не вдалося завантажити файл.");
  }
}

async function deleteSelected() {
  const id = state.selectedId;
  if (!id) return;
  const button = $("confirm-delete");
  button.disabled = true;
  try {
    await api(`/files/${id}`, { method: "DELETE" });
    state.returnFocus = null;  // рядка, з якого відкрили панель, більше не буде
    closePanel();
    toast("Файл видалено.");
    await Promise.all([loadList(), loadStats()]);
  } catch (error) {
    if (!(error instanceof ApiError && error.status === 401)) toast("Не вдалося видалити файл.");
  } finally {
    button.disabled = false;
  }
}

// ---------- Запуск ----------

async function loadLimits() {
  try {
    const health = await (await fetch("/health")).json();
    state.maxBytes = health.max_upload_bytes;
    $("limits-note").textContent = `JPEG, PNG, GIF, WebP або PDF, до ${formatBytes(state.maxBytes)} кожен.`;
  } catch { /* підказка без ліміту, сервер усе одно перевірить розмір */ }
}

function bind() {
  for (const tab of document.querySelectorAll(".tabs button")) tab.addEventListener("click", () => setMode(tab.dataset.mode));
  $("auth-form").addEventListener("submit", onAuthSubmit);
  $("logout").addEventListener("click", () => signOut());
  $("search").addEventListener("input", onSearch);
  document.querySelector(".segmented").addEventListener("click", onKind);
  $("prev").addEventListener("click", () => { state.offset = Math.max(0, state.offset - PAGE_SIZE); loadList(); });
  $("next").addEventListener("click", () => { state.offset += PAGE_SIZE; loadList(); });
  $("panel-close").addEventListener("click", closePanel);
  $("delete").addEventListener("click", () => { $("delete").hidden = true; $("confirm").hidden = false; $("cancel-delete").focus(); });
  $("cancel-delete").addEventListener("click", () => { $("confirm").hidden = true; $("delete").hidden = false; });
  $("confirm-delete").addEventListener("click", deleteSelected);
  $("share-create").addEventListener("click", createShare);
  $("share-copy").addEventListener("click", copyShare);
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !$("panel").hidden) closePanel(); });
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
    if (error instanceof ApiError && error.status === 401) return;
    showAuth("Сервер недоступний. Оновіть сторінку трохи згодом.");
  }
}

start();
