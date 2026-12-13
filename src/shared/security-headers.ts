interface HttpRequest {
  secure: boolean;
  headers: Record<string, unknown>;
}
interface HttpResponse {
  setHeader(name: string, value: string): void;
  removeHeader(name: string): void;
}

/** Directly, or through a proxy that says so. */
export const isHttps = (request: HttpRequest) => request.secure || request.headers['x-forwarded-proto'] === 'https';

/**
 * On every answer, the admin pages' files included: no other site may show our pages in a frame,
 * where it could trick a click; a browser takes each answer as the type it says; the framework is
 * not named; and a browser that came over HTTPS comes back only over HTTPS.
 */
export function securityHeaders(request: HttpRequest, response: HttpResponse, next?: () => void): void {
  response.removeHeader('X-Powered-By');
  response.setHeader('X-Frame-Options', 'DENY');
  response.setHeader('Content-Security-Policy', "frame-ancestors 'none'");
  response.setHeader('X-Content-Type-Options', 'nosniff');
  if (isHttps(request)) response.setHeader('Strict-Transport-Security', 'max-age=31536000');
  next?.();
}
