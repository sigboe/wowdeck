/**
 * WoWInterface's texts are written in BBCode, which nothing past its
 * provider reads. This turns one into the plain text and Markdown bullets
 * the other sources' texts already are: a link keeps its text and loses its
 * address, formatting tags go, and so do pictures and PayPal buttons.
 *
 * Authors leave tags open, half-typed or cut off, so tags are taken out one
 * by one instead of in pairs. Square brackets that hold no BBCode tag
 * ("[Retail]", "[1.2]", a Markdown link) stay.
 */

const PLAIN = ["b", "i", "u", "url", "list"];
/** Tags that are also words an author may put in brackets ("[Left] click"). */
const WORDS = ["s", "strike", "size", "color", "font", "email"];
/** Word tags the site shows on lines of their own. */
const BLOCKS = ["quote", "code", "highlight", "center", "left", "right", "indent"];
/** What is between these isn't text: a picture's address, a button's id. */
const MEDIA = ["img", "img_left", "img_right", "attach", "paypal"];

const oneOf = (names: string[]) => `(?:${names.join("|")})`;
const VALUE = String.raw`(?:\s*=\s*(?:"[^"\n]*"\s*|[^\[\]\n]*))`;

const MEDIA_RE = new RegExp(
  String.raw`\[${oneOf(MEDIA)}${VALUE}?\](?:[^\[\]\n]*(?=\[\/${oneOf(MEDIA)})|[^\s\[\]]*$|https?:[^\s\[\]]*)?`,
  "gi",
);
const OPEN_RE = new RegExp(String.raw`\[(${oneOf([...PLAIN, ...WORDS, ...BLOCKS].filter((n) => n !== "list"))})(${VALUE}?)\]`, "gi");
const CLOSE_RE = new RegExp(String.raw`\[\/(${oneOf([...PLAIN, ...WORDS, ...BLOCKS, ...MEDIA].filter((n) => n !== "list"))})\]`, "gi");
/** A tag with a value but no closing bracket: it ends where its value does. */
const BROKEN_RE = new RegExp(
  String.raw`\[${oneOf([...PLAIN, ...WORDS, ...BLOCKS, ...MEDIA])}(?!${VALUE}\])=(?:(?<=(?:font|quote)=)[^\[\]\n]*$|"?[^\s\[\]"]*"?)`,
  "gi",
);
/** The end of an address shown as its own link, with text right behind it. */
const ADDRESS_THEN_TEXT_RE = /\[\/url\](?<=https?:\/\/[^\s[\]]*\[\/url\])(?=(?:\[[^[\]\n]*\])*\w)/gi;
const LIST_TAG = String.raw`\[(?:\*|\/?list${VALUE}?)\]`;
const LIST_RUN_RE = new RegExp(String.raw`(?<!\s)(?:\s*${LIST_TAG})+\s*`, "gi");

/** List items as Markdown bullets, a list inside a list indented; an item without text goes. */
function listsToBullets(text: string): string {
  // Without a list around it, "[*]" is an item only where a line starts.
  if (!/\[\/?list|^[ \t]*\[\*\]/im.test(text)) {
    return text;
  }
  let depth = 0;
  // A list nobody closed doesn't indent the ones after it.
  let closersLeft = (text.match(/\[\/list\]/gi) ?? []).length;
  return text.replace(LIST_RUN_RE, (run: string, offset: number) => {
    const tags = run.match(new RegExp(LIST_TAG, "gi")) ?? [];
    for (const tag of tags) {
      if (/^\[list/i.test(tag)) {
        depth++;
      } else if (tag !== "[*]") {
        depth = Math.max(0, depth - 1);
        closersLeft--;
      }
    }
    if (offset + run.length === text.length) {
      return "";
    }
    const level = Math.min(depth, closersLeft);
    if (tags.at(-1) === "[*]") {
      return `\n${"  ".repeat(Math.max(0, level - 1))}- `;
    }
    return level > 0 ? "\n" : "\n\n";
  });
}

export function bbcodeToText(text: string): string {
  if (!text.includes("[")) {
    return text;
  }
  const isBlock = (name: string) => BLOCKS.includes(name.toLowerCase());
  const closers = new Map<string, number>();
  const lastCloser = (whole: string, name: string) => {
    const at = closers.get(name) ?? whole.toLowerCase().lastIndexOf(`[/${name}]`);
    closers.set(name, at);
    return at;
  };
  const inline = text
    .replace(MEDIA_RE, "")
    .replace(BROKEN_RE, "")
    .replace(ADDRESS_THEN_TEXT_RE, " ")
    .replace(OPEN_RE, (tag: string, name: string, value: string, offset: number, whole: string) => {
      const mayBeText = !PLAIN.includes(name.toLowerCase()) || whole.startsWith("(http", offset + tag.length);
      if (!value && mayBeText && lastCloser(whole, name.toLowerCase()) < offset) {
        return tag;
      }
      // Blocks are on lines of their own, also when typed right behind a word.
      return isBlock(name) && /[\w.:!?]/.test(whole[offset - 1] ?? "") ? "\n" : "";
    })
    .replace(CLOSE_RE, (tag: string, name: string, offset: number, whole: string) =>
      isBlock(name) && /\w/.test(whole[offset + tag.length] ?? "") ? "\n" : "",
    )
    // The start of a tag the text ends in: "[", "[/UR", "[*"
    .replace(/\[(?:\*|\/?([a-z_]*))\s*$/i, (tag: string, name = "") =>
      [...PLAIN, ...WORDS, ...BLOCKS, ...MEDIA].some((n) => n.startsWith(name.toLowerCase())) ? "" : tag,
    );
  return listsToBullets(inline).trim();
}
