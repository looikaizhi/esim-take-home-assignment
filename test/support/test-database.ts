/** Returns the URL, or throws: tests empty their database, so they only ever run on a *_test one. */
export function requireTestDatabase(url: string | undefined): string {
  if (!url) throw new Error('TEST_DATABASE_URL is missing. See .env.example.');
  const name = new URL(url).pathname.slice(1);
  if (!name.endsWith('_test')) {
    throw new Error(`Refusing to run tests on database "${name}": its name must end in _test.`);
  }
  return url;
}
