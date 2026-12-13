import { createHash, timingSafeEqual } from 'node:crypto';

/**
 * The provider's signature: every field but `sign`, flattened with dot paths, skipping null and
 * empty values (0 and false stay). Each becomes key + value; these are sorted and joined, then
 * md5(secret + joined + secret). The provider leaves arrays open: we use the position as a key
 * (data.list.0.iccid), which extends the dot-path rule and keeps every value distinct.
 */
export function providerSignature(body: Record<string, unknown>, secret: string): string {
  return createHash('md5').update(secret + signedText(body) + secret).digest('hex');
}

/**
 * The key an event is kept under: of what the signature covers. Spacing, the order of fields and
 * empty values change nothing that is signed, so they cannot make an event new.
 */
export function providerEventKey(body: Record<string, unknown>): string {
  return createHash('sha256').update(signedText(body)).digest('hex');
}

function signedText(body: Record<string, unknown>): string {
  const { sign: _, ...fields } = body;
  return flatten(fields, '').sort().join('');
}

/** Checks the signature of a raw request body, before anything else reads it. */
export function verifyProviderSignature(rawBody: string, secret: string): boolean {
  let body: unknown;
  try {
    body = JSON.parse(rawBody);
  } catch {
    return false;
  }
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return false;
  const given = (body as Record<string, unknown>).sign;
  if (typeof given !== 'string') return false;
  let expected: string;
  try {
    expected = providerSignature(body as Record<string, unknown>, secret);
  } catch {
    return false; // nested deeper than any body of the provider's
  }
  return given.length === expected.length && timingSafeEqual(Buffer.from(given), Buffer.from(expected));
}

/** Deeper than any body of the provider's, which is a few levels: so never deeper than the call stack goes. */
const MAX_DEPTH = 32;

function flatten(value: unknown, path: string, depth = 0): string[] {
  if (value === null || value === undefined || value === '') return [];
  if (typeof value === 'object') {
    if (depth >= MAX_DEPTH) throw new Error(`Nested deeper than ${MAX_DEPTH}`);
    return Object.entries(value).flatMap(([key, item]) => flatten(item, path ? `${path}.${key}` : key, depth + 1));
  }
  return [`${path}${String(value)}`];
}
