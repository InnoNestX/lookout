import crypto from "node:crypto";

/**
 * Request signing for the publish API. This scheme is public by design
 * (docs/publish-api.md): a receiver in any language can verify it, and
 * knowing the rule is useless without the shared secret.
 *
 *   X-Lookout-Key        key id, so secrets can be rotated
 *   X-Lookout-Time       unix milliseconds
 *   X-Lookout-Nonce      random, single use
 *   X-Lookout-Signature  v1=<hex hmac-sha256>
 *
 * signed string: v1:{time}:{nonce}:{METHOD}:{path}:{sha256 hex of body}
 */
export const SIGNATURE_WINDOW_MS = 5 * 60_000;

export interface SignedHeaders {
  "X-Lookout-Key": string;
  "X-Lookout-Time": string;
  "X-Lookout-Nonce": string;
  "X-Lookout-Signature": string;
}

const sha256 = (value: string | Uint8Array) => crypto.createHash("sha256").update(value).digest("hex");

export function signingString(time: string, nonce: string, method: string, pathname: string, body: string | Uint8Array): string {
  return `v1:${time}:${nonce}:${method.toUpperCase()}:${pathname}:${sha256(body)}`;
}

export function signRequest(input: {
  secret: string;
  keyId: string;
  method: string;
  pathname: string;
  body: string | Uint8Array;
  now?: number;
  nonce?: string;
}): SignedHeaders {
  const time = String(input.now ?? Date.now());
  const nonce = input.nonce ?? crypto.randomUUID();
  const signature = crypto
    .createHmac("sha256", input.secret)
    .update(signingString(time, nonce, input.method, input.pathname, input.body))
    .digest("hex");
  return {
    "X-Lookout-Key": input.keyId,
    "X-Lookout-Time": time,
    "X-Lookout-Nonce": nonce,
    "X-Lookout-Signature": `v1=${signature}`,
  };
}

export type VerifyFailure = "missing" | "expired" | "mismatch";

/** Verifies a signed request. Replay protection (remembering nonces) is the receiver's job. */
export function verifyRequest(input: {
  secret: string;
  method: string;
  pathname: string;
  body: string | Uint8Array;
  headers: Record<string, string | undefined>;
  now?: number;
}): { ok: true; nonce: string } | { ok: false; reason: VerifyFailure } {
  const header = (name: string) => input.headers[name] ?? input.headers[name.toLowerCase()] ?? "";
  const time = header("X-Lookout-Time");
  const nonce = header("X-Lookout-Nonce");
  const given = header("X-Lookout-Signature").replace(/^v1=/, "");
  if (!time || !nonce || !given) return { ok: false, reason: "missing" };
  if (!Number.isFinite(Number(time)) || Math.abs((input.now ?? Date.now()) - Number(time)) > SIGNATURE_WINDOW_MS) {
    return { ok: false, reason: "expired" };
  }
  const expected = crypto
    .createHmac("sha256", input.secret)
    .update(signingString(time, nonce, input.method, input.pathname, input.body))
    .digest("hex");
  const a = Buffer.from(given, "utf8");
  const b = Buffer.from(expected, "utf8");
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return { ok: false, reason: "mismatch" };
  return { ok: true, nonce };
}
