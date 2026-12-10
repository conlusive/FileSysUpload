// Публічна сторінка альбому: бере токен з адреси /s/<токен> і показує галерею з /public/albums/<токен>.
// Назви файлів вставляються лише через textContent.
"use strict";

const $ = (id) => document.getElementById(id);
const token = location.pathname.split("/").filter(Boolean).pop() || "";
const numberFmt = new Intl.NumberFormat("uk-UA", { maximumFractionDigits: 1 });
const dateFmt = new Intl.DateTimeFormat("uk-UA", { day: "numeric", month: "long", year: "numeric" });
let items = [];
let current = -1;

function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} Б`;
  const units = ["КБ", "МБ", "ГБ"];
  let value = bytes / 1024, unit = 0;
  while (value >= 1024 && unit < units.length - 1) { value /= 1024; unit += 1; }
  return `${numberFmt.format(value)} ${units[unit]}`;
}

function plural(n, one, few, many) {
  const mod10 = n % 10, mod100 = n % 100;
  if (mod10 === 1 && mod100 !== 11) return one;
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return few;
  return many;
}

function showMessage(title, text) {
  const box = $("share-state");
  box.replaceChildren();
  const strong = document.createElement("strong");
  strong.textContent = title;
  box.append(strong, text);
  box.hidden = false;
  $("share-album").hidden = true;
}

function render(album) {
  document.title = `${album.title} · Альбом`;
  $("share-name").textContent = album.title;
  const n = album.items.length;
  $("share-meta").textContent = `${n} ${plural(n, "файл", "файли", "файлів")} · ${formatBytes(album.total_bytes)} · посилання діє до ${dateFmt.format(new Date(album.expires_at))}`;
  $("share-zip").href = album.archive_url;
  $("share-zip").hidden = n === 0;
  items = album.items;

  const gallery = $("gallery");
  gallery.replaceChildren();
  items.forEach((item, index) => {
    const li = document.createElement("li");
    if (item.kind === "image") {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "tile";
      button.setAttribute("aria-label", `Відкрити ${item.name}`);
      const img = document.createElement("img");
      img.loading = "lazy";
      img.alt = item.name;
      img.src = item.preview_url;
      if (item.width && item.height) { img.width = item.width; img.height = item.height; }
      button.append(img);
      button.addEventListener("click", () => openLightbox(index));
      li.append(button);
    } else {
      const link = document.createElement("a");
      link.className = "tile-doc";
      link.href = item.preview_url;
      link.target = "_blank";
      link.rel = "noopener";
      const badge = document.createElement("b");
      badge.textContent = "PDF";
      const text = document.createElement("span");
      const name = document.createElement("strong");
      name.textContent = item.name;
      const size = document.createElement("small");
      size.textContent = formatBytes(item.size_bytes);
      text.append(name, size);
      link.append(badge, text);
      li.append(link);
    }
    gallery.append(li);
  });
  if (!n) { showMessage("Альбом порожній", "Власник прибрав усі файли з цього альбому."); return; }
  $("share-state").hidden = true;
  $("share-album").hidden = false;
}

// ---------- Перегляд на весь екран ----------

const images = () => items.map((item, index) => ({ item, index })).filter((x) => x.item.kind === "image");

function openLightbox(index) {
  current = index;
  showCurrent();
  $("lightbox").hidden = false;
  document.body.style.overflow = "hidden";
  $("lb-close").focus();
}

function closeLightbox() {
  $("lightbox").hidden = true;
  document.body.style.overflow = "";
}

function showCurrent() {
  const item = items[current];
  const list = images();
  const position = list.findIndex((x) => x.index === current) + 1;
  $("lb-img").src = item.preview_url;
  $("lb-img").alt = item.name;
  $("lb-title").textContent = item.name;
  $("lb-count").textContent = `${position} / ${list.length}`;
  $("lb-download").href = item.download_url;
  $("lb-prev").hidden = $("lb-next").hidden = list.length < 2;
}

function step(delta) {
  const list = images();
  const at = list.findIndex((x) => x.index === current);
  current = list[(at + delta + list.length) % list.length].index;
  showCurrent();
}

$("lb-close").addEventListener("click", closeLightbox);
$("lb-prev").addEventListener("click", () => step(-1));
$("lb-next").addEventListener("click", () => step(1));
$("lightbox").addEventListener("click", (e) => { if (e.target === $("lightbox")) closeLightbox(); });
document.addEventListener("keydown", (e) => {
  if ($("lightbox").hidden) return;
  if (e.key === "Escape") closeLightbox();
  else if (e.key === "ArrowLeft") step(-1);
  else if (e.key === "ArrowRight") step(1);
});

// ---------- Запуск ----------

(async () => {
  try {
    const response = await fetch(`/public/albums/${encodeURIComponent(token)}`);
    if (response.status === 404 || response.status === 422) {
      showMessage("Посилання недійсне", "Альбому не існує, його посилання скасовано або термін дії минув.");
      return;
    }
    if (!response.ok) throw new Error(String(response.status));
    render(await response.json());
  } catch {
    showMessage("Не вдалося завантажити альбом", "Спробуйте оновити сторінку трохи згодом.");
  }
})();
