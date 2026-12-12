import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { testAdminPassword } from './app.js';

/** The admin pages' API, logged in. */
export async function logIn(app: INestApplication<App>) {
  const response = await request(app.getHttpServer()).post('/admin/api/session').send({ password: testAdminPassword }).expect(204);
  const cookie = (response.headers['set-cookie'] as unknown as string[])[0]!;
  const api = () => request(app.getHttpServer());
  return {
    get: (path: string) => api().get(`/admin/api/${path}`).set('cookie', cookie),
    post: (path: string, body: object = {}) => api().post(`/admin/api/${path}`).set('cookie', cookie).send(body),
  };
}

/**
 * Approves a website refund as the admin pages do: having looked at whether each card was used.
 * Expects this status in answer.
 */
export async function approveRefund(
  admin: Awaited<ReturnType<typeof logIn>>,
  refundId: string,
  status: number,
  amounts: Record<string, string> = {},
) {
  const usage = (await admin.get(`refunds/${refundId}/usage`).expect(200)).body as { cardId: string; usage: string }[];
  const seen = Object.fromEntries(usage.map((card) => [card.cardId, card.usage]));
  return admin.post(`refunds/${refundId}/approve`, { amounts, seen }).expect(status);
}
