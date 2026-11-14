import {
  CanActivate, ExecutionContext, ForbiddenException, Injectable, Logger, SetMetadata, UnauthorizedException, createParamDecorator,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';
import { DbService } from './db.service';
import { sha256 } from './crypto';

export const SESSION_COOKIE = 'fms_session';

export interface RoleGrant { role_id: number; name: string; display_name: string; permissions: string[]; limits: Record<string, number> }

export interface AuthUser {
  userId: number;
  orgId: number;
  sessionId: string;
  email: string;
  fullName: string;
  orgName: string;
  baseCurrency: string;
  timezone: string;
  mfaEnabled: boolean;
  mfaPending: boolean;
  roles: RoleGrant[];
  permissions: Set<string>;
}

/** Request context passed to services: who, which tenant, from where. */
export interface ReqCtx {
  orgId: number;
  userId: number;
  user: AuthUser;
  ip: string;
  userAgent: string;
  periodOverride?: boolean;
}

// ---------------------------------------------------------------- access-policy decorators
// Every route must declare one of these; routes without a policy are denied (deny by default).
const POLICY = 'fms:policy';
type Policy = { kind: 'public' } | { kind: 'authenticated'; allowMfaPending?: boolean } | { kind: 'permission'; any: string[] };

export const Public = () => SetMetadata(POLICY, { kind: 'public' } satisfies Policy);
export const Authenticated = (opts: { allowMfaPending?: boolean } = {}) => SetMetadata(POLICY, { kind: 'authenticated', ...opts } satisfies Policy);
/** RBAC: the user needs at least one of the listed permissions. */
export const RequirePerm = (...any: string[]) => SetMetadata(POLICY, { kind: 'permission', any } satisfies Policy);

export const Ctx = createParamDecorator((_: unknown, ec: ExecutionContext): ReqCtx => (ec.switchToHttp().getRequest() as any).ctx);

export function has(user: AuthUser, perm: string) {
  return user.permissions.has(perm);
}

/** ABAC: effective amount limit for a permission. null = unlimited (some granting role has no limit). */
export function limitFor(user: AuthUser, perm: string): number | null {
  let best: number | null | undefined;
  for (const r of user.roles) {
    if (!r.permissions.includes(perm)) continue;
    const l = r.limits?.[perm];
    if (l === undefined || l === null) return null;
    best = best === undefined || best === null ? Number(l) : Math.max(best, Number(l));
  }
  return best ?? null;
}

@Injectable()
export class AuthGuard implements CanActivate {
  private readonly log = new Logger('Auth');
  constructor(private readonly reflector: Reflector, private readonly db: DbService) {}

  async canActivate(ec: ExecutionContext): Promise<boolean> {
    const policy = this.reflector.getAllAndOverride<Policy | undefined>(POLICY, [ec.getHandler(), ec.getClass()]);
    const req = ec.switchToHttp().getRequest<Request & { ctx?: ReqCtx }>();
    if (policy?.kind === 'public') return true;

    const token = req.cookies?.[SESSION_COOKIE];
    if (!token) throw new UnauthorizedException('Not signed in');
    const row = await this.db.raw((q) => q.maybe('SELECT * FROM auth_session_get($1)', [sha256(token)]));
    if (!row) throw new UnauthorizedException('Session expired — please sign in again');

    // CSRF defence for cookie authentication: state-changing requests must carry a custom header,
    // which a cross-site form cannot set without a CORS preflight (and CORS is not enabled).
    if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method) && req.get('x-requested-with') !== 'fms-web') {
      throw new ForbiddenException('Missing X-Requested-With header');
    }

    const roles: RoleGrant[] = row.roles ?? [];
    const user: AuthUser = {
      userId: row.user_id, orgId: row.org_id, sessionId: row.session_id, email: row.email, fullName: row.full_name,
      orgName: row.org_name, baseCurrency: row.base_currency, timezone: row.timezone,
      mfaEnabled: row.mfa_enabled, mfaPending: row.mfa_pending, roles,
      permissions: new Set(roles.flatMap((r) => r.permissions)),
    };
    req.ctx = { orgId: user.orgId, userId: user.userId, user, ip: req.ip ?? '', userAgent: (req.get('user-agent') ?? '').slice(0, 300) };
    void this.db.raw((q) => q.exec('SELECT auth_session_touch($1)', [user.sessionId])).catch(() => undefined);

    if (user.mfaPending && !(policy?.kind === 'authenticated' && policy.allowMfaPending)) {
      throw new UnauthorizedException({ message: 'Two-factor verification required', code: 'MFA_REQUIRED' });
    }
    if (!policy) {
      this.log.warn(`Route without access policy denied: ${req.method} ${req.path}`);
      throw new ForbiddenException('Route has no access policy');
    }
    if (policy.kind === 'authenticated') return true;
    if (policy.any.some((p) => user.permissions.has(p))) return true;
    throw new ForbiddenException({ message: `Requires permission: ${policy.any.join(' or ')}`, code: 'RBAC_DENIED', required: policy.any });
  }
}
