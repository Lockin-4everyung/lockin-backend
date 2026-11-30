import { CanActivate, ExecutionContext, HttpStatus, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { domainError, ErrorCode } from '../common/error-codes';
import { AppConfigService } from '../config/app-config.service';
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
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) {
      return true;
    }

    const request = context.switchToHttp().getRequest<{
      headers: Record<string, string | string[] | undefined>;
      user?: AuthUser;
    }>();
    const authHeader = request.headers.authorization;
    const raw = Array.isArray(authHeader) ? authHeader[0] : authHeader;
    if (!raw || !raw.startsWith('Bearer ')) {
      throw domainError(HttpStatus.UNAUTHORIZED, ErrorCode.AuthRequired, 'Missing or invalid Bearer token');
    }

    const token = raw.slice('Bearer '.length).trim();
    if (!token) {
      throw domainError(HttpStatus.UNAUTHORIZED, ErrorCode.AuthRequired, 'Missing Bearer token');
    }

    try {
      const payload = await this.jwtService.verifyAsync<AccessJwtPayload>(token, {
        secret: this.config.jwtAccessSecret,
      });
      if (payload.type !== 'access' || !payload.sub || !payload.email) {
        throw new Error('Invalid token claims');
      }
      request.user = { userId: payload.sub, email: payload.email };
      return true;
    } catch {
      throw domainError(HttpStatus.UNAUTHORIZED, ErrorCode.AuthRequired, 'Invalid or expired access token');
    }
  }
}
