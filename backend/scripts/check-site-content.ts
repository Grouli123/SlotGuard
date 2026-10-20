/**
 * Сверка: тексты, которые бот показывает клиентам (src/content/siteContent.ts), должны дословно
 * совпадать с сайтом (site/index.html, виджет записи). Запуск: npm run check:content.
 * Поменяли текст на сайте — поменяйте и в siteContent.ts (и наоборот), иначе скрипт упадёт.
 */
import fs from "fs";
import path from "path";
import {
  ABOUT,
  BOOKING_INTRO,
  BOOKING_MESSAGES,
  CONTACTS,
  FAQ,
  HERO,
  PROMOS,
  REFERRER_FIELD_HINT,
} from "../src/content/siteContent";

const siteDir = path.resolve(__dirname, "../../site");

function normalize(text: string): string {
  return text
    .replace(/<br\s*\/?>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/\s+/g, " ")
    .trim();
}

const html = normalize(fs.readFileSync(path.join(siteDir, "index.html"), "utf8"));
const widget = fs.readFileSync(path.join(siteDir, "widget/slotguard-widget.js"), "utf8").replace(/\s+/g, " ");

const pageTexts: [string, string][] = [
  ["Первый экран: заголовок", HERO.title],
  ["Первый экран: текст", HERO.text],
  ["Первый экран: адрес", HERO.address],
  ["Первый экран: часы", HERO.hours],
  ["Контакты: адрес", CONTACTS.address],
  ["Контакты: телефон", CONTACTS.phone],
  ["Контакты: часы", CONTACTS.hours],
  ["Контакты: почта", CONTACTS.email],
  ["Окно записи: подзаголовок", BOOKING_INTRO],
  ["Скидки: заголовок", PROMOS.title],
  ...PROMOS.cards.flatMap((c): [string, string][] => [
    [`Скидки: «${c.title}»`, c.title],
    [`Скидки: текст «${c.title}»`, c.text],
  ]),
  ["Скидки: примечание", PROMOS.note],
  ["Абонементы: заголовок", PROMOS.subscriptionsTitle],
  ["Абонементы: текст", PROMOS.subscriptionsText],
  ["О мастере: заголовок", ABOUT.title],
  ...ABOUT.paragraphs.map((p, i): [string, string] => [`О мастере: абзац ${i + 1}`, p]),
  ...ABOUT.benefits.flatMap((b): [string, string][] => [
    [`Преимущества: «${b.title}»`, b.title],
    [`Преимущества: текст «${b.title}»`, b.text],
  ]),
  ...FAQ.flatMap((f): [string, string][] => [
    [`Вопросы: «${f.q}»`, f.q],
    [`Вопросы: ответ на «${f.q}»`, f.a],
  ]),
];

const widgetTexts: [string, string][] = [
  ["Форма: подсказка «Приведи друга»", REFERRER_FIELD_HINT],
  ["Форма: неполный номер", BOOKING_MESSAGES.phoneIncomplete],
  ["Форма: неполный номер друга", BOOKING_MESSAGES.referrerIncomplete],
  ["Форма: свой номер в поле друга", BOOKING_MESSAGES.referrerIsSelf],
  ["Форма: время заняли", BOOKING_MESSAGES.slotTaken],
  ["Форма: неподтверждённые заявки", BOOKING_MESSAGES.tooManyPending],
  ["Форма: ошибка отправки", BOOKING_MESSAGES.sendFailed],
];

const problems: string[] = [];
for (const [label, text] of pageTexts) {
  if (!html.includes(normalize(text))) problems.push(`site/index.html — нет текста «${label}»: ${text}`);
}
for (const [label, text] of widgetTexts) {
  if (!widget.includes(text)) problems.push(`виджет записи — нет текста «${label}»: ${text}`);
}

// Раскладку каталога сайт берёт из API — своей копии в site.js быть не должно
const siteJs = fs.readFileSync(path.join(siteDir, "site.js"), "utf8");
if (/var FEATURED = \[\s*\{/.test(siteJs) || /var GOALS = \[\s*\{/.test(siteJs)) {
  problems.push("site/site.js снова содержит свою копию каталога — она должна приходить из /api/catalog-layout");
}

if (problems.length) {
  console.error(`Сайт и бот расходятся (${problems.length}):\n- ${problems.join("\n- ")}`);
  process.exit(1);
}
console.log(`OK: ${pageTexts.length + widgetTexts.length} текстов бота совпадают с сайтом.`);
