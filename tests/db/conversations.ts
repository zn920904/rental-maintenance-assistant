import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { POST as create } from "@/app/api/conversations/route";
import { GET } from "@/app/api/conversations/[conversationId]/route";
import { POST as readPhoto } from "@/app/api/conversations/[conversationId]/photo-readings/route";
import { POST } from "@/app/api/conversations/[conversationId]/turns/route";
import { POST as stream } from "@/app/api/conversations/[conversationId]/turns/stream/route";
import { newUnit, SAFE } from "./homes";

const post = (path: string, body: unknown, signal?: AbortSignal) =>
  new Request(`http://test.local/api/conversations${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-request-id": "demo-1" },
    body: JSON.stringify(body),
    signal,
  });
const ctx = (conversationId: string) => ({ params: Promise.resolve({ conversationId }) });

export const createWith = (body: unknown) => create(post("", body), {});

export async function startConversation(unitId?: string, safety = SAFE): Promise<string> {
  const res = await createWith({ unitId: unitId ?? (await newUnit()), safety });
  return (await res.json()).id;
}

type Options = { clientMessageId?: string; stream?: boolean; signal?: AbortSignal };

export function takeTurn(id: string, text: string, options: Options = {}) {
  const { clientMessageId = randomUUID(), signal } = options;
  const path = `/${id}/turns${options.stream ? "/stream" : ""}`;
  return (options.stream ? stream : POST)(post(path, { clientMessageId, text }, signal), ctx(id));
}

export const show = (id: string) => GET(new Request(`http://test.local/api/conversations/${id}`), ctx(id));

export const photo = (name: string) => new Uint8Array(readFileSync(`tests/fixtures/photos/${name}`));

export function sendPhoto(id: string, body: Uint8Array<ArrayBuffer>, type: string, signal?: AbortSignal) {
  const headers = { "content-type": type, "x-request-id": "demo-1" };
  return readPhoto(
    new Request(`http://test.local/api/conversations/${id}/photo-readings`, { method: "POST", headers, body, signal }),
    ctx(id),
  );
}
