import type { z } from "zod";
import { HTTPException } from "hono/http-exception";

export async function readJson<T>(
  request: Request | Response,
  schema: z.ZodType<T>,
  maxBytes: number,
) {
  if (request.headers.get("content-type")?.split(";")[0]?.trim() !== "application/json")
    throw new HTTPException(415);
  const stream = request.body?.getReader();
  if (!stream) throw new HTTPException(400);
  const bytes = new Uint8Array(maxBytes);
  let length = 0;
  try {
    for (;;) {
      const chunk = await stream.read();
      if (chunk.done) break;
      const value: unknown = chunk.value;
      if (!(value instanceof Uint8Array)) throw new HTTPException(400);
      if (length + value.byteLength > maxBytes) {
        await stream.cancel();
        throw new HTTPException(413);
      }
      bytes.set(value, length);
      length += value.byteLength;
    }
  } finally {
    stream.releaseLock();
  }
  let payload: unknown;
  try {
    payload = JSON.parse(
      new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(bytes.subarray(0, length)),
    );
  } catch {
    throw new HTTPException(400);
  }
  const result = schema.safeParse(payload);
  if (!result.success) throw new HTTPException(400);
  return result.data;
}
