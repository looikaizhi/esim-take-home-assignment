import { z } from 'zod';

/** What somebody sends to ask for a refund, or to open one. */
export const refundRequest = z.object({
  /** Sent again, it is the same request. */
  requestId: z.string().min(1).max(64),
  cards: z
    .array(z.string().min(1))
    .min(1)
    .refine((cards) => new Set(cards).size === cards.length, 'a card can be picked once'),
  reason: z.string().max(500).nullish(),
});
