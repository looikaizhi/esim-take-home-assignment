import { describe, expect, it } from 'vitest';
import { providerSignature, verifyProviderSignature } from '../src/provider/signature.js';
import { providerSecret, signed } from './support/fake-provider.js';

// Worked out apart from the code, with Python's hashlib.
const secret = 'test-secret';

describe('provider signature', () => {
  it('matches the example in the provider document', () => {
    // bar2foo1foo_bar3foobar4
    expect(providerSignature({ foo: 1, bar: 2, foo_bar: 3, foobar: 4, sign: 'x' }, secret)).toBe(
      '5791bdcda95c1a107c6bb9460ba976b2',
    );
  });

  it('sorts the key-and-value strings, not the keys', () => {
    // foobar1fooz; sorting by key would give foozfoobar1
    expect(providerSignature({ foo: 'z', foobar: '1' }, secret)).toBe('a4f98f3e25367ada33d60cea08af8963');
  });

  it('keeps 0 and false, skips empty values, and numbers array items by position', () => {
    // code0000 data.count0 data.list.0.iccid89 data.okfalse
    const body = {
      code: '0000',
      data: { count: 0, ok: false, note: '', gone: null, list: [{ iccid: '89' }], deep: {} },
      sign: 'x',
    };
    expect(providerSignature(body, secret)).toBe('797bc09576409c33caabf0ada4722dd0');
  });

  // Signed by the fake provider, whose signing code is written apart from ours.
  it('accepts a body signed with fields we do not know', () => {
    const raw = signed({ code: '0000', data: { added: 'later', list: [{ count: 0, ok: false }] } });
    expect(verifyProviderSignature(raw, providerSecret)).toBe(true);
  });

  it('rejects a body with one character changed', () => {
    const raw = signed({ code: '0000', data: { iccid: '8997250230000111194' } });
    expect(verifyProviderSignature(raw.replace('111194', '111195'), providerSecret)).toBe(false);
  });

  it.each([
    ['no signature', JSON.stringify({ code: '0000' })],
    ['a signature of the wrong length', JSON.stringify({ code: '0000', sign: 'abc' })],
    ['a body that is not JSON', '{"code":'],
    ['a list instead of an object', '[1,2]'],
  ])('rejects %s', (_, raw) => {
    expect(verifyProviderSignature(raw, secret)).toBe(false);
  });
});
