import "server-only";
import { findAppliance, type Appliance } from "@/domain/appliances";
import type { ImageType } from "@/domain/image";
import { safetyInstructions, triage, type SafetyAnswers } from "@/domain/triage";
import type { Jurisdiction } from "@/domain/types";
import { ask, type Usage } from "./ask";
import type { ChatModel } from "./model";
import { PhotoOutput } from "./output";
import { PROMPTS } from "./prompts/compose";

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

type Home = { jurisdiction: Jurisdiction; timeZone: string };

// Checks what the model saw. `draftText` is a proposal: it counts only after the tenant sends it.
export function checkPhoto(
  output: PhotoOutput,
  { safety, home, appliances }: { safety: SafetyAnswers; home: Home; appliances: Appliance[] },
  now = new Date(),
) {
  const { readable, danger } = output;
  const summary = readable ? output.summary : null;
  const label = readable ? output : { brand: null, model: null, serial: null, errorCode: null };
  const { appliance, match } = findAppliance(label, appliances);

  const product = appliance
    ? `${appliance.name}: ${appliance.brand} ${appliance.model}.`
    : [label.brand, label.model].some(Boolean) &&
      `The label says ${[label.brand, label.model].filter(Boolean).join(" ")}.`;
  const code = label.errorCode && `The display shows ${label.errorCode}.`;
  const draftText = [summary, product, code].filter(Boolean).join(" ") || null;

  // A danger counts even in an unreadable photo: smoke makes a photo hard to read.
  const answers = danger ? { ...safety, [danger]: true } : safety;
  const result = triage({ category: "other", description: summary ?? "", safety: answers, ...home, now });
  const emergency =
    result.severity === "emergency"
      ? {
          safetyInstructions: safetyInstructions(result.triggers),
          category: result.category,
          safety: { ...answers, ...Object.fromEntries(result.triggers.map((t) => [t, true])) },
        }
      : null;

  return {
    readable,
    draftText,
    // Without the serial number, because whoever has the link of a conversation can see this.
    appliance: appliance && { id: appliance.id, name: appliance.name, brand: appliance.brand, model: appliance.model },
    applianceMatch: match,
    emergency,
  };
}
