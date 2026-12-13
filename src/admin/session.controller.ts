import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpException,
  HttpStatus,
  Post,
  Req,
  Res,
  UnauthorizedException,
  UnsupportedMediaTypeException,
  UseGuards,
} from '@nestjs/common';
import { z } from 'zod';
import { parseBody } from '../shared/parse-body.js';
import { isHttps } from '../shared/security-headers.js';
import { AdminGuard } from './admin.guard.js';
import { AdminSessions } from './admin-sessions.js';

interface HttpRequest {
  secure: boolean;
  ip: string;
  headers: Record<string, unknown>;
  is(type: string): string | false | null;
}
interface HttpResponse {
  setHeader(name: string, value: string): void;
}

const credentials = z.object({ password: z.string() });

@Controller('admin/api/session')
export class SessionController {
  constructor(private readonly sessions: AdminSessions) {}

  /** Whether the admin is logged in: answers 401 when not. */
  @Get()
  @HttpCode(204)
  @UseGuards(AdminGuard)
  check(): void {}

  @Post()
  @HttpCode(204)
  logIn(@Body() body: unknown, @Req() request: HttpRequest, @Res({ passthrough: true }) response: HttpResponse): void {
    // A form on another site can send no JSON: so it can neither log in nor use up the tries.
    if (!request.is('application/json')) throw new UnsupportedMediaTypeException('Send the password as JSON');
    const result = this.sessions.logIn(parseBody(credentials, body).password, request.ip, isHttps(request));
    if (result === 'too many tries') throw new HttpException('Too many tries: wait 15 minutes', HttpStatus.TOO_MANY_REQUESTS);
    if (result === 'wrong password') throw new UnauthorizedException('Wrong password');
    response.setHeader('Set-Cookie', result.cookie);
  }

  @Post('end')
  @HttpCode(204)
  logOut(@Req() request: HttpRequest, @Res({ passthrough: true }) response: HttpResponse): void {
    response.setHeader('Set-Cookie', this.sessions.logOut(isHttps(request)));
  }
}
