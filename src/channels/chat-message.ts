import type { DeliverableCard } from './marketplace.js';

const MALAYSIA_MS = 8 * 60 * 60 * 1000;

/**
 * The chat message that delivers a card, the same on every platform. The chats are not written yet
 * (UnwrittenDelivery): today only the tests' in-memory platform sends it.
 */
export function chatMessage(card: DeliverableCard): string {
  const activateBy = new Date(card.latestActivationAt.getTime() + MALAYSIA_MS).toISOString().slice(0, 16).replace('T', ' ');
  return [
    `Your eSIM: ${card.label}`,
    `Plan: ${card.plan}`,
    `Activate by ${activateBy} (Malaysia time). The plan's days start from its first connection.`,
    `LPA: ${card.lpa}`,
  ].join('\n');
}
