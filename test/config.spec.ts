import { describe, expect, it } from 'vitest';
import { loadConfig } from '../src/shared/config.js';

const complete = {
  DATABASE_URL: 'postgresql://esim:secret@127.0.0.1:5433/esim',
  PORT: '3100',
};

describe('loadConfig', () => {
  it('reads a complete environment', () => {
    expect(loadConfig(complete)).toEqual({
      databaseUrl: 'postgresql://esim:secret@127.0.0.1:5433/esim',
      port: 3100,
    });
  });

  it.each(['DATABASE_URL', 'PORT'])('names %s when it is missing or empty', (name) => {
    expect(() => loadConfig({ ...complete, [name]: undefined })).toThrow(`${name} is missing`);
    expect(() => loadConfig({ ...complete, [name]: '' })).toThrow(`${name} is missing`);
  });

  it('names every missing variable at once', () => {
    expect(() => loadConfig({})).toThrow(/DATABASE_URL is missing[^]*PORT is missing/);
  });

  it.each([
    ['DATABASE_URL', 'mysql://secret@host/db'],
    ['PORT', 'abc'],
    ['PORT', '99999'],
  ])('names %s when it is invalid, without printing its value', (name, value) => {
    const load = () => loadConfig({ ...complete, [name]: value });
    expect(load).toThrow(`${name} is invalid`);
    expect(load).not.toThrow(value);
  });
});
