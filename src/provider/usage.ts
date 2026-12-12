/** Whether an eSIM has been used, in our own words. */
export const USAGES = ['unused', 'unclear', 'used'] as const;
export type Usage = (typeof USAGES)[number];

/** It has connected. A terminated order must have been in use. */
const CONNECTED = ['ACTIVATED', 'INUSE', 'USED', 'TERMINATION'];
/** Still on its way to a phone. The webhooks and the order lookup use different words. */
const NOT_INSTALLED = ['Released', 'ungenerated', 'nodownload'];

/** Statuses after which an eSIM cannot be used any more. */
export const ENDED = ['EXPIRED', 'ABANDON', 'TERMINATION'];
export const IN_USE = 'INUSE';

/** What the provider's order status and profile state say; anything it does not say is unclear. */
export function esimUsage(orderStatus: string | null, profileState: string | null): Usage {
  if (orderStatus && CONNECTED.includes(orderStatus)) return 'used';
  const notActive = orderStatus === null || orderStatus === 'NOTACTIVE';
  return notActive && profileState && NOT_INSTALLED.includes(profileState) ? 'unused' : 'unclear';
}
