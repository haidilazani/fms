import { Body, Controller, Delete, ForbiddenException, Get, HttpCode, Logger, Param, ParseUUIDPipe, Post, Req, Res, UnauthorizedException } from '@nestjs/common';
import type { Request, Response } from 'express';
import { z } from 'zod';
import { config } from '../../config';
import { AuditService } from '../../common/audit.service';
import { Authenticated, Ctx, limitFor, Public, ReqCtx, SESSION_COOKIE } from '../../common/auth';
import {
  DUMMY_HASH, decryptField, encryptField, hashPassword, newTotpSecret, passwordProblems, randomToken, sha256, totpUri, verifyPassword, verifyTotp,
} from '../../common/crypto';
import { DbService } from '../../common/db.service';
import { ZodPipe } from '../../common/http';
import catalog from '../../rbac/catalog.json';

const LoginBody = z.object({ email: z.string().email().max(200), password: z.string().min(1).max(200) });
const CodeBody = z.object({ code: z.string().regex(/^\d{6}$/, 'Enter the 6-digit code') });
const PasswordBody = z.object({ current: z.string().min(1), next: z.string().min(10).max(200) });

/** Simple in-memory throttle per IP (account lockout after 5 failures is enforced in the database). */
const attempts = new Map<string, { n: number; reset: number }>();
function throttle(ip: string) {
  const now = Date.now();
  const a = attempts.get(ip);
  if (!a || a.reset < now) { attempts.set(ip, { n: 1, reset: now + 15 * 60_000 }); return; }
  if (++a.n > 30) throw new UnauthorizedException('Too many sign-in attempts from this address; wait 15 minutes');
}

@Controller('v1/auth')
export class AuthController {
  private readonly log = new Logger('Auth');
  constructor(private readonly db: DbService, private readonly audit: AuditService) {}

  private setCookie(res: Response, token: string) {
    res.cookie(SESSION_COOKIE, token, {
      httpOnly: true, sameSite: 'lax', secure: config.production, path: '/', maxAge: config.sessionTtlHours * 3600_000,
    });
  }

  @Public()
  @Post('login')
  @HttpCode(200)
  async login(@Body(new ZodPipe(LoginBody)) body: z.infer<typeof LoginBody>, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const ip = req.ip ?? '';
    const ua = (req.get('user-agent') ?? '').slice(0, 300);
    throttle(ip);
    const u = await this.db.raw((q) => q.maybe('SELECT * FROM auth_find_login($1)', [body.email.trim()]));
    const generic = new UnauthorizedException('Invalid e-mail or password');
    if (!u) { verifyPassword(body.password, DUMMY_HASH); throw generic; }
    if (u.locked_until && new Date(u.locked_until) > new Date()) {
      throw new UnauthorizedException(`Account temporarily locked after repeated failures; try again after ${new Date(u.locked_until).toLocaleTimeString('en-MY')}`);
    }
    if (u.status !== 'active' || u.is_service || !verifyPassword(body.password, u.password_hash)) {
      await this.db.raw((q) => q.exec('SELECT auth_record_failure($1, $2, $3, $4)', [u.user_id, ip, ua, u.status !== 'active' ? `account ${u.status}` : 'wrong password']));
      throw generic;
    }
    await this.db.raw((q) => q.exec('SELECT auth_record_success($1)', [u.user_id]));
    const token = randomToken();
    await this.db.tx({ orgId: u.org_id, userId: u.user_id }, async (q) => {
      await q.exec(`INSERT INTO user_session (org_id, user_id, token_hash, mfa_pending, ip, user_agent, expires_at)
                    VALUES ($1, $2, $3, $4, $5, $6, now() + make_interval(hours => $7))`,
        [u.org_id, u.user_id, sha256(token), u.mfa_enabled, ip, ua, config.sessionTtlHours]);
      await this.audit.log(q, { orgId: u.org_id, userId: u.user_id, ip, userAgent: ua }, 'auth.login', 'app_user', u.user_id, { mfa: u.mfa_enabled ? 'pending' : 'not enrolled' });
    });
    this.setCookie(res, token);
    return { mfaRequired: u.mfa_enabled };
  }

  @Authenticated({ allowMfaPending: true })
  @Post('mfa/verify')
  @HttpCode(200)
  async verifyMfa(@Ctx() ctx: ReqCtx, @Body(new ZodPipe(CodeBody)) body: { code: string }) {
    if (!ctx.user.mfaPending) return { ok: true };
    const valid = await this.db.tx(ctx, async (q) => {
      const u = await q.one('SELECT mfa_secret_enc FROM app_user WHERE user_id = $1', [ctx.userId]);
      const ok = !!u.mfa_secret_enc && verifyTotp(decryptField(u.mfa_secret_enc), body.code);
      if (!ok) await this.audit.log(q, ctx, 'auth.mfa_failed', 'app_user', ctx.userId);   // committed before the error is returned
      return ok;
    });
    if (!valid) throw new UnauthorizedException('Invalid verification code');
    return this.db.tx(ctx, async (q) => {
      await q.exec('UPDATE user_session SET mfa_pending = false WHERE session_id = $1', [ctx.user.sessionId]);
      await this.audit.log(q, ctx, 'auth.mfa_verified', 'app_user', ctx.userId);
      return { ok: true };
    });
  }

  @Authenticated({ allowMfaPending: true })
  @Post('logout')
  @HttpCode(200)
  async logout(@Ctx() ctx: ReqCtx, @Res({ passthrough: true }) res: Response) {
    await this.db.tx(ctx, async (q) => {
      await q.exec('UPDATE user_session SET revoked_at = now() WHERE session_id = $1', [ctx.user.sessionId]);
      await this.audit.log(q, ctx, 'auth.logout', 'app_user', ctx.userId);
    });
    res.clearCookie(SESSION_COOKIE, { path: '/' });
    return { ok: true };
  }

  @Authenticated({ allowMfaPending: true })
  @Get('me')
  me(@Ctx() ctx: ReqCtx) {
    const u = ctx.user;
    const limitKeys = catalog.permissions.filter((p: any) => p.limit && u.permissions.has(p.key)).map((p) => p.key);
    return {
      userId: u.userId, email: u.email, fullName: u.fullName, mfaEnabled: u.mfaEnabled, mfaPending: u.mfaPending,
      org: { id: u.orgId, name: u.orgName, baseCurrency: u.baseCurrency, timezone: u.timezone },
      roles: u.roles.map((r) => ({ id: r.role_id, name: r.name, displayName: r.display_name })),
      permissions: [...u.permissions].sort(),
      limits: Object.fromEntries(limitKeys.map((k) => [k, limitFor(u, k)])),
    };
  }

  @Authenticated()
  @Post('mfa/setup')
  async mfaSetup(@Ctx() ctx: ReqCtx) {
    const secret = newTotpSecret();
    await this.db.tx(ctx, async (q) => {
      const u = await q.one('SELECT mfa_enabled FROM app_user WHERE user_id = $1', [ctx.userId]);
      if (u.mfa_enabled) throw new ForbiddenException('Two-factor authentication is already enabled');
      await q.exec('UPDATE app_user SET mfa_secret_enc = $2 WHERE user_id = $1', [ctx.userId, encryptField(secret)]);
    });
    return { secret, otpauthUri: totpUri(secret, ctx.user.email, `FMS ${ctx.user.orgName}`) };
  }

  @Authenticated()
  @Post('mfa/enable')
  @HttpCode(200)
  async mfaEnable(@Ctx() ctx: ReqCtx, @Body(new ZodPipe(CodeBody)) body: { code: string }) {
    return this.db.tx(ctx, async (q) => {
      const u = await q.one('SELECT mfa_secret_enc FROM app_user WHERE user_id = $1', [ctx.userId]);
      if (!u.mfa_secret_enc || !verifyTotp(decryptField(u.mfa_secret_enc), body.code)) throw new UnauthorizedException('Invalid verification code');
      await q.exec('UPDATE app_user SET mfa_enabled = true WHERE user_id = $1', [ctx.userId]);
      await this.audit.log(q, ctx, 'auth.mfa_enabled', 'app_user', ctx.userId);
      return { ok: true };
    });
  }

  @Authenticated()
  @Post('mfa/disable')
  @HttpCode(200)
  async mfaDisable(@Ctx() ctx: ReqCtx, @Body(new ZodPipe(CodeBody)) body: { code: string }) {
    return this.db.tx(ctx, async (q) => {
      const u = await q.one('SELECT mfa_secret_enc, mfa_enabled FROM app_user WHERE user_id = $1', [ctx.userId]);
      if (!u.mfa_enabled || !verifyTotp(decryptField(u.mfa_secret_enc), body.code)) throw new UnauthorizedException('Invalid verification code');
      await q.exec('UPDATE app_user SET mfa_enabled = false, mfa_secret_enc = NULL WHERE user_id = $1', [ctx.userId]);
      await this.audit.log(q, ctx, 'auth.mfa_disabled', 'app_user', ctx.userId);
      return { ok: true };
    });
  }

  @Authenticated()
  @Post('password')
  @HttpCode(200)
  async changePassword(@Ctx() ctx: ReqCtx, @Body(new ZodPipe(PasswordBody)) body: z.infer<typeof PasswordBody>) {
    const problem = passwordProblems(body.next);
    if (problem) throw new ForbiddenException(problem);
    return this.db.tx(ctx, async (q) => {
      const u = await q.one('SELECT password_hash FROM app_user WHERE user_id = $1', [ctx.userId]);
      if (!verifyPassword(body.current, u.password_hash)) throw new UnauthorizedException('Current password is wrong');
      await q.exec('UPDATE app_user SET password_hash = $2 WHERE user_id = $1', [ctx.userId, hashPassword(body.next)]);
      await q.exec('UPDATE user_session SET revoked_at = now() WHERE user_id = $1 AND session_id <> $2 AND revoked_at IS NULL', [ctx.userId, ctx.user.sessionId]);
      await this.audit.log(q, ctx, 'auth.password_changed', 'app_user', ctx.userId);
      return { ok: true };
    });
  }

  @Authenticated()
  @Get('sessions')
  sessions(@Ctx() ctx: ReqCtx) {
    return this.db.tx(ctx, (q) => q.many(
      `SELECT session_id, ip, user_agent, created_at, last_seen_at, expires_at, session_id = $2 AS current
         FROM user_session WHERE user_id = $1 AND revoked_at IS NULL AND expires_at > now() ORDER BY last_seen_at DESC`, [ctx.userId, ctx.user.sessionId]));
  }

  @Authenticated()
  @Delete('sessions/:id')
  revokeSession(@Ctx() ctx: ReqCtx, @Param('id', new ParseUUIDPipe()) id: string) {
    return this.db.tx(ctx, async (q) => {
      await q.exec('UPDATE user_session SET revoked_at = now() WHERE session_id = $1 AND user_id = $2', [id, ctx.userId]);
      await this.audit.log(q, ctx, 'auth.session_revoked', 'user_session', id);
      return { ok: true };
    });
  }

  /** FR-24: self-service export of the personal data held about the signed-in user. */
  @Authenticated()
  @Get('export')
  async exportMine(@Ctx() ctx: ReqCtx, @Res({ passthrough: true }) res: Response) {
    const data = await this.db.tx(ctx, async (q) => {
      const out = {
        exported_at: new Date().toISOString(),
        profile: await q.one('SELECT user_id, email, full_name, status, mfa_enabled, last_login_at, created_at FROM app_user WHERE user_id = $1', [ctx.userId]),
        roles: await q.many('SELECT r.display_name, ur.granted_at FROM user_role ur JOIN role r USING (role_id) WHERE ur.user_id = $1', [ctx.userId]),
        sessions: await q.many('SELECT ip, user_agent, created_at, last_seen_at, revoked_at FROM user_session WHERE user_id = $1 ORDER BY created_at DESC LIMIT 200', [ctx.userId]),
        expense_claims: await q.many('SELECT expense_id, merchant, description, expense_date, amount, currency, status FROM expense WHERE user_id = $1 ORDER BY expense_date DESC', [ctx.userId]),
        activity: await q.many('SELECT seq, action, entity, entity_id, created_at, ip FROM audit_log WHERE user_id = $1 ORDER BY seq DESC LIMIT 1000', [ctx.userId]),
      };
      await this.audit.log(q, ctx, 'privacy.export', 'app_user', ctx.userId);
      return out;
    });
    res.setHeader('content-disposition', `attachment; filename="my-data-${ctx.userId}.json"`);
    return data;
  }
}
