import "server-only";
import { fromNodeProviderChain } from "@aws-sdk/credential-providers";
import { AwsClient, AwsV4Signer } from "aws4fetch";
import { StorageUnavailableError } from "@/domain/errors";
import { readLimited } from "@/http/input";
import { LINK_SECONDS, type PhotoStore } from "./store";

type Credentials = { accessKeyId: string; secretAccessKey: string; sessionToken?: string };
type Options = { bucket: string; region: string; credentials?: () => Promise<Credentials> };

const TIMEOUT_MS = 10_000;

export function createS3Store({ bucket, region, credentials = fromNodeProviderChain() }: Options): PhotoStore {
  const urlOf = (key: string) => `https://${bucket}.s3.${region}.amazonaws.com/${key}`;

  // Computed here, without a request to AWS.
  async function sign(method: "GET" | "PUT", key: string, headers: Record<string, string> = {}) {
    const { accessKeyId, secretAccessKey, sessionToken } = await credentials();
    const signer = new AwsV4Signer({
      accessKeyId, secretAccessKey, sessionToken, region, method, headers,
      service: "s3",
      url: `${urlOf(key)}?X-Amz-Expires=${LINK_SECONDS}`,
      signQuery: true,
      // Otherwise the type and the length are left out of the signature and could be changed.
      allHeaders: true,
    });
    return (await signer.sign()).url.toString();
  }

  async function request(method: "GET" | "DELETE", key: string) {
    const { accessKeyId, secretAccessKey, sessionToken } = await credentials();
    const client = new AwsClient({ accessKeyId, secretAccessKey, sessionToken, region, service: "s3", retries: 2 });
    const res = await client
      .fetch(urlOf(key), { method, signal: AbortSignal.timeout(TIMEOUT_MS) })
      .catch((err: unknown) => {
        throw new StorageUnavailableError(err instanceof Error ? err.name : "no answer");
      });
    if (res.status >= 500 || res.status === 429) throw new StorageUnavailableError(`status ${res.status}`);
    if (res.status === 404) return null;
    // A refusal is a mistake in our own setup, for example a missing permission.
    if (!res.ok) throw new Error(`photo storage refused ${method} with status ${res.status}`);
    return res;
  }

  return {
    async uploadLink(key, { type, bytes }) {
      // "If-None-Match: *" means create only, so a checked photo cannot be replaced afterwards.
      const headers = { "content-type": type, "if-none-match": "*" };
      const url = await sign("PUT", key, { ...headers, "content-length": String(bytes) });
      // A browser sets the length itself and does not let a page do it.
      return { url, method: "PUT", headers };
    },
    viewLink: (key) => sign("GET", key),
    async read(key, limit) {
      const res = await request("GET", key);
      return res && readLimited(res, limit);
    },
    async remove(key) {
      await request("DELETE", key);
    },
  };
}
