import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { describe, expect, it, onTestFinished } from 'vitest';
import { AdminSessions } from '../src/admin/admin-sessions.js';
import { startApp, testAdminPassword } from './support/app.js';
import { useTestDatabase } from './support/database.js';

useTestDatabase();
const HOUR = 60 * 60 * 1000;

async function start() {
  const started = await startApp();
  onTestFinished(() => started.app.close());
  const api = () => request(started.app.getHttpServer());
  const check = (cookie: string) => api().get('/admin/api/session').set('cookie', cookie);
  return { ...started, api, logIn: (password: unknown) => api().post('/admin/api/session').send({ password }), check };
}
const cookieOf = (response: { headers: Record<string, unknown> }) => (response.headers['set-cookie'] as string[])[0]!;

/** Every address of the admin pages' API, as the application serves it. */
function adminRoutes(app: INestApplication): { method: string; path: string }[] {
  const { stack } = app.getHttpAdapter().getInstance().router as {
    stack: { route?: { path: string; methods: Record<string, boolean> } }[];
  };
  return stack
    .flatMap(({ route }) => (route ? Object.keys(route.methods).map((method) => ({ method, path: route.path })) : []))
    .filter(({ path }) => path.startsWith('/admin'));
}

describe("the admin's session", () => {
  it('is needed for everything but logging in and out, and coming back from Shopee or Lazada', async () => {
    const app = await start();
    const guarded = adminRoutes(app.app).filter(
      ({ method, path }) =>
        !(method === 'post' && ['/admin/api/session', '/admin/api/session/end'].includes(path)) &&
        // Its signed state shows that an admin started it: see test/shopee.spec.ts and test/lazada.spec.ts.
        !['/admin/shopee/authorized', '/admin/lazada/authorized'].includes(path),
    );

    expect(guarded.length).toBeGreaterThan(20);
    for (const { method, path } of guarded) {
      const response = await app.api()[method as 'get' | 'post'](path.replace(':id', 'some-id')).send({});
      expect([method, path, response.status, response.body.message]).toEqual([method, path, 401, 'Unauthorized']);
    }
  });

  it('is opened by the password, in a cookie that scripts cannot read and other sites cannot use', async () => {
    const app = await start();

    const cookie = cookieOf(await app.logIn(testAdminPassword).expect(204));

    expect(cookie).toMatch(/^admin_session=\d+\.[\w-]+; Max-Age=43200; Path=\/admin; HttpOnly; SameSite=Strict$/);
    await app.check(cookie).expect(204);
    const overHttps = await app.logIn(testAdminPassword).set('x-forwarded-proto', 'https').expect(204);
    expect(cookieOf(overHttps)).toMatch(/; Secure$/);
  });

  it.each([['wrong'], [''], [null], [testAdminPassword + ' ']])('is not opened by %j', async (password) => {
    const app = await start();
    const response = await app.logIn(password);

    expect([400, 401]).toContain(response.status);
    expect(response.headers['set-cookie']).toBeUndefined();
  });

  it('ends after 12 hours', async () => {
    const app = await start();
    const cookie = cookieOf(await app.logIn(testAdminPassword));

    app.clock.advance(12 * HOUR - 1);
    await app.check(cookie).expect(204);
    app.clock.advance(1);
    await app.check(cookie).expect(401);
  });

  it('ends when the admin logs out', async () => {
    const app = await start();
    const cookie = cookieOf(await app.api().post('/admin/api/session/end').expect(204));

    expect(cookie).toMatch(/^admin_session=; Max-Age=0; Path=\/admin;/);
  });

  it('cannot be forged', async () => {
    const app = await start();
    const [, ends, signature] = /admin_session=(\d+)\.([\w-]+)/.exec(cookieOf(await app.logIn(testAdminPassword)))!;

    await app.check(`other=1; admin_session=${ends}.${signature}`).expect(204);
    for (const forged of [`${Number(ends) + 1}.${signature}`, `${ends}.`, `${ends}`, `${ends}.${signature}x`, '']) {
      await app.check(`admin_session=${forged}`).expect(401);
    }
  });

  it('takes no more than 10 wrong passwords in 15 minutes from one address', async () => {
    const app = await start();
    for (let i = 0; i < 10; i++) await app.logIn('wrong').expect(401);

    await app.logIn(testAdminPassword).expect(429);
    app.clock.advance(15 * 60 * 1000);
    await app.logIn(testAdminPassword).expect(204);
  });

  it('takes a password only as JSON, so that a form on another site can neither log in nor lock the admin out', async () => {
    const app = await start();
    const post = () => app.api().post('/admin/api/session');
    for (let i = 0; i < 10; i++) await post().type('form').send({ password: 'wrong' }).expect(415);
    await post().type('form').send({ password: testAdminPassword }).expect(415);
    await post().set('content-type', 'text/plain').send(JSON.stringify({ password: 'wrong' })).expect(415);

    await app.logIn(testAdminPassword).expect(204);
  });

  it('remembers the wrong passwords of the 10 000 addresses that sent one last, so that it never runs out of memory', async () => {
    const app = await start();
    const sessions = app.app.get(AdminSessions);
    for (let i = 0; i < 10; i++) sessions.logIn('wrong', 'first', false);
    expect(sessions.logIn(testAdminPassword, 'first', false)).toBe('too many tries');

    for (let i = 0; i < 9_999; i++) sessions.logIn('wrong', `other-${i}`, false);
    expect(sessions.logIn(testAdminPassword, 'first', false)).toBe('too many tries'); // still one of the 10 000
    sessions.logIn('wrong', 'one-more', false);
    expect(sessions.logIn(testAdminPassword, 'first', false)).toEqual({ cookie: expect.any(String) });
  });
});
