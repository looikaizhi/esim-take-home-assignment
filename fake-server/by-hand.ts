/**
 * What the fakes take from a person trying the system by hand, under /fake/: never the platforms'
 * or the provider's own interface. A request that makes no sense is answered 400, saying why.
 */
export class ByHandMistake extends Error {}

type Body = Record<string, unknown>;

/** Does the work of a request by hand, on its JSON body; a request that makes no sense is answered 400. */
export async function byHandAnswer<T>(json: unknown, work: (body: Body) => Promise<T>): Promise<T | { status: 400; body: { error: string; message: string } }> {
  try {
    if (json === null || typeof json !== 'object' || Array.isArray(json)) throw new ByHandMistake('The body must be a JSON object');
    return await work(json as Body);
  } catch (error) {
    if (error instanceof ByHandMistake) return { status: 400, body: { error: 'fake_request', message: error.message } };
    throw error;
  }
}

export function field(body: Body, name: string, otherwise?: string): string {
  const value = body[name];
  if (value === undefined || value === null || value === '') {
    if (otherwise !== undefined) return otherwise;
    throw new ByHandMistake(`${name} is missing`);
  }
  if (typeof value !== 'string' && typeof value !== 'number') throw new ByHandMistake(`${name} must be text`);
  return String(value);
}

export function oneOf<T extends string>(body: Body, name: string, allowed: readonly T[], otherwise?: string): T {
  const value = field(body, name, otherwise);
  if (!allowed.includes(value as T)) throw new ByHandMistake(`${name} must be one of ${allowed.join(', ')}`);
  return value as T;
}

/** A whole number of at least 1. */
export function count(body: Body, name: string, otherwise: number): number {
  const value = body[name] ?? otherwise;
  if (!Number.isInteger(value) || (value as number) < 1) throw new ByHandMistake(`${name} must be a whole number of at least 1`);
  return value as number;
}

/** An amount of money, as a number or as text such as "14.88". */
export function amount(body: Body, name: string, otherwise?: number): number {
  const value = body[name] ?? otherwise;
  const number = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
  if (typeof number !== 'number' || !Number.isFinite(number)) throw new ByHandMistake(`${name} must be an amount, such as 14.88`);
  return number;
}

/**
 * What a buyer orders: { sku, quantity, price }, or { lines: [{ sku, quantity, price }, ...] }. The
 * price is the one published unless given.
 */
export function linesOf(body: Body): { sku: string; quantity: number; price?: number }[] {
  const line = (one: Body) => ({ sku: field(one, 'sku'), quantity: count(one, 'quantity', 1), ...(one.price === undefined ? {} : { price: amount(one, 'price') }) });
  if (body.lines === undefined) return [line(body)];
  if (!Array.isArray(body.lines) || body.lines.length === 0) throw new ByHandMistake('lines must be a list of { sku, quantity, price }');
  return body.lines.map((one: unknown) => {
    if (one === null || typeof one !== 'object') throw new ByHandMistake('lines must be a list of { sku, quantity, price }');
    return line(one as Body);
  });
}
