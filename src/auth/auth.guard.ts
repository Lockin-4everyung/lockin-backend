import { CanActivate, ExecutionContext, HttpStatus, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { Response } from 'express';
import { domainError, ErrorCode } from '../common/error-codes';
import { AppConfigService } from '../config/app-config.service';
import { PrismaService } from '../prisma/prisma.service';
import { AuthUser } from './auth.types';
import { IS_PUBLIC_KEY } from './public.decorator';

interface AccessJwtPayload {
  sub: string;
  email: string;
  type: 'access';
}

@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    private readonly jwtService: JwtService,
    private readonly config: AppConfigService,
    private readonly reflector: Reflector,
    private readonly prisma: PrismaService,
  ) {}

  private rejectUnauthorized(response: Response | undefined, message: string): never {
    response?.setHeader('WWW-Authenticate', 'Bearer');
    throw domainError(HttpStatus.UNAUTHORIZED, ErrorCode.AuthRequired, message);
  }

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) {
      return true;
    }

    const http = context.switchToHttp();
    const request = http.getRequest<{
      headers: Record<string, string | string[] | undefined>;
      user?: AuthUser;
    }>();
    const response = http.getResponse<Response | undefined>();

    const authHeader = request.headers.authorization;
    const raw = Array.isArray(authHeader) ? authHeader[0] : authHeader;
    if (!raw || !raw.startsWith('Bearer ')) {
      this.rejectUnauthorized(response, 'Missing or invalid Bearer token');
    }

    const token = raw.slice('Bearer '.length).trim();
    if (!token) {
      this.rejectUnauthorized(response, 'Missing Bearer token');
    }

    let payload: AccessJwtPayload;
    try {
      payload = await this.jwtService.verifyAsync<AccessJwtPayload>(token, {
        secret: this.config.jwtAccessSecret,
      });
      if (payload.type !== 'access' || !payload.sub || !payload.email) {
        throw new Error('Invalid token claims');
      }
    } catch {
      this.rejectUnauthorized(response, 'Invalid or expired access token');
    }

    const user = await this.prisma.user.findUnique({
      where: { id: payload.sub },
      select: { id: true, email: true },
    });
    if (!user) {
      this.rejectUnauthorized(response, 'Account not found');
    }

    request.user = { userId: user.id, email: user.email };
    return true;
  }
}
