// Characters that nobody can see, but that a model reads and that hide a word from a filter: control
// characters, zero-width spaces, marks that change the direction, and "tags", which can spell a
// whole hidden sentence.
const INVISIBLE =
  /[\0-\x08\x0B\x0C\x0E-\x1F\x7F-\x9F\u00AD\u034F\u061C\u115F\u1160\u17B4\u17B5\u180B-\u180F\u200B\u200E\u200F\u202A-\u202E\u2060-\u206F\u3164\uFEFF\uFFA0\uFFF9-\uFFFB\u{E0000}-\u{E0FFF}]/gu;
// They choose how the character before them looks. Only one after an emoji has a purpose here.
const STRAY_SELECTOR = /(?<!\p{Emoji})[\uFE00-\uFE0F]|[\uFE00-\uFE0D]/gu;
// They build an emoji like 👩‍🔧, and Persian needs them. Anywhere else they only split a word.
const STRAY_JOINER = /(?<![^\0-\x7F\u200C\u200D])[\u200C\u200D]|[\u200C\u200D](?![^\0-\x7F\u200C\u200D])/gu;

// What the tenant could see, and nothing else. This is what gets stored.
export const cleanText = (text: string) =>
  text
    .replace(/\r\n?/g, "\n")
    .replace(INVISIBLE, "")
    .replace(STRAY_SELECTOR, "")
    .replace(STRAY_JOINER, "")
    .normalize("NFC")
    .replace(/\n{4,}/g, "\n\n\n")
    .trim();

// Only for looking for words, never stored or shown: "ＧＡＳ" becomes "GAS", but "2½" becomes "21⁄2".
export const foldText = (text: string) => cleanText(text).replace(/[\u200C\u200D]/g, "").normalize("NFKC");
