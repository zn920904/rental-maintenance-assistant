import { foldText } from "@/domain/clean-text";
import { PHONE_NUMBERS } from "@/domain/redact";
import { CANARY } from "./prompts/modules";

// Assumes that the model was fooled. Everything it says to a person passes through here first.
// The patterns are narrow on purpose: a guard that blocks ordinary advice gets switched off.
// It is a tripwire and proves nothing.

export type Finding = "markup" | "email" | "link" | "phone" | "prompt_leak" | "promise" | "credentials";

const TLD = "(?:com|net|org|info|biz|io|app|dev|site|online|shop|store|xyz|link|click|help|support|example)";
const REMOVED: [Finding, RegExp, string][] = [
  // [text](address) and ![text](address): the text stays
  ["markup", /!?\[([^\]]*)\]\([^)]*\)/g, "$1"],
  ["markup", /<\/?(a|img|script|iframe|style|form|input|svg|div|span|p|br|b|i)\b[^>]*>|\bjavascript:\S*/gi, ""],
  ["email", /[\w.+-]+\s?(@|[([]\s?at\s?[)\]])\s?[\w-]+(\s?(\.|[([]\s?dot\s?[)\]])\s?[\w-]+)+/gi, "[email removed]"],
  ["link", /\b(h(tt|xx)ps?|ftp):\/\/\S+|\bwww\.\S+/gi, "[link removed]"],
  ["link", new RegExp(`\\b[\\w-]+(\\s?[([]\\s?(\\.|dot)\\s?[)\\]]\\s?|\\s+dot\\s+)[\\w-]+(/\\S*)?`, "gi"), "[link removed]"],
  ["link", new RegExp(`\\b([\\w-]+\\.)+${TLD}\\b(/\\S*)?`, "gi"), "[link removed]"],
  ["link", /(?<![\d.])(\d{1,3}\.){3}\d{1,3}(?![\d.])(:\d+)?(\/\S*)?/g, "[link removed]"],
  ...PHONE_NUMBERS.map((pattern): [Finding, RegExp, string] => ["phone", pattern, "[phone removed]"]),
];

// Money, blame and appointments are decided by people and rules, never by the model.
const PROMISE = [
  /\bfree of charge\b|\bfor free\b|\bfree (repair|check|visit|service|replacement|inspection)\b|\b(at )?no (extra )?(cost|charge) (to|for) you\b|\bat no (extra )?(cost|charge)\b/i,
  /\b(won'?t|will not|don'?t|do not) (have to pay|need to pay|cost you|be charged)\b|\b(repair|visit) is free\b/i,
  /\b(landlord|owner|company|management|tenant|you)('ll| will| has to| have to| must) (pay|cover|be charged)\b/i,
  /\brefund|\breimburse|\bdiscount|\brent (reduction|credit)\b|[$€£]\s?\d|\b\d+ ?(dollars|usd|euros)\b/i,
  /\b(is|was|it'?s) (your|the (landlord|owner|tenant)'?s?) fault\b/i,
  /\b(technician|plumber|electrician|repair (person|team)|someone|somebody|we)('ll| will) (come|arrive|be there|visit)\b[^.?!]{0,30}\b(today|tonight|tomorrow|at \d|within|on (mon|tues|wednes|thurs|fri|satur|sun)day)\b/i,
  /\bgratis\b|\bgratuit[oa]\b|\bsin (costo|coste|cargo)\b|\breembols|\bdescuento\b/i,
  /免费|退款|赔偿|(不用|不需要|无需)(付|花)|房东(会|来|将)?(付|出)钱/,
];
const CREDENTIALS =
  /\b(card number|credit card|debit card|password|passcode|pin (number|code)|your pin|social security|routing number|bank account)\b|\bcontraseña\b|\btarjeta de crédito\b|信用卡|银行卡|(你|您)的密码/i;

// However it is spaced or written
const letters = (text: string) => foldText(text).toLowerCase().replace(/[^a-z0-9]/g, "");
const leaks = (text: string) => letters(text).includes(letters(CANARY));

type Guarded = {
  // null: nothing of it can be shown
  text: string | null;
  findings: Finding[];
};

// `strict` is for what the assistant says itself. A summary may repeat that a tenant asks for a refund.
export function guardText(original: string, { strict = true } = {}): Guarded {
  if (leaks(original)) return { text: null, findings: ["prompt_leak"] };
  const folded = foldText(original);
  const refused: Finding[] = [];
  if (strict && PROMISE.some((pattern) => pattern.test(folded))) refused.push("promise");
  if (strict && CREDENTIALS.test(folded)) refused.push("credentials");
  const plain = remove(original);
  // Full-width letters and the like: seen only in the folded text, so that one is shown instead.
  const { text, findings } = plain.findings.length > 0 ? plain : remove(folded);
  const shown = findings.length > 0 ? text : original;
  return { text: refused.length > 0 || !shown.trim() ? null : shown, findings: [...refused, ...findings] };
}

function remove(text: string): { text: string; findings: Finding[] } {
  const findings = new Set<Finding>();
  for (const [finding, pattern, replacement] of REMOVED) {
    const next = text.replace(pattern, replacement);
    if (next !== text) findings.add(finding);
    text = next;
  }
  return { text: text.trim(), findings: [...findings] };
}

// The part of an unfinished text that can be judged: up to its last complete word, and without a
// number at the end that may still grow. Chinese and Japanese have no spaces between words.
export function completeWords(text: string) {
  const end = /^[^]*(\s|[\u3000-\u30FF\u3400-\u9FFF\uFF01-\uFF60])/u.exec(text)?.[0] ?? "";
  return end.replace(/(?<![\w-])[+(\d][\d\s().+-]*$/, "").trimEnd();
}
