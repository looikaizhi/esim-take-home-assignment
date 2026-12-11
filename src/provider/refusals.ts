/**
 * The provider's codes for a purchase that certainly bought nothing. Any other code may hide a
 * purchase, so it counts as an unknown result.
 */
const refusals: Record<string, Refusal> = {
  '5044': 'temporary', // no card available
  '4000': 'temporary', // provider error
  '4010': 'low-balance', // our balance is too low
  '4001': 'unbuyable', // product does not exist
  '4009': 'unbuyable', // no price configured
  '4013': 'unbuyable', // product not on sale
};

export type Refusal = 'temporary' | 'low-balance' | 'unbuyable';

/** What a refusal code means, or null when it is not a refusal we know. */
export function refusalOf(code: string | null): Refusal | null {
  return (code && refusals[code]) || null;
}

const reasons: Record<Refusal, string> = {
  temporary: 'the provider had no eSIM to sell, or had a problem',
  'low-balance': 'our balance at the provider is too low',
  unbuyable: 'the provider does not sell this product',
};

/** The same for an admin to read. */
export function refusalReason(code: string | null): string {
  const refusal = refusalOf(code);
  return refusal ? `${reasons[refusal]} (${code})` : `the provider did not sell it (${code ?? 'no reason given'})`;
}
