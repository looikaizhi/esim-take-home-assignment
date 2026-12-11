/** An error in one line, to keep for an admin: the rest of a database error can hold the values it was saving. */
export function errorLine(error: unknown): string {
  return error instanceof Error ? (error.message.trim().split('\n')[0] ?? error.name) : 'Unknown error';
}
