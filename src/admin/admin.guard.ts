import { Injectable, UnauthorizedException, type CanActivate, type ExecutionContext } from '@nestjs/common';
import { AdminSessions } from './admin-sessions.js';

/** Lets through only the admin, once logged in. */
@Injectable()
export class AdminGuard implements CanActivate {
  constructor(private readonly sessions: AdminSessions) {}

  canActivate(context: ExecutionContext): boolean {
    const http = context.switchToHttp();
    const { headers } = http.getRequest<{ headers: { cookie?: string } }>();
    if (!this.sessions.isOpen(headers.cookie)) throw new UnauthorizedException();
    http.getResponse<{ setHeader(name: string, value: string): void }>().setHeader('Cache-Control', 'no-store');
    return true;
  }
}
