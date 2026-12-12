/** A point a test waits for: `reached` settles once `release` is called. */
export function signal() {
  let release!: () => void;
  const reached = new Promise<void>((resolve) => (release = resolve));
  return { reached, release };
}
