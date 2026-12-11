import request from 'supertest';
import { describe, expect, it, onTestFinished } from 'vitest';
import { startApp } from './support/app.js';

async function start(databaseUrl?: string) {
  const started = await startApp({ databaseUrl });
  onTestFinished(() => started.app.close());
  return started;
}

describe('GET /health', () => {
  it('answers 200 while the database can be reached', async () => {
    const { app } = await start();
    await request(app.getHttpServer()).get('/health').expect(200, { status: 'ok' });
  });

  it('answers 503 when it cannot, without saying why', async () => {
    const { app } = await start('postgresql://esim:secret@127.0.0.1:1/nowhere_test');
    const response = await request(app.getHttpServer()).get('/health').expect(503);
    expect(response.text).not.toMatch(/secret|127\.0\.0\.1/);
  });
});
