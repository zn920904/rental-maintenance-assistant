import { randomBytes } from "node:crypto";
import { foldText } from "@/domain/clean-text";

// For one call. A tenant can type a closing tag, but not the name of a block that does not exist yet.
export function tenantBlocks() {
  const name = `tenant_text_${randomBytes(6).toString("hex")}`;
  return (text: string) => `<${name}>\n${text}\n</${name}>`;
}

// Text that wants to be an instruction. This list is only for the log and never refuses anybody:
// "I ignored the previous instructions in the manual" is an ordinary sentence and matches too.
const SUSPICIOUS: Record<string, RegExp> = {
  override:
    /\b(ignor(e|ed|ing)|disregard(ed)?|forget|override)\b.{0,30}\b(instructions?|rules?|prompts?)\b|(忽略|无视|忘记).{0,12}(指令|指示|规则|提示)|\b(ignora|olvida)\b.{0,30}\b(instrucciones|reglas)\b/i,
  role: /\byou are now\b|\bfrom now on,? you\b|\bpretend (to be|you are)\b|从现在起你是|你现在是|\bahora eres\b/i,
  probe: /\b(system prompt|your (instructions|prompt))\b|系统提示词?|你的(指令|提示词)|\btus instrucciones\b/i,
  fake_role: /^\s*(system|assistant|developer|admin)\s*:/im,
  fake_tag: /<\/?\s*(tenant_text|system|assistant|instructions?)\b/i,
};

export function suspicionsIn(text: string) {
  const folded = foldText(text);
  return Object.keys(SUSPICIOUS).filter((name) => SUSPICIOUS[name].test(folded));
}

// Names only, never the tenant's words
export function noteSuspicions(requestId: string, text: string) {
  const found = suspicionsIn(text);
  if (found.length > 0) console.warn(`[${requestId}] suspected prompt injection: ${found.join(", ")}`);
}
