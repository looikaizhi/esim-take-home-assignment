import { describe, expect, it } from 'vitest';
import { requireTestDatabase } from './support/test-database.js';

describe('test database guard', () => {
  it('accepts a database whose name ends in _test', () => {
    const url = 'postgresql://esim:secret@localhost:5433/esim_test?sslmode=disable';
    expect(requireTestDatabase(url)).toBe(url);
  });

  it.each([
    'postgresql://esim:secret@localhost:5433/esim',
    'postgresql://esim:secret@localhost:5433/esim?x=_test',
    'postgresql://esim_test:secret@localhost:5433/esim',
  ])('refuses %s, without printing the password', (url) => {
    expect(() => requireTestDatabase(url)).toThrow(/"esim".*_test/);
    expect(() => requireTestDatabase(url)).not.toThrow(/secret/);
  });

  it.each([undefined, ''])('says so when the variable is missing (%j)', (url) => {
    expect(() => requireTestDatabase(url)).toThrow('TEST_DATABASE_URL is missing');
  });
});
