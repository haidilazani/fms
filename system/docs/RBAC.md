# Role-based access control

Generated from `apps/api/src/rbac/catalog.json`, the single source of truth that both the seed and the API read. Roles follow the stakeholder table of the thesis (Table 4.1).

## How a request is authorised

1. **Authentication**: a session cookie (HttpOnly, SameSite=Lax) is resolved by the SECURITY DEFINER function `auth_session_get()`. Optional TOTP MFA must be completed first.
2. **CSRF**: state-changing requests must carry `X-Requested-With: fms-web`.
3. **RBAC**: every route declares `@Public`, `@Authenticated` or `@RequirePerm(...)`. A route without a policy is **denied** (deny by default).
4. **ABAC**: amount limits below; ownership (claims); period status (soft-closed → `gl.period.override`).
5. **SoD**: dynamic rules are checked in the service layer per transaction; static rules are checked when roles are assigned.
6. **Database**: the transaction runs as `fms_app` with an HMAC-signed tenant context. Row-level security, triggers and CHECK constraints enforce isolation and ledger rules even if the API is wrong.

The UI mirrors these checks: unavailable actions are locked and show the reason. It is never the enforcement point.

## Roles

| Role | Key | Description |
|---|---|---|
| Business owner / CFO | `owner` | Cash visibility, approvals, KPIs and forecasts; manages users. |
| Accountant / bookkeeper | `accountant` | Accurate, fast posting and reconciliation; reviews AI suggestions. |
| AP/AR clerk | `clerk` | Captures bills and invoices, submits for approval; posting only below threshold. |
| Employee | `employee` | Submits expense claims and sees their own status. |
| External auditor | `auditor` | Read-only access to ledger, audit log and AI decision log. |
| System administrator | `admin` | Roles, integrations and settings; no access to edit posted data. |
| ML steward | `ml_steward` | Model registry, thresholds and drift monitoring; no raw PII beyond need. |

## Permission matrix

● = granted, amounts are ABAC limits (base currency).

| Permission | Business owner / CFO | Accountant / bookkeeper | AP/AR clerk | Employee | External auditor | System administrator | ML steward |
|---|:-:|:-:|:-:|:-:|:-:|:-:|:-:|
| **General ledger** | | | | | | | |
| `gl.account.read` View chart of accounts and periods | ● | ● |  |  | ● |  |  |
| `gl.account.manage` Create and edit accounts |  | ● |  |  |  |  |  |
| `gl.journal.read` View journal entries | ● | ● |  |  | ● |  |  |
| `gl.journal.create` Create draft journal entries | ● | ● |  |  |  |  |  |
| `gl.journal.post` Post journal entries | ● | ≤ RM 100,000 |  |  |  |  |  |
| `gl.journal.reverse` Reverse posted entries | ● | ● |  |  |  |  |  |
| `gl.period.manage` Open, soft-close and hard-close periods | ● | ● |  |  |  |  |  |
| `gl.period.override` Post into soft-closed periods | ● | ● |  |  |  |  |  |
| `gl.fx.manage` Maintain exchange rates |  | ● |  |  |  |  |  |
| **Contacts** | | | | | | | |
| `contact.read` View customers and suppliers | ● | ● | ● |  | ● |  |  |
| `contact.manage` Create and edit customers and suppliers (vendor master) |  |  | ● |  |  |  |  |
| **Accounts payable** | | | | | | | |
| `ap.bill.read` View supplier bills | ● | ● | ● |  | ● |  |  |
| `ap.bill.create` Capture bills, upload documents, submit for approval |  | ● | ● |  |  |  |  |
| `ap.bill.approve` Approve or reject bills | ● | ≤ RM 50,000 |  |  |  |  |  |
| `ap.bill.post` Post approved bills to the ledger |  | ● | ≤ RM 5,000 |  |  |  |  |
| `ap.bill.void` Void posted bills (reversal entry) |  | ● |  |  |  |  |  |
| `ap.payment.create` Record supplier payments | ● | ≤ RM 50,000 |  |  |  |  |  |
| **Accounts receivable** | | | | | | | |
| `ar.invoice.read` View customer invoices | ● | ● | ● |  | ● |  |  |
| `ar.invoice.create` Draft invoices and submit for approval |  | ● | ● |  |  |  |  |
| `ar.invoice.approve` Approve or reject invoices | ● | ≤ RM 200,000 |  |  |  |  |  |
| `ar.invoice.post` Issue (post) approved invoices |  | ● |  |  |  |  |  |
| `ar.invoice.void` Void issued invoices |  | ● |  |  |  |  |  |
| `ar.payment.record` Record customer receipts | ● | ● |  |  |  |  |  |
| **Banking** | | | | | | | |
| `bank.read` View bank accounts and statement lines | ● | ● | ● |  | ● |  |  |
| `bank.manage` Create and edit bank accounts |  | ● |  |  |  |  |  |
| `bank.import` Import bank statements (CSV, OFX, camt.053) |  | ● | ● |  |  |  |  |
| `recon.manage` Run matching, confirm or reject matches, book bank lines |  | ● |  |  |  |  |  |
| **Expenses** | | | | | | | |
| `expense.create` Submit own expense claims |  | ● | ● | ● |  |  |  |
| `expense.read.all` View all staff claims | ● | ● |  |  | ● |  |  |
| `expense.approve` Approve or reject claims | ● | ≤ RM 5,000 |  |  |  |  |  |
| `expense.reimburse` Reimburse approved claims |  | ● |  |  |  |  |  |
| **Planning** | | | | | | | |
| `budget.read` View budgets and budget vs actual | ● | ● |  |  | ● |  |  |
| `budget.manage` Create and publish budgets | ● | ● |  |  |  |  |  |
| `forecast.read` View cash-flow forecasts | ● | ● |  |  | ● |  | ● |
| **Tax & e-invoicing** | | | | | | | |
| `tax.read` View tax codes and e-invoice submissions | ● | ● | ● |  | ● |  |  |
| `tax.manage` Maintain tax codes |  | ● |  |  |  |  |  |
| `einvoice.submit` Validate and submit e-invoices (MyInvois) |  | ● |  |  |  |  |  |
| **Reporting** | | | | | | | |
| `report.read` Financial statements, ageing, drill-down | ● | ● |  |  | ● |  |  |
| **AI** | | | | | | | |
| `ai.review` Accept, correct or reject AI suggestions and alerts | ● | ● | ● |  |  |  |  |
| `ai.decision.read` View the AI decision log | ● | ● |  |  | ● |  | ● |
| `ai.model.read` View model registry, model cards and monitoring | ● |  |  |  | ● |  | ● |
| `ai.model.manage` Train models, promote to production, set thresholds |  |  |  |  |  |  | ● |
| `assistant.use` Ask the finance assistant | ● | ● | ● |  |  |  |  |
| **Audit** | | | | | | | |
| `audit.read` View the audit log | ● | ● |  |  | ● | ● |  |
| `audit.verify` Verify the audit hash chain | ● |  |  |  | ● |  |  |
| `audit.export` Export audit evidence packs |  |  |  |  | ● |  |  |
| **Administration** | | | | | | | |
| `user.read` View users and their roles | ● |  |  |  | ● | ● |  |
| `user.manage` Create, disable users and assign roles | ● |  |  |  |  | ● |  |
| `role.manage` Define roles, permissions and limits |  |  |  |  |  | ● |  |
| `org.manage` Organisation settings, AI thresholds, policies, SoD rules |  |  |  |  |  | ● |  |
| `webhook.manage` Manage webhook endpoints |  |  |  |  |  | ● |  |
| **Database** | | | | | | | |
| `db.explorer.read` Browse database tables and schema | ● |  |  |  | ● | ● |  |
| `db.explorer.query` Run read-only SQL |  |  |  |  | ● | ● |  |

## Segregation-of-duties rules

| Code | Kind | Rule | Description |
|---|---|---|---|
| SOD-D1 | dynamic | Maker-checker on bills and invoices | The user who created or submitted a bill or invoice cannot approve or reject it. |
| SOD-D2 | dynamic | No self-approval of expense claims | A claimant cannot approve their own expense claim (also enforced by a database CHECK). |
| SOD-D3 | dynamic | Approval separated from payment | The user who approved a bill cannot record its payment. |
| SOD-D4 | dynamic | Four-eyes on large manual journals (RM 20,000) | Manual journals above the threshold must be posted by someone other than their creator. |
| SOD-D5 | dynamic | Human confirmation of AI matches | Reconciliation matches proposed by the model are only effective after a named user confirms them. |
| SOD-S1 | static | Administration vs. posting (`role.manage` + `gl.journal.post`) | Defining roles and posting journals should not sit with the same person. |
| SOD-S2 | static | Vendor master vs. payments (`contact.manage` + `ap.payment.create`) | Maintaining suppliers and paying them is a classic fraud combination. |
| SOD-S3 | static | Model governance vs. labelling (`ai.model.manage` + `ai.review`) | Whoever promotes models should not also produce the feedback labels used to train them. |
| SOD-S4 | static | Audit independence (`audit.export` + `gl.journal.create`) | Audit evidence export and journal creation should not be combined. |

Where they are enforced:

- **SOD-D1**: `InvoicesService.approve/reject`. The approver is compared with `created_by` and `submitted_by`.
- **SOD-D2**: `ExpensesController.approve/reject`, plus the database CHECK `approved_by <> user_id` on `expense`.
- **SOD-D3**: `InvoicesService.pay` (AP). The payer is compared with `approved_by`.
- **SOD-D4**: `GlController.checkPostRights`. A journal above the threshold must be posted by someone other than its creator.
- **SOD-D5**: reconciliation proposals are stored as `proposed` and only become effective when a named user confirms them (`confirmed_by NOT NULL` CHECK).
- **Static rules**: `AdminController.checkRoles` returns 409 `SOD_CONFLICT` unless an override reason is given. The reason is stored on `user_role.sod_override_reason` and in the audit log. Nobody can change their own roles or edit a role they hold.

Rules can be switched on or off and thresholds changed under Administration → Segregation of duties (`org.manage`). Every change is audited.
