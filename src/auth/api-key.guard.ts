import { CanActivate, ExecutionContext, Injectable, SetMetadata, UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { timingSafeEqual } from 'crypto';

export const PUBLIC_ROUTE = 'publicRoute';
/** Marca uma rota como aberta (sem chave). */
export const Public = () => SetMetadata(PUBLIC_ROUTE, true);

/**
 * Exige o header `x-api-key` igual ao API_KEY do .env.
 * Sem API_KEY configurado, a API fica aberta (uso local, só em 127.0.0.1).
 */
@Injectable()
export class ApiKeyGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(ctx: ExecutionContext): boolean {
    const expected = process.env.API_KEY;
    if (!expected) return true;
    if (this.reflector.getAllAndOverride<boolean>(PUBLIC_ROUTE, [ctx.getHandler(), ctx.getClass()])) return true;

    const got = ctx.switchToHttp().getRequest().headers['x-api-key'];
    const a = Buffer.from(String(got ?? ''));
    const b = Buffer.from(expected);
    if (a.length !== b.length || !timingSafeEqual(a, b)) throw new UnauthorizedException('x-api-key inválida');
    return true;
  }
}
