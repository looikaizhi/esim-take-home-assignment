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
