import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { startFakeProvider, type FakeProvider } from '../fake-server/fake-provider.js';
import { HttpProviderGateway } from '../src/provider/http-provider.js';

let fake: FakeProvider;
let client: HttpProviderGateway;
const order = (key: string) => ({ productCode: 'A-0047-ES-AU-K7-MQ-D-3D/60D-1GB', channelOrderNo: `C-${key}`, idempotencyKey: key });

beforeEach(async () => {
  fake = await startFakeProvider({
    accountId: 'CHANNEL_001',
    secret: 'client-test-secret',
    callbackUrl: 'http://127.0.0.1:1/nowhere', // no webhooks in these tests
    lateAfterMs: 1_000,
  });
  fake.misbehave(); // nothing queued
  client = withTimeLimit(10_000); // as the system has it
});
/** A client that gives up on a call after this long. */
const withTimeLimit = (timeoutMs: number) =>
  new HttpProviderGateway({ baseUrl: fake.url, accountId: 'CHANNEL_001', secret: 'client-test-secret', timeoutMs });
afterEach(() => fake.close());

describe('the provider client', () => {
  it('reads every page of the product list, and ignores fields the catalogue file does not have', async () => {
    const products = await client.listProducts();

    expect(products).toHaveLength(570);
    expect(fake.stats.productPages).toBe(6); // 100 a page
    expect(new Set(products.map((p) => p.productCode)).size).toBe(570);
  });

  it('fails, rather than give part of the list, when a page cannot be read', async () => {
    fake.failProductPage(4);
    await expect(client.listProducts()).rejects.toThrow();
  });

  it('gets one token and uses it for every call', async () => {
    await client.createOrder(order('k1'));
    await client.createOrder(order('k2'));
    await client.findOrder('C-k1');

    expect(fake.stats.tokens).toBe(1);
  });

  it.each(['2003', '2004'] as const)('gets a new token when the provider refuses ours (%s), and makes the call once more', async (code) => {
    await client.createOrder(order('k1'));
    fake.expireToken(code);

    const answer = await client.createOrder(order('k2'));

    expect(answer).toEqual({ kind: 'accepted', providerOrderNo: fake.sales.get('k2')!.orderNo });
    expect(fake.stats.tokens).toBe(2);
  });

  it('buys once per key: the same key again gets the same order', async () => {
    const first = await client.createOrder(order('k1'));
    const again = await client.createOrder(order('k1'));

    expect(again).toEqual(first);
    expect(fake.sales.size).toBe(1);
  });

  it.each([
    ['a refusal we know (4010)', { reply: { code: '5000', subCode: '4010' } }, { kind: 'rejected', code: '4010' }],
    ['"still processing" (subCode 5000)', { reply: { code: '5000', subCode: '5000' } }, { kind: 'unknown', reason: 'Code 5000/5000' }],
    ['a code we do not know', { reply: { code: '7777' } }, { kind: 'unknown', reason: 'Code 7777' }],
    ['too many requests (0429)', { reply: { code: '0429' } }, { kind: 'unknown', reason: 'Code 0429' }],
    ['a server error', { httpStatus: 502 }, { kind: 'unknown', reason: 'HTTP 502' }],
  ] as const)('reads %s', async (_, misbehaviour, expected) => {
    fake.misbehave(misbehaviour);
    expect(await client.createOrder(order('k1'))).toEqual(expected);
  });

  it('reads no answer within the time limit', async () => {
    fake.misbehave('accept-then-time-out'); // answers after 1 s
    expect(await withTimeLimit(300).createOrder(order('k1'))).toEqual({ kind: 'unknown', reason: 'No answer within 300 ms' });
  });

  it('gets one new token when two calls find theirs expired at once', async () => {
    await client.createOrder(order('k1'));
    fake.expireToken();

    const answers = await Promise.all([client.createOrder(order('k2')), client.findOrder('C-k1')]);

    expect(answers[0]).toMatchObject({ kind: 'accepted' });
    expect(answers[1]).toMatchObject({ providerOrderNo: fake.sales.get('k1')!.orderNo });
    expect(fake.stats.tokens).toBe(2);
  });

  it('gives up within its time limit in all, however many requests a call takes', async () => {
    const client = withTimeLimit(1_000);
    await client.createOrder(order('k0'));
    // Each request answers within 1 s: refused (2003), a new token in 900 ms, the order in 900.
    // With a limit per request the call would take 1.8 s at least.
    fake.expireToken();
    fake.slowTokens(900);
    fake.options.lateAfterMs = 900;
    fake.misbehave('accept-then-time-out');
    const started = Date.now();

    expect(await client.createOrder(order('k1'))).toEqual({ kind: 'unknown', reason: 'No answer within 1000 ms' });
    expect(Date.now() - started).toBeLessThan(1_500);
  });

  it('cannot tell when the provider cannot be reached', async () => {
    await fake.close();
    expect(await client.createOrder(order('k1'))).toEqual({ kind: 'unknown', reason: 'Provider unreachable' });
    await expect(client.findOrder('C-k1')).rejects.toThrow('Provider unreachable');
    fake = await startFakeProvider(fake.options); // for afterEach
  });

  it('finds an order with its eSIM, and says when there is none', async () => {
    await client.createOrder(order('k1'));
    const sale = fake.sales.get('k1')!;

    expect(await client.findOrder('C-k1')).toEqual({
      providerOrderNo: sale.orderNo,
      esim: {
        iccid: sale.iccid,
        lpa: sale.lpa,
        imsi: `26003661512${sale.iccid.slice(-4)}`,
        msisdn: `83738${sale.iccid.slice(-4)}`,
        latestActivationAt: new Date('2026-03-16T04:00:03Z'),
      },
      orderStatus: 'NOTACTIVE',
      profileState: 'nodownload',
    });
    expect(await client.findOrder('C-nobody')).toBeNull();
  });

  it('ends a plan in use, and says when the card type or its state does not allow it', async () => {
    await client.createOrder(order('k1')); // a K7 card
    await client.createOrder({ ...order('k2'), productCode: 'A-0136-ES-AU-ab2-D-13D/60D-1GB' });
    const [k7, other] = [fake.sales.get('k1')!, fake.sales.get('k2')!];

    expect(await client.terminate(k7.orderNo, k7.iccid)).toBe('not-allowed'); // not in use yet
    void fake.setOrderStatus(k7.iccid, 'INUSE'); // its webhook goes nowhere here
    expect(await client.terminate(k7.orderNo, k7.iccid)).toBe('done');
    expect(await client.terminate(other.orderNo, other.iccid)).toBe('unsupported');
  });
});
