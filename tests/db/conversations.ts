import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { POST as create } from "@/app/api/conversations/route";
import { GET } from "@/app/api/conversations/[conversationId]/route";
import { POST as announce } from "@/app/api/conversations/[conversationId]/photos/route";
import { POST as complete } from "@/app/api/conversations/[conversationId]/photos/[photoId]/complete/route";
import { POST as readPhoto } from "@/app/api/conversations/[conversationId]/photos/[photoId]/reading/route";
import { POST } from "@/app/api/conversations/[conversationId]/turns/route";
import { POST as stream } from "@/app/api/conversations/[conversationId]/turns/stream/route";
import { GET as view, PUT as upload } from "@/app/api/uploads/[...key]/route";
import { imageSizeOf, type ImageType } from "@/domain/image";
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

type Bytes = Uint8Array<ArrayBuffer>;
type Link = { url: string; headers: Record<string, string> };

export const announcement = (bytes: Bytes, type: ImageType) => ({ type, bytes: bytes.length, ...imageSizeOf(bytes, type)! });
export const announcePhoto = (id: string, body: unknown) => announce(post(`/${id}/photos`, body), ctx(id));

// What a browser sends to the storage
const keyCtx = (url: string) => ({ params: Promise.resolve({ key: new URL(url, "http://test.local").pathname.split("/").slice(3) }) });
export const put = ({ url, headers }: Link, body: Bytes) =>
  upload(new Request(`http://test.local${url}`, { method: "PUT", headers, body }), keyCtx(url));
export const open = (url: string) => view(new Request(`http://test.local${url}`), keyCtx(url));

const photoCtx = (conversationId: string, photoId: string) => ({ params: Promise.resolve({ conversationId, photoId }) });
export const completePhoto = (id: string, photoId: string) =>
  complete(post(`/${id}/photos/${photoId}/complete`, undefined), photoCtx(id, photoId));
export const readStored = (id: string, photoId: string, signal?: AbortSignal) =>
  readPhoto(post(`/${id}/photos/${photoId}/reading`, undefined, signal), photoCtx(id, photoId));

export async function storePhoto(id: string, bytes: Bytes, type: ImageType = "image/jpeg"): Promise<string> {
  const { id: photoId, upload } = await (await announcePhoto(id, announcement(bytes, type))).json();
  await put(upload, bytes);
  const res = await completePhoto(id, photoId);
  if (!res.ok) throw new Error(await res.text());
  return photoId;
}

export const sendPhoto = async (id: string, bytes: Bytes, type: ImageType, signal?: AbortSignal) =>
  readStored(id, await storePhoto(id, bytes, type), signal);
