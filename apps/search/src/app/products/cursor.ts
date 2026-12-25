import { createHmac, timingSafeEqual } from "node:crypto";

export type Cursor = { sessionId: string; offset: number };

const CURSOR =
  /^([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\.(\d{1,3})\.([\w-]{43})$/;

const sign = (secret: string, payload: string) =>
  createHmac("sha256", secret)
    .update(`search-cursor:v1:${payload}`)
    .digest("base64url");

export function encodeCursor(secret: string, { sessionId, offset }: Cursor) {
  const payload = `${sessionId}.${offset}`;
  return `${payload}.${sign(secret, payload)}`;
}

/** Null when this service didn't sign it */
export function decodeCursor(secret: string, cursor: string): Cursor | null {
  const [, sessionId, offset, signature] = CURSOR.exec(cursor) ?? [];
  if (!sessionId || !offset || !signature) return null;
  const expected = sign(secret, `${sessionId}.${offset}`);
  if (!timingSafeEqual(Buffer.from(signature), Buffer.from(expected)))
    return null;
  return { sessionId, offset: Number(offset) };
}
