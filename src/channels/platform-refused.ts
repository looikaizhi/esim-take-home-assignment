/** Shopee or Lazada answered with an error: it did not do what it was asked. */
export class PlatformRefused extends Error {
  constructor(
    readonly platform: string,
    readonly code: string,
    message: string,
  ) {
    super(`${platform} refused: ${code}${message ? ` (${message})` : ''}`);
  }
}
