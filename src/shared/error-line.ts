/**
 * An error in one line, to keep for an admin: the rest of a database error can hold the values it
 * was saving. Never empty: an error without a message is kept by its name.
 */
export function errorLine(error: unknown): string {
  if (!(error instanceof Error)) return 'Unknown error';
  return error.message.trim().split('\n')[0] || error.name || 'Unknown error';
}
