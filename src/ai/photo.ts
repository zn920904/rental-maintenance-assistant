import "server-only";
import { findAppliance, type Appliance } from "@/domain/appliances";
import type { ImageType } from "@/domain/image";
import { emergencyOf, type SafetyAnswers } from "@/domain/triage";
import type { Jurisdiction } from "@/domain/types";
import { ask, type Usage } from "./ask";
import { guardText } from "./guard";
import type { ChatModel } from "./model";
import { PhotoOutput } from "./output";
import { PROMPTS } from "./prompts/compose";
import { suspicionsIn } from "./untrusted";

export const PHOTO_PROMPT = PROMPTS.photo_reading;

// One paid call. It returns what the model saw, which is not yet a fact.
export async function askAboutPhoto(
  chat: ChatModel,
  photo: { bytes: Uint8Array; type: ImageType },
  signal: AbortSignal,
): Promise<{ output: PhotoOutput; usage: Usage }> {
  return ask(chat, {
    prompt: PHOTO_PROMPT,
    messages: [
      {
        role: "user",
        // The image first, as Anthropic advises. Bytes only: a link would make this server open it.
        content: [
          { type: "file", data: { type: "data", data: photo.bytes }, mediaType: photo.type },
          { type: "text", text: "Read this photo." },
        ],
      },
    ],
    schema: PhotoOutput,
    maxOutputTokens: 400,
    signal,
  });
}

// Somebody can print instructions on a label, and the model copies what it reads. A text with
// anything suspicious in it is dropped as a whole, because the tenant can describe it better.
const ordinary = (text: string | null) => {
  if (!text) return null;
  const odd = [...guardText(text).findings, ...suspicionsIn(text)];
  return odd.length > 0 ? null : text;
};
const shaped = (text: string | null, shape: RegExp) => (text && shape.test(text) ? ordinary(text) : null);

// The words of a photo that may reach the tenant. A serial number is only compared, never shown.
const wordsOf = ({ summary, brand, model, serial, errorCode }: PhotoOutput) => ({
  summary: ordinary(summary),
  brand: shaped(brand, /^[\p{L}\d][\p{L}\d &.'-]{0,29}$/u),
  model: shaped(model, /^(?=.*\d)[\p{L}\d][\p{L}\d /._-]{0,29}$/u),
  serial,
  errorCode: shaped(errorCode, /^[A-Z\d][A-Z\d .-]{0,9}$/i),
});

export function droppedFrom(output: PhotoOutput) {
  const kept = wordsOf(output);
  return (Object.keys(kept) as (keyof typeof kept)[]).filter((field) => output[field] && !kept[field]);
}

type Home = { jurisdiction: Jurisdiction; timeZone: string };

// Checks what the model saw. `draftText` is a proposal: it counts only after the tenant sends it.
export function checkPhoto(
  output: PhotoOutput,
  { safety, home, appliances }: { safety: SafetyAnswers; home: Home; appliances: Appliance[] },
  now = new Date(),
) {
  const { readable, danger } = output;
  const words = wordsOf(output);
  const summary = readable ? words.summary : null;
  const label = readable ? words : { brand: null, model: null, serial: null, errorCode: null };
  const { appliance, match } = findAppliance(label, appliances);

  const product = appliance
    ? `${appliance.name}: ${appliance.brand} ${appliance.model}.`
    : [label.brand, label.model].some(Boolean) &&
      `The label says ${[label.brand, label.model].filter(Boolean).join(" ")}.`;
  const code = label.errorCode && `The display shows ${label.errorCode}.`;
  const draftText = [summary, product, code].filter(Boolean).join(" ") || null;

  // A danger counts even in an unreadable photo: smoke makes a photo hard to read.
  const answers = danger ? { ...safety, [danger]: true } : safety;
  const emergency = emergencyOf({ description: (readable && output.summary) || "", safety: answers, ...home, now });

  return {
    readable,
    draftText,
    // Without the serial number, because whoever has the link of a conversation can see this.
    appliance: appliance && { id: appliance.id, name: appliance.name, brand: appliance.brand, model: appliance.model },
    applianceMatch: match,
    emergency,
  };
}
