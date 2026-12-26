/**
 * TradeSkillMaster news (GLOSSARY), project-owned: the items of an AppData.lua
 * APP_INFO entry as the game's TSM News tab lists them (the last 30 days,
 * newest first, TradeSkillMaster v4.15.9 DashboardFeed.lua), as plain text.
 *
 * TSM sends WordPress HTML. The addon's own cleanup (LibTSMService
 * AppHelper.lua) puts a blank line before `<strong>`, turns `<br />` into a
 * newline, drops `<strong>` and single-quoted `<a>` tags and decodes two
 * entities. This does that and more: every tag goes, its text kept, and
 * every named entity below and every numeric one is decoded. The text is
 * data: it is never rendered as HTML or Markdown.
 */
import type { TradeSkillMasterNewsItem } from "../../api/contracts";
import { parseLuaValue, type LuaTable } from "./SavedVariables";

/** How old news the TSM News tab still shows. */
export const NEWS_DAYS = 30;

const NAMED: Record<string, string> = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ",
  hellip: "…", mdash: "—", ndash: "–", lsquo: "‘", rsquo: "’", sbquo: "‚",
  ldquo: "“", rdquo: "”", bdquo: "„", laquo: "«", raquo: "»", lsaquo: "‹", rsaquo: "›",
  bull: "•", middot: "·", deg: "°", times: "×", divide: "÷", minus: "−",
  copy: "©", reg: "®", trade: "™", euro: "€", pound: "£", cent: "¢", yen: "¥",
  prime: "′", Prime: "″", sect: "§", para: "¶", dagger: "†", Dagger: "‡",
  frac12: "½", frac14: "¼", frac34: "¾", shy: "", zwj: "‍", zwnj: "‌",
};

function decodeEntities(text: string): string {
  return text.replace(/&(?:#(\d{1,7})|#[xX]([0-9A-Fa-f]{1,6})|([A-Za-z][A-Za-z0-9]{1,8}));/g, (all, dec, hex, name) => {
    if (name !== undefined) return NAMED[name] ?? all;
    const code = dec !== undefined ? Number(dec) : parseInt(hex, 16);
    // No NUL, surrogate halves or code points past Unicode.
    return code > 0 && code <= 0x10ffff && (code < 0xd800 || code > 0xdfff) ? String.fromCodePoint(code) : all;
  });
}

/** TSM's HTML as plain text. */
export function newsText(html: string): string {
  const text = html
    .replace(/\r\n?/g, "\n")
    .replace(/<strong\b/gi, "\n\n$&")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<[^>]*>/g, "");
  return decodeEntities(text)
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** A title on one line. */
function titleText(html: string): string {
  return newsText(html).replace(/\s+/g, " ").trim();
}

function httpsLink(link: string): string | null {
  try {
    return new URL(link).protocol === "https:" ? link : null;
  } catch {
    return null;
  }
}

/**
 * The news in an APP_INFO entry's Lua table (`appInfo`, null when there is
 * none) from the last NEWS_DAYS days before `nowMs`, newest first. A table
 * that isn't plain data, or has no news list, gives none; an item missing a
 * field is left out.
 */
export function newsItems(appInfo: string | null, nowMs: number): TradeSkillMasterNewsItem[] {
  const info = appInfo === null ? undefined : parseLuaValue(appInfo);
  const news = typeof info === "object" ? info.news : undefined;
  if (typeof news !== "object") return [];
  const oldest = nowMs / 1000 - NEWS_DAYS * 86_400;
  return Object.values(news)
    .filter((n): n is LuaTable => typeof n === "object")
    .flatMap((n) => {
      const { title, content, timestamp, link } = n;
      if (typeof title !== "string" || typeof content !== "string" || typeof timestamp !== "number") return [];
      if (!Number.isFinite(timestamp) || timestamp < oldest) return [];
      return [{
        title: titleText(title),
        text: newsText(content),
        publishedAt: timestamp,
        link: typeof link === "string" ? httpsLink(link) : null,
      }];
    })
    .sort((a, b) => b.publishedAt - a.publishedAt);
}
