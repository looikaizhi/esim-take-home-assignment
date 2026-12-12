/**
 * The most eSIMs one order may have: a travel order has a few, a group's a few dozen. Our website
 * is refused more; a platform's order with more is kept, buys nothing, and waits for an admin.
 */
export const MAX_CARDS_PER_ORDER = 100;

export const TOO_MANY_CARDS = `An order may have at most ${MAX_CARDS_PER_ORDER} eSIMs`;

/** How many eSIMs an order's items come to. */
export const cardCount = (items: readonly { quantity: number }[]): number => items.reduce((sum, item) => sum + item.quantity, 0);
