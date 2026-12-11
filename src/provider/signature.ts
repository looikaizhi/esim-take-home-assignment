import { createHash, timingSafeEqual } from 'node:crypto';

/**
 * The provider's signature: every field but `sign`, flattened with dot paths, skipping null and
 * empty values (0 and false stay). Each becomes key + value; these are sorted and joined, then
 * md5(secret + joined + secret). The provider leaves arrays open: we use the position as a key
 * (data.list.0.iccid), which extends the dot-path rule and keeps every value distinct.
 */
export function providerSignature(body: Record<string, unknown>, secret: string): string {
  const { sign: _, ...fields } = body;
  const joined = flatten(fields, '').sort().join('');
  return createHash('md5').update(secret + joined + secret).digest('hex');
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
  const expected = providerSignature(body as Record<string, unknown>, secret);
  return given.length === expected.length && timingSafeEqual(Buffer.from(given), Buffer.from(expected));
}

function flatten(value: unknown, path: string): string[] {
  if (value === null || value === undefined || value === '') return [];
  if (typeof value === 'object') {
    return Object.entries(value).flatMap(([key, item]) => flatten(item, path ? `${path}.${key}` : key));
  }
  return [`${path}${String(value)}`];
}
