import { BadRequestException, Body, ConflictException, Controller, Delete, ForbiddenException, Get, Param, ParseIntPipe, Patch, Post, Put } from '@nestjs/common';
import { z } from 'zod';
import { AccessService } from '../../common/access.service';
import { AuditService } from '../../common/audit.service';
import { Authenticated, Ctx, ReqCtx, RequirePerm } from '../../common/auth';
import { hashPassword, passwordProblems, randomToken } from '../../common/crypto';
import { DbService, Q } from '../../common/db.service';
import { ZodPipe } from '../../common/http';
import catalog from '../../rbac/catalog.json';

const PERM_KEYS = new Set(catalog.permissions.map((p) => p.key));
const LIMIT_KEYS = new Set(catalog.permissions.filter((p: any) => p.limit).map((p) => p.key));

const UserCreate = z.object({
  email: z.string().email().max(200), fullName: z.string().min(2).max(120), password: z.string().min(10).max(200),
  roleIds: z.array(z.number().int()).default([]), sodOverrideReason: z.string().max(500).optional(),
});
const UserPatch = z.object({ fullName: z.string().min(2).max(120).optional(), status: z.enum(['active', 'disabled']).optional() });
const RolesBody = z.object({ roleIds: z.array(z.number().int()), sodOverrideReason: z.string().max(500).optional() });
const RoleBody = z.object({
  name: z.string().regex(/^[a-z][a-z0-9_]{2,40}$/, 'lower_snake_case').optional(),
  displayName: z.string().min(2).max(80), description: z.string().max(300).optional().default(''),
  permissions: z.array(z.string()).refine((a) => a.every((p) => PERM_KEYS.has(p)), 'Unknown permission'),
  limits: z.record(z.string(), z.number().positive().nullable()).default({}),
});
const SettingsBody = z.object({
  name: z.string().min(2).max(120), legal_name: z.string().max(160).nullable().optional(), tax_id: z.string().max(20).nullable().optional(),
  brn: z.string().max(40).nullable().optional(), sst_no: z.string().max(40).nullable().optional(), msic_code: z.string().max(10).nullable().optional(),
  email: z.string().max(120).nullable().optional(), phone: z.string().max(40).nullable().optional(),
  address: z.record(z.string(), z.string()).optional(),
  settings: z.object({
    ai: z.object({
      categoriserAutoApplyThreshold: z.number().min(0.5).max(0.999), autoApplyEnabled: z.boolean(),
      anomalyAlertThreshold: z.number().min(0.5).max(0.999), reconMinScore: z.number().min(0.4).max(0.95), reconAutoConfirm: z.boolean().default(false),
    }),
    expensePolicy: z.object({ receiptRequiredAbove: z.number().min(0), maxPerClaim: z.number().positive(), flagWeekend: z.boolean() }),
  }).passthrough(),
});
const SodPatch = z.object({ enabled: z.boolean().optional(), config: z.record(z.string(), z.any()).optional() });
const WebhookBody = z.object({ url: z.string().url().max(500), events: z.array(z.string().max(60)).default([]) });

@Controller('v1/admin')
export class AdminController {
  constructor(private readonly db: DbService, private readonly access: AccessService, private readonly audit: AuditService) {}

  @Authenticated()
  @Get('permissions')
  permissions() {
    return { permissions: catalog.permissions, modules: [...new Set(catalog.permissions.map((p) => p.module))] };
  }

  // ------------------------------------------------------------------ users
  @RequirePerm('user.read', 'user.manage')
  @Get('users')
  users(@Ctx() ctx: ReqCtx) {
    return this.db.tx(ctx, async (q) => {
      const rows = await q.many(`
        SELECT u.user_id, u.email, u.full_name, u.status, u.mfa_enabled, u.last_login_at, u.failed_logins, u.locked_until, u.created_at,
               coalesce(json_agg(json_build_object('id', r.role_id, 'name', r.name, 'displayName', r.display_name, 'overrideReason', ur.sod_override_reason))
                        FILTER (WHERE r.role_id IS NOT NULL), '[]') AS roles,
               coalesce(jsonb_agg(DISTINCT p.perm) FILTER (WHERE p.perm IS NOT NULL), '[]') AS permissions
          FROM app_user u
          LEFT JOIN user_role ur ON ur.user_id = u.user_id
          LEFT JOIN role r ON r.role_id = ur.role_id
          LEFT JOIN LATERAL jsonb_array_elements_text(r.permissions) p(perm) ON true
         WHERE NOT u.is_service
         GROUP BY u.user_id ORDER BY u.full_name`);
      for (const u of rows) {
        u.roles = Object.values(Object.fromEntries((u.roles as any[]).map((r) => [r.id, r])));
        u.sodConflicts = await this.access.staticConflicts(q, u.permissions);
        delete u.permissions;
      }
      return rows;
    });
  }

  private async checkRoles(q: Q, ctx: ReqCtx, userId: number | null, roleIds: number[], overrideReason?: string) {
    if (userId === ctx.userId) throw new ForbiddenException({ code: 'SOD_VIOLATION', message: 'You cannot change your own roles' });
    const roles = await q.many('SELECT role_id, permissions FROM role WHERE role_id = ANY($1)', [roleIds]);
    if (roles.length !== new Set(roleIds).size) throw new BadRequestException('Unknown role');
    const conflicts = await this.access.staticConflicts(q, roles.flatMap((r) => r.permissions));
    if (conflicts.length && !overrideReason?.trim()) {
      throw new ConflictException({ code: 'SOD_CONFLICT', message: `Role combination violates ${conflicts.map((c) => c.code).join(', ')}. Provide an override reason to proceed.`, conflicts });
    }
    return conflicts;
  }

  @RequirePerm('user.manage')
  @Post('users')
  createUser(@Ctx() ctx: ReqCtx, @Body(new ZodPipe(UserCreate)) b: z.infer<typeof UserCreate>) {
    const problem = passwordProblems(b.password);
    if (problem) throw new BadRequestException(problem);
    return this.db.tx(ctx, async (q) => {
      const conflicts = await this.checkRoles(q, ctx, null, b.roleIds, b.sodOverrideReason);
      const u = await q.one(`INSERT INTO app_user (org_id, email, full_name, password_hash) VALUES ($1, $2, $3, $4) RETURNING user_id`,
        [ctx.orgId, b.email.toLowerCase(), b.fullName, hashPassword(b.password)]);
      for (const rid of b.roleIds) {
        await q.exec('INSERT INTO user_role (user_id, role_id, org_id, granted_by, sod_override_reason) VALUES ($1, $2, $3, $4, $5)',
          [u.user_id, rid, ctx.orgId, ctx.userId, conflicts.length ? b.sodOverrideReason : null]);
      }
      await this.audit.log(q, ctx, 'user.create', 'app_user', u.user_id, { email: b.email, roleIds: b.roleIds, sodOverride: conflicts.length ? b.sodOverrideReason : undefined });
      return { userId: u.user_id };
    });
  }

  @RequirePerm('user.manage')
  @Patch('users/:id')
  patchUser(@Ctx() ctx: ReqCtx, @Param('id', ParseIntPipe) id: number, @Body(new ZodPipe(UserPatch)) b: z.infer<typeof UserPatch>) {
    if (id === ctx.userId && b.status === 'disabled') throw new ForbiddenException('You cannot disable your own account');
    return this.db.tx(ctx, async (q) => {
      const before = await q.one('SELECT full_name, status FROM app_user WHERE user_id = $1 AND NOT is_service', [id], 'User not found');
      if (before.status === 'anonymised') throw new ConflictException('Anonymised users cannot be changed');
      await q.exec('UPDATE app_user SET full_name = coalesce($2, full_name), status = coalesce($3, status) WHERE user_id = $1', [id, b.fullName ?? null, b.status ?? null]);
      if (b.status === 'disabled') await q.exec('UPDATE user_session SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL', [id]);
      await this.audit.log(q, ctx, 'user.update', 'app_user', id, b, before);
      return { ok: true };
    });
  }

  @RequirePerm('user.manage')
  @Put('users/:id/roles')
  setRoles(@Ctx() ctx: ReqCtx, @Param('id', ParseIntPipe) id: number, @Body(new ZodPipe(RolesBody)) b: z.infer<typeof RolesBody>) {
    return this.db.tx(ctx, async (q) => {
      await q.one('SELECT 1 FROM app_user WHERE user_id = $1 AND NOT is_service', [id], 'User not found');
      const conflicts = await this.checkRoles(q, ctx, id, b.roleIds, b.sodOverrideReason);
      const before = await q.many('SELECT role_id FROM user_role WHERE user_id = $1', [id]);
      await q.exec('DELETE FROM user_role WHERE user_id = $1', [id]);
      for (const rid of b.roleIds) {
        await q.exec('INSERT INTO user_role (user_id, role_id, org_id, granted_by, sod_override_reason) VALUES ($1, $2, $3, $4, $5)',
          [id, rid, ctx.orgId, ctx.userId, conflicts.length ? b.sodOverrideReason : null]);
      }
      await this.audit.log(q, ctx, conflicts.length ? 'user.roles.sod_override' : 'user.roles', 'app_user', id,
        { roleIds: b.roleIds, conflicts: conflicts.map((c) => c.code), reason: b.sodOverrideReason }, { roleIds: before.map((r) => r.role_id) });
      return { ok: true, conflicts };
    });
  }

  @RequirePerm('user.manage')
  @Post('users/:id/reset-mfa')
  resetMfa(@Ctx() ctx: ReqCtx, @Param('id', ParseIntPipe) id: number) {
    return this.db.tx(ctx, async (q) => {
      await q.one('UPDATE app_user SET mfa_enabled = false, mfa_secret_enc = NULL WHERE user_id = $1 AND NOT is_service RETURNING user_id', [id], 'User not found');
      await this.audit.log(q, ctx, 'user.mfa_reset', 'app_user', id);
      return { ok: true };
    });
  }

  /** FR-24 erasure: personal data is pseudonymised; accounting records keep the user id (statutory retention). */
  @RequirePerm('user.manage')
  @Post('users/:id/anonymise')
  anonymise(@Ctx() ctx: ReqCtx, @Param('id', ParseIntPipe) id: number) {
    if (id === ctx.userId) throw new ForbiddenException('You cannot anonymise yourself');
    return this.db.tx(ctx, async (q) => {
      await q.one(`UPDATE app_user SET email = 'anonymised-' || user_id || '@invalid.local', full_name = 'Former user #' || user_id,
                     password_hash = $2, mfa_enabled = false, mfa_secret_enc = NULL, status = 'anonymised'
                   WHERE user_id = $1 AND NOT is_service RETURNING user_id`, [id, hashPassword(randomToken())], 'User not found');
      await q.exec('DELETE FROM user_role WHERE user_id = $1', [id]);
      await q.exec('UPDATE user_session SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL', [id]);
      await this.audit.log(q, ctx, 'privacy.anonymise', 'app_user', id, { note: 'personal data pseudonymised; ledger references retained' });
      return { ok: true };
    });
  }

  // ------------------------------------------------------------------ roles
  @RequirePerm('user.read', 'user.manage', 'role.manage')
  @Get('roles')
  roles(@Ctx() ctx: ReqCtx) {
    return this.db.tx(ctx, async (q) => {
      const roles = await q.many(`SELECT r.*, (SELECT count(*) FROM user_role ur JOIN app_user u USING (user_id) WHERE ur.role_id = r.role_id AND u.status = 'active') AS users
                                    FROM role r ORDER BY r.is_system DESC, r.role_id`);
      for (const r of roles) r.sodConflicts = await this.access.staticConflicts(q, r.permissions);
      return roles;
    });
  }

  private cleanLimits(perms: string[], limits: Record<string, number | null>) {
    return Object.fromEntries(Object.entries(limits).filter(([k, v]) => LIMIT_KEYS.has(k) && perms.includes(k) && v !== null));
  }

  @RequirePerm('role.manage')
  @Post('roles')
  createRole(@Ctx() ctx: ReqCtx, @Body(new ZodPipe(RoleBody)) b: z.infer<typeof RoleBody>) {
    if (!b.name) throw new BadRequestException('name is required');
    return this.db.tx(ctx, async (q) => {
      const r = await q.one(`INSERT INTO role (org_id, name, display_name, description, permissions, limits) VALUES ($1, $2, $3, $4, $5, $6) RETURNING role_id`,
        [ctx.orgId, b.name, b.displayName, b.description, JSON.stringify(b.permissions), JSON.stringify(this.cleanLimits(b.permissions, b.limits))]);
      await this.audit.log(q, ctx, 'role.create', 'role', r.role_id, b);
      return { roleId: r.role_id };
    });
  }

  @RequirePerm('role.manage')
  @Put('roles/:id')
  updateRole(@Ctx() ctx: ReqCtx, @Param('id', ParseIntPipe) id: number, @Body(new ZodPipe(RoleBody)) b: z.infer<typeof RoleBody>) {
    return this.db.tx(ctx, async (q) => {
      const before = await q.one('SELECT * FROM role WHERE role_id = $1', [id], 'Role not found');
      const perms: string[] = before.is_system ? before.permissions : b.permissions;      // system roles: only limits are editable
      const holders = await q.many(`SELECT u.user_id, u.full_name FROM user_role ur JOIN app_user u USING (user_id) WHERE ur.role_id = $1`, [id]);
      if (holders.some((h) => h.user_id === ctx.userId)) throw new ForbiddenException({ code: 'SOD_VIOLATION', message: 'You cannot edit a role you hold yourself' });
      await q.exec('UPDATE role SET display_name = $2, description = $3, permissions = $4, limits = $5 WHERE role_id = $1',
        [id, b.displayName, b.description, JSON.stringify(perms), JSON.stringify(this.cleanLimits(perms, b.limits))]);
      await this.audit.log(q, ctx, 'role.update', 'role', id, { permissions: perms, limits: b.limits }, { permissions: before.permissions, limits: before.limits });
      return { ok: true, systemRolePermissionsLocked: before.is_system };
    });
  }

  @RequirePerm('role.manage')
  @Delete('roles/:id')
  deleteRole(@Ctx() ctx: ReqCtx, @Param('id', ParseIntPipe) id: number) {
    return this.db.tx(ctx, async (q) => {
      const r = await q.one('SELECT * FROM role WHERE role_id = $1', [id], 'Role not found');
      if (r.is_system) throw new ConflictException('System roles cannot be deleted');
      const n = await q.one('SELECT count(*)::int AS n FROM user_role WHERE role_id = $1', [id]);
      if (n.n > 0) throw new ConflictException('Role is still assigned to users');
      await q.exec('DELETE FROM role WHERE role_id = $1', [id]);
      await this.audit.log(q, ctx, 'role.delete', 'role', id, undefined, { name: r.name });
      return { ok: true };
    });
  }

  // ------------------------------------------------------------------ SoD rules
  @RequirePerm('user.read', 'org.manage', 'audit.read')
  @Get('sod-rules')
  sod(@Ctx() ctx: ReqCtx) {
    return this.db.tx(ctx, (q) => this.access.rules(q));
  }

  @RequirePerm('org.manage')
  @Patch('sod-rules/:id')
  patchSod(@Ctx() ctx: ReqCtx, @Param('id', ParseIntPipe) id: number, @Body(new ZodPipe(SodPatch)) b: z.infer<typeof SodPatch>) {
    return this.db.tx(ctx, async (q) => {
      const before = await q.one('SELECT * FROM sod_rule WHERE rule_id = $1', [id], 'Rule not found');
      await q.exec('UPDATE sod_rule SET enabled = coalesce($2, enabled), config = coalesce($3, config) WHERE rule_id = $1',
        [id, b.enabled ?? null, b.config ? JSON.stringify({ ...before.config, ...b.config }) : null]);
      await this.audit.log(q, ctx, 'sod.update', 'sod_rule', before.code, b, { enabled: before.enabled, config: before.config });
      return { ok: true };
    });
  }

  // ------------------------------------------------------------------ organisation settings
  @Authenticated()
  @Get('settings')
  settings(@Ctx() ctx: ReqCtx) {
    return this.db.tx(ctx, (q) => q.one(`SELECT org_id, name, legal_name, base_currency, tax_id, brn, sst_no, msic_code, country, timezone, address,
                                                email, phone, fiscal_year_start, settings FROM organization`));
  }

  @RequirePerm('org.manage')
  @Put('settings')
  saveSettings(@Ctx() ctx: ReqCtx, @Body(new ZodPipe(SettingsBody)) b: z.infer<typeof SettingsBody>) {
    return this.db.tx(ctx, async (q) => {
      const before = await q.one('SELECT name, tax_id, brn, sst_no, settings FROM organization');
      await q.exec(`UPDATE organization SET name = $1, legal_name = $2, tax_id = $3, brn = $4, sst_no = $5, msic_code = $6, email = $7, phone = $8,
                      address = coalesce($9, address), settings = settings || $10::jsonb`,
        [b.name, b.legal_name ?? null, b.tax_id ?? null, b.brn ?? null, b.sst_no ?? null, b.msic_code ?? null, b.email ?? null, b.phone ?? null,
          b.address ? JSON.stringify(b.address) : null, JSON.stringify(b.settings)]);
      await this.audit.log(q, ctx, 'org.settings', 'organization', ctx.orgId, b, before);
      return { ok: true };
    });
  }

  // ------------------------------------------------------------------ webhooks
  @RequirePerm('webhook.manage')
  @Get('webhooks')
  webhooks(@Ctx() ctx: ReqCtx) {
    return this.db.tx(ctx, (q) => q.many('SELECT webhook_id, url, events, is_active, created_at, last_status, last_sent_at FROM webhook_endpoint ORDER BY webhook_id'));
  }

  @RequirePerm('webhook.manage')
  @Post('webhooks')
  addWebhook(@Ctx() ctx: ReqCtx, @Body(new ZodPipe(WebhookBody)) b: z.infer<typeof WebhookBody>) {
    const secret = randomToken(24);
    return this.db.tx(ctx, async (q) => {
      const w = await q.one('INSERT INTO webhook_endpoint (org_id, url, secret, events, created_by) VALUES ($1, $2, $3, $4, $5) RETURNING webhook_id',
        [ctx.orgId, b.url, secret, b.events, ctx.userId]);
      await this.audit.log(q, ctx, 'webhook.create', 'webhook_endpoint', w.webhook_id, { url: b.url, events: b.events });
      return { webhookId: w.webhook_id, secret, note: 'Store the signing secret now; it is not shown again.' };
    });
  }

  @RequirePerm('webhook.manage')
  @Delete('webhooks/:id')
  deleteWebhook(@Ctx() ctx: ReqCtx, @Param('id', ParseIntPipe) id: number) {
    return this.db.tx(ctx, async (q) => {
      await q.one('DELETE FROM webhook_endpoint WHERE webhook_id = $1 RETURNING webhook_id', [id], 'Webhook not found');
      await this.audit.log(q, ctx, 'webhook.delete', 'webhook_endpoint', id);
      return { ok: true };
    });
  }
}
