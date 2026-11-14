# Database

PostgreSQL 18 (thesis §7.2 specifies PostgreSQL 16+; every feature used here exists since 16). It runs as an **embedded server** from the `embedded-postgres` npm package. No Docker or system installation is needed, and the data lives in `system/.data/pg`. The schema is created by the numbered migrations in `database/migrations/` (`npm run db:migrate`, tracked in `schema_migrations`).

## Viewing and accessing the data

| Way | How | Sees |
|---|---|---|
| Any PostgreSQL GUI (TablePlus, DBeaver, pgAdmin, DataGrip, VS Code) | host `127.0.0.1`, port `54329`, database `fms`, user `postgres`, password `PG_SUPERUSER_PASSWORD` from `.env` | everything, all tenants (superuser bypasses RLS) |
| In-app **Database** page (admin, auditor) | Tables & schema browser, read-only SQL console | own tenant only, as `fms_readonly`; secrets hidden |
| Terminal | `npm run db:sql -- "select …"` (DBA) or `npm run db:sql -- "select …" --org 1` (tenant-scoped read-only) | as stated |
| Connection details | `npm run db:info` | — |

The server is up while `npm run dev` / `npm start` / `npm run db` is running.

## Roles (least privilege)

| Role | Login | Purpose | Key properties |
|---|---|---|---|
| `postgres` | yes | migrations and DBA | superuser; bypasses RLS |
| `fms_owner` | no | owns every table, view and function | `BYPASSRLS`; SECURITY DEFINER functions run as this role |
| `fms_app` | yes | the NestJS API | DML on business tables only; `audit_log` and `outbox_event` are INSERT/SELECT only; `payment` and `ai_prediction` cannot be deleted; RLS enforced |
| `fms_readonly` | yes | Database Explorer | SELECT only; column grants hide `password_hash`, `mfa_secret_enc`, `token_hash`, `account_no_enc` and webhook secrets; no access to `fms_secret`; RLS enforced |

Functions are *not* executable by PUBLIC (`ALTER DEFAULT PRIVILEGES … REVOKE EXECUTE`). Each one is granted explicitly.

## Tenant isolation: row-level security with a signed context

Every tenant table has `ENABLE` + `FORCE ROW LEVEL SECURITY` and the policy:

```sql
CREATE POLICY tenant_isolation ON <table>
  USING (org_id = (SELECT fms_ctx_org())) WITH CHECK (org_id = (SELECT fms_ctx_org()));
```

At the start of each transaction the API sets `app.org_id`, `app.user_id` and `app.ctx_sig = HMAC-SHA256(secret, "org:user")` with `set_config(…, true)`. `fms_ctx_org()` returns NULL unless the signature verifies against the key in `fms_secret`, which only `fms_owner` can read. As a result:

- a forgotten `WHERE org_id = …` in the API cannot leak another tenant's rows;
- arbitrary SQL (the SQL console, or an injection bug) **cannot switch tenants** with `set_config('app.org_id', …)`, because it cannot forge the signature;
- `(SELECT fms_ctx_org())` is evaluated once per query (InitPlan), not per row.

In addition, all foreign keys are **composite with `org_id`**, e.g. `FOREIGN KEY (contact_id, org_id) REFERENCES contact(contact_id, org_id)`. A document can therefore never reference another tenant's contact or account, even through the SECURITY DEFINER functions that bypass RLS.

## Ledger rules enforced by the database (thesis Table 5.3 and Appendix B, now executed and tested)

| Rule | Mechanism |
|---|---|
| Money is exact | `NUMERIC(19,4)` + ISO currency; `base_debit` and `base_credit` are generated columns `round(amount × fx_rate, 4)` |
| One side per line | `CHECK ((debit = 0) <> (credit = 0))` |
| **Every posted entry balances** | `DEFERRABLE INITIALLY DEFERRED` constraint triggers on `journal_entry` and `journal_line` check Σ base debit = Σ base credit, ≥ 2 lines and non-zero value **at COMMIT** |
| Only the posting engine posts | `trg_journal_entry_guard`: entries are inserted as `draft`; only functions running as `fms_owner` (`fms_post_entry`, `fms_post_draft`, `fms_reverse_entry`) can set `posted` |
| **Posted entries are immutable** | UPDATE and DELETE of posted entries and their lines are refused; the only allowed change is `posted → reversed`, done by `fms_reverse_entry()`, which posts a mirror entry |
| Period control | `trg_journal_entry_period`: no posting outside a period, never into `hard_closed`, into `soft_closed` only with `fms.period_override` (set by the API for users holding `gl.period.override`) |
| Period life-cycle | `open ⇄ soft_closed → hard_closed` (terminal); no overlapping periods (`EXCLUDE USING gist`) |
| Invoice life-cycle (Figure 5.4) | `trg_invoice_guard`: legal transitions only; financial fields locked after submission; only drafts deletable; lines editable only in draft/rejected |
| Payments | immutable except void; `invoice.amount_paid` and `posted ⇄ paid` kept in sync by trigger; overpayment refused |
| Reconciliation is one-to-one | partial unique indexes on confirmed matches per bank line and per entry |
| SoD in the schema | `CHECK (approved_by <> user_id)` on expense claims |
| AI decisions are evidence | `ai_prediction` model output is immutable; reviewed outcomes cannot be rewritten; no deletes |
| Gap-free numbering | `next_doc_number()` upsert per tenant (JE-, BILL-, INV-, CN-) |

## Audit trail

`audit_log` is append-only (triggers reject UPDATE, DELETE and TRUNCATE for every role, including superusers unless they explicitly disable the trigger). A `BEFORE INSERT` trigger running as `fms_owner` takes a per-tenant advisory lock, then assigns `seq`, `prev_hash` and

```
hash = SHA-256( prev_hash || jsonb_build_object(seq, org_id, user_id, action, entity, entity_id, before, after, ip, user_agent, created_at)::text )
```

`audit_verify(from, to)` recomputes the chain and reports the first modified record, broken link or missing (deleted) range. The API also writes the head hash to `.data/audit-anchors.jsonl` every 6 hours. A DBA who rewrote history *and* recomputed all hashes would still disagree with these external anchors. `database/tests/invariants.test.mjs` disables the guard trigger as a superuser, tampers with a record, and proves that verification catches it.

## Schema inventory

| Object | Kind | Thesis ERD | RLS | Triggers | Notes |
|---|---|:-:|:-:|:-:|---|
| `v_account_balances` | view |  |  |  | All-time balance per account in base currency (normal-balance sign) |
| `v_ai_decision_log` | view |  |  |  | AI suggestions with model version and the human outcome (FR-19) |
| `v_app_user_public` | view |  |  |  | Users without credential columns |
| `v_ledger_lines` | view |  |  |  | Posted ledger lines with entry and account details (reversed entries and their reversals both count, so they net to zero) |
| `v_open_items` | view |  |  |  | Unpaid posted AP bills and AR invoices with days overdue (ageing) |
| `account` | table | ✓ | ✓ | 1 |  |
| `accounting_period` | table |  | ✓ | 1 |  |
| `ai_prediction` | table | ✓ | ✓ | 1 |  |
| `app_user` | table | ✓ | ✓ | 1 |  |
| `audit_log` | table | ✓ | ✓ | 3 |  |
| `bank_account` | table | ✓ | ✓ |  |  |
| `bank_import_batch` | table |  | ✓ |  |  |
| `bank_transaction` | table | ✓ | ✓ |  |  |
| `budget` | table | ✓ | ✓ |  |  |
| `budget_line` | table | ✓ | ✓ |  |  |
| `contact` | table | ✓ | ✓ |  |  |
| `document` | table | ✓ | ✓ |  |  |
| `einvoice_submission` | table |  | ✓ |  |  |
| `expense` | table | ✓ | ✓ | 1 |  |
| `fms_secret` | table |  |  |  | Server-side secrets (HMAC key of the tenant context). Only fms_owner can read it. |
| `fx_rate` | table | ✓ | ✓ |  |  |
| `idempotency_key` | table |  | ✓ |  |  |
| `invoice` | table | ✓ | ✓ | 1 |  |
| `invoice_line` | table | ✓ | ✓ | 1 |  |
| `journal_entry` | table | ✓ | ✓ | 3 |  |
| `journal_line` | table | ✓ | ✓ | 2 |  |
| `ml_model` | table | ✓ | ✓ |  |  |
| `number_sequence` | table |  | ✓ |  |  |
| `organization` | table | ✓ | ✓ |  | Tenant. Every tenant-scoped table carries org_id and is protected by row-level security |
| `outbox_event` | table |  | ✓ |  |  |
| `payment` | table | ✓ | ✓ | 2 |  |
| `reconciliation_match` | table | ✓ | ✓ |  |  |
| `role` | table | ✓ | ✓ |  |  |
| `schema_migrations` | table |  |  |  |  |
| `sod_rule` | table |  | ✓ |  | Segregation-of-duties rules. dynamic = checked per transaction (maker/checker); static = conflicting permission pairs checked at role assignment |
| `tax_code` | table | ✓ | ✓ |  |  |
| `user_role` | table | ✓ | ✓ |  |  |
| `user_session` | table |  | ✓ |  |  |
| `webhook_endpoint` | table |  | ✓ |  |  |

**Functions owned by `fms_owner`**

- `audit_canonical()`
- `audit_hash()`
- `audit_verify()` — GET /v1/audit/verify: recompute the hash chain and return the first break, if any
- `auth_find_login()` — SECURITY DEFINER
- `auth_record_failure()` — SECURITY DEFINER
- `auth_record_success()` — SECURITY DEFINER
- `auth_service_users()` — SECURITY DEFINER
- `auth_session_get()` — SECURITY DEFINER
- `auth_session_touch()` — SECURITY DEFINER
- `fms__ctx_valid()` — SECURITY DEFINER
- `fms__finalize_entry()` — SECURITY DEFINER
- `fms_ctx_org()` — SECURITY DEFINER — Tenant of the current transaction, or NULL when the context signature is missing/invalid
- `fms_ctx_user()` — SECURITY DEFINER
- `fms_post_draft()` — SECURITY DEFINER
- `fms_post_entry()` — SECURITY DEFINER
- `fms_require_ctx()` — SECURITY DEFINER
- `fms_reverse_entry()` — SECURITY DEFINER
- `next_doc_number()`
- `outbox_claim()` — SECURITY DEFINER
- `outbox_complete()` — SECURITY DEFINER

Regenerate this inventory with `node scripts/describe-db.mjs docs/db-inventory.md` while the database is running.

The 23 thesis ERD entities (Figure 5.2) are implemented with the attributes shown there. Implementation additions:

- `accounting_period` (FR-04), `user_session`, `sod_rule`, `number_sequence`
- `bank_import_batch`, `einvoice_submission` (Table 5.2: "e-invoice payloads")
- `outbox_event` (transactional outbox), `idempotency_key` (Table 5.4), `webhook_endpoint` (FR-22)
- `fms_secret`
