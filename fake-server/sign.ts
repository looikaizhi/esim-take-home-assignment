import { createHash } from 'node:crypto';

/**
 * Signs a body as the provider document describes. Written apart from src/provider/signature.ts,
 * so that a mistake in the system's signature code cannot hide behind the same mistake here.
 */
export function signBody(body: Record<string, unknown>, secret: string): string {
  const pairs: string[] = [];
  const walk = (prefix: string, value: unknown) => {
    if (Array.isArray(value)) value.forEach((item, index) => walk(`${prefix}.${index}`, item));
    else if (value && typeof value === 'object') {
      for (const key of Object.keys(value)) walk(prefix ? `${prefix}.${key}` : key, (value as never)[key]);
    } else if (value !== null && value !== undefined && value !== '') pairs.push(prefix + value);
  };
  walk('', body);
  pairs.sort();
  const sign = createHash('md5').update(`${secret}${pairs.join('')}${secret}`).digest('hex');
  return JSON.stringify({ ...body, sign });
}
