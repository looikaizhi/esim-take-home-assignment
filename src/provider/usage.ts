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

/**
 * How far along its life each status says an eSIM is, from not used to ended. A word not listed
 * stands where `null` is.
 */
const ORDER_STATUS_STEPS = [['NOTACTIVE'], null, ['ACTIVATED', 'INUSE'], ['USED'], ENDED];
const PROFILE_STATE_STEPS = [NOT_INSTALLED, null];

/**
 * The stored values that a status of the same time may replace: those no further along than it.
 * A notice and an answer read at that moment cannot be put in order, so a use, or an end, is never
 * hidden by a status that did not see it.
 */
export function sameTimeReplaces(kind: 'profile-changed' | 'order-status-changed', value: string): { in: string[] } | { notIn: string[] } {
  const steps = kind === 'profile-changed' ? PROFILE_STATE_STEPS : ORDER_STATUS_STEPS;
  const unlisted = steps.indexOf(null);
  const found = steps.findIndex((step) => step?.includes(value));
  const step = found === -1 ? unlisted : found;
  const words = (from: number, to: number) => steps.slice(from, to).flatMap((s) => s ?? []);
  // Below the unlisted words, only those listed below it; else anything but the listed ones further on.
  return step < unlisted ? { in: words(0, step + 1) } : { notIn: words(step + 1, steps.length) };
}
