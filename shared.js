// Общий модуль: данные жука, бросок пула к6 и полоски запасов на фишках.
// SDK подключается с esm.sh. Для сборки через npm замените строку импорта на:
//   import OBR, { buildShape } from "@owlbear-rodeo/sdk";
import OBR, { buildShape } from "https://esm.sh/@owlbear-rodeo/sdk@3";

export { OBR };

export const NS = "com.hkrpg-ru.owlbear";
export const BUG_KEY = `${NS}/bug`; // метаданные фишки: лист жука
export const BAR_KEY = `${NS}/bar`; // метаданные полосок (служебные предметы)
export const LOG_PREFIX = `${NS}/log/`; // метаданные комнаты: последние броски игрока
export const CHANNEL = `${NS}/roll`; // канал broadcast

// Характеристики. Список и значения по умолчанию правятся здесь.
// roll: true — рядом на листе появляется кнопка броска.
export const STATS = [
  { id: "might", name: "Мощь", def: 3, roll: true },
  { id: "grace", name: "Грация", def: 3, roll: true },
  { id: "insight", name: "Проницательность", def: 3, roll: true },
  { id: "shell", name: "Панцирь", def: 3, roll: true },
  { id: "speed", name: "Скорость", def: 4, roll: false },
  { id: "agility", name: "Манёвренность", def: 1, roll: false },
];

// Запасы жука и цвета их полосок.
export const RESOURCES = [
  { id: "heart", name: "Сердце", color: "#c9453f", def: 4 },
  { id: "stamina", name: "Выносливость", color: "#6fae5b", def: 4 },
  { id: "soul", name: "Душа", color: "#8fcbff", def: 4 },
  { id: "stash", name: "Припасы", color: "#d9a441", def: 2 },
];

export function defaultBug(name = "") {
  return {
    name,
    showBars: true,
    hideFromPlayers: false,
    stats: Object.fromEntries(STATS.map((s) => [s.id, s.def])),
    res: Object.fromEntries(RESOURCES.map((r) => [r.id, { cur: r.def, max: r.def }])),
  };
}

export function normalizeBug(raw, fallbackName = "") {
  const d = defaultBug(fallbackName);
  const b = raw && typeof raw === "object" ? raw : {};
  const out = { ...d, ...b, stats: { ...d.stats, ...(b.stats || {}) }, res: {} };
  for (const r of RESOURCES) {
    out.res[r.id] = { ...d.res[r.id], ...((b.res || {})[r.id] || {}) };
  }
  return out;
}

// ---------- Кубики ----------

function d6() {
  const a = new Uint32Array(1);
  do {
    crypto.getRandomValues(a);
  } while (a[0] >= 4294967292); // 6 * 715827882, отсечка для равномерности
  return (a[0] % 6) + 1;
}

// Пул к6: успех на 5-6. Каждый переброс заменяет самую слабую неуспешную кость,
// в зачёт идёт лучший из двух результатов этой кости.
// faces: [[первый бросок, переброс или 0], ...]
export function rollPool(dice, rerolls = 0, auto = 0) {
  const n = Math.max(0, Math.trunc(dice));
  const faces = Array.from({ length: n }, () => [d6(), 0]);
  let left = Math.max(0, Math.trunc(rerolls));
  const order = faces
    .map((_, i) => i)
    .filter((i) => faces[i][0] < 5)
    .sort((a, b) => faces[a][0] - faces[b][0]);
  for (const i of order) {
    if (left <= 0) break;
    faces[i][1] = d6();
    left--;
  }
  const successes =
    faces.filter(([v, r]) => Math.max(v, r) >= 5).length + Math.max(0, Math.trunc(auto));
  return { faces, successes };
}

// ---------- Полоски на фишках ----------

const near = (a, b) => Math.abs(a - b) < 0.5;

async function desiredBars(token, bug) {
  const dpi = await OBR.scene.grid.getDpi();
  const b = await OBR.scene.items.getItemBounds([token.id]);
  const h = Math.max(4, dpi * 0.09);
  const out = [];
  let row = 0;
  for (const r of RESOURCES) {
    const res = bug.res[r.id];
    if (!(res.max > 0)) continue;
    const ratio = Math.min(1, Math.max(0, res.cur / res.max));
    const y = b.max.y + row * h;
    out.push({ id: `${r.id}:bg`, part: "bg", color: "#14181f", x: b.min.x, y, w: b.width, h });
    out.push({
      id: `${r.id}:fill`,
      part: "fill",
      color: r.color,
      x: b.min.x,
      y,
      w: Math.max(0.01, b.width * ratio),
      h,
    });
    row++;
  }
  return out;
}

function buildBar(token, bug, d) {
  const isBg = d.part === "bg";
  return buildShape()
    .shapeType("RECTANGLE")
    .width(d.w)
    .height(d.h)
    .position({ x: d.x, y: d.y })
    .fillColor(d.color)
    .fillOpacity(isBg ? 0.85 : 1)
    .strokeColor("#000000")
    .strokeOpacity(isBg ? 1 : 0)
    .strokeWidth(isBg ? 1 : 0)
    .layer("ATTACHMENT")
    .attachedTo(token.id)
    .locked(true)
    .disableHit(true)
    .visible(!bug.hideFromPlayers)
    .zIndex(isBg ? 1000 : 1001)
    .metadata({ [BAR_KEY]: { for: token.id, id: d.id } })
    .build();
}

// Приводит полоски фишки в соответствие с её листом. Если ничего не изменилось,
// сцену не трогает (чтобы подписка на изменения не зацикливалась).
export async function syncBars(tokenId) {
  const [token] = await OBR.scene.items.getItems([tokenId]);
  const existing = await OBR.scene.items.getItems(
    (i) => i.metadata[BAR_KEY]?.for === tokenId
  );
  if (!token) {
    if (existing.length) await OBR.scene.items.deleteItems(existing.map((i) => i.id));
    return;
  }
  const raw = token.metadata[BUG_KEY];
  const bug = raw ? normalizeBug(raw, token.name) : null;
  if (!bug || !bug.showBars) {
    if (existing.length) await OBR.scene.items.deleteItems(existing.map((i) => i.id));
    return;
  }

  const want = await desiredBars(token, bug);
  const sameSet =
    existing.length === want.length &&
    existing.every((i) => want.some((w) => w.id === i.metadata[BAR_KEY].id));

  if (!sameSet) {
    if (existing.length) await OBR.scene.items.deleteItems(existing.map((i) => i.id));
    if (want.length) await OBR.scene.items.addItems(want.map((d) => buildBar(token, bug, d)));
    return;
  }

  const visible = !bug.hideFromPlayers;
  const byId = new Map(want.map((w) => [w.id, w]));
  const changed = existing.filter((i) => {
    const w = byId.get(i.metadata[BAR_KEY].id);
    return (
      !near(i.position.x, w.x) ||
      !near(i.position.y, w.y) ||
      !near(i.width, w.w) ||
      !near(i.height, w.h) ||
      i.visible !== visible
    );
  });
  if (!changed.length) return;

  await OBR.scene.items.updateItems(changed, (items) => {
    for (const it of items) {
      const w = byId.get(it.metadata[BAR_KEY].id);
      it.position = { x: w.x, y: w.y };
      it.width = w.w;
      it.height = w.h;
      it.visible = visible;
    }
  });
}
