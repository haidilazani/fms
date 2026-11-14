# Architecture and thesis traceability

This system implements the design in *AI-Enabled Financial Management System — Thesis Proposal* (Chapters 4–7). This document maps every requirement to where it is implemented and how it is verified. It also lists where the implementation deliberately differs from the proposal's reference deployment.

## Architecture as built (thesis Figure 5.1)

```
 Browser ── Next.js 16 web app (apps/web) ── /api/* rewrite (same origin) ──┐
                                                                             ▼
                     NestJS 11 modular monolith (apps/api, 127.0.0.1:4000)
   ┌────────────── edge: session auth + TOTP MFA, CSRF header, RBAC guard (deny by default) ─────────────┐
   │ Identity/Admin │ GL │ AP/AR + documents │ Banking & recon │ Expenses │ Planning │ Tax/e-invoice │     │
   │ Reporting & dashboard │ AI + assistant │ Audit & DB explorer                                          │
   └─ shared kernel (common/): DbService (signed tenant context), LedgerService (posting engine wrapper), │
      AccessService (ABAC limits, SoD), AuditService (+ transactional outbox), MlClient, StorageService ──┘
            │ fms_app (RLS)                │ fms_readonly                     │ HTTP + service token
            ▼                              ▼                                  ▼
   PostgreSQL 18 (embedded) — schema, triggers, posting engine,      FastAPI ML sidecar (ml/, 127.0.0.1:8001)
   audit hash chain, RLS, views (database/migrations)                 categoriser · anomaly · forecaster ·
                                                                      matcher · invoice extraction
```

The ML sidecar holds **no database credentials** (thesis §5.6). The API sends it only the fields it needs and writes every result back itself, logging each AI output in `ai_prediction`.

## Functional requirements (Table 4.2)

| ID | Requirement | Implementation | Verified by |
|---|---|---|---|
| FR-01 | Hierarchical chart of accounts, templates per jurisdiction | `account` (parent/header accounts, subtype, cash-flow category); Malaysian SME template in `database/seed/reference.mjs`; Ledger → Chart of accounts | API e2e (accounts) |
| FR-02 | Post only balanced entries (DB-enforced) | deferred constraint triggers + `fms__finalize_entry` (migration 0003) | `invariants.test.mjs` "rejects an unbalanced entry"; e2e "unbalanced entries are rejected" |
| FR-03 | No edits to posted entries; reversal only | `trg_journal_entry_guard`, `trg_journal_line_guard`, `fms_reverse_entry` | invariants "API role cannot post or edit posted entries", "reversal…"; e2e reversal |
| FR-04 | Periods with soft and hard close | `accounting_period`, `trg_journal_entry_period`, `trg_period_guard`; Ledger → Periods | invariants "period control"; e2e "soft-closed periods need the override permission" |
| FR-05 | Multi-currency, FX history, revaluation | `fx_rate`, line `currency`/`fx_rate`, generated base amounts, FX rounding and realised FX gain/loss on payment (USD bills from AWS/Atlassian) | seed (USD history), e2e AP flow |
| FR-06 | Bill capture with extraction + confidence | `POST /v1/documents` → `ml/app/extract.py` (field confidences, arithmetic checks, supplier match by TIN or trigram similarity) | browser test with `samples/*.pdf` |
| FR-07 | Approval workflows with SoD | invoice state machine (DB) + `InvoicesService` (SOD-D1/D3, ABAC limits, risk acknowledgement) | e2e "AP workflow", "SOD-D1", "ABAC" |
| FR-08 | Invoices, credit notes, ageing | `invoice` (kind invoice/credit_note), AR module, `GET /v1/reports/ageing` | reports e2e |
| FR-09 | MyInvois submission, UUID/QR | `modules/tax/einvoice.rules.ts` (versioned rule set, UBL payload) + sandbox simulator; QR in the invoice view | e2e "issued invoice validates and receives a UUID" |
| FR-10 | Import CSV/OFX/ISO 20022 | `bank/statement-parsers.ts`, de-duplication by fingerprint | `samples/` statements |
| FR-11 | Scored auto-matching, review queue | `ml/app/reconcile.py` (thesis formula 0.5/0.2/0.3, threshold 0.62, greedy 1-to-1), proposals + confirm/reject, fee adjustment | e2e reconciliation; matcher model card (historical replay) |
| FR-12 | Account suggestions with top-k and reasons | `ml/app/categoriser.py` (char 2–5-gram TF-IDF + logistic regression), highlighted n-grams, similar past items, confidence routing | categoriser metrics; AI review queue |
| FR-13 | Anomaly score with drivers | `ml/app/anomaly.py` (Isolation Forest → hybrid gradient boosting on reviewer labels), reason codes; scored at submit | dashboard alerts on the planted anomalies; e2e risk acknowledgement |
| FR-14 | 13-week forecast with uncertainty | `ml/app/forecast.py`: rolling-origin backtest of 5 models, champion by MAE, empirical p10/p50/p90 | e2e "13 weeks with intervals" |
| FR-15 | Budgets vs actual | `budget`, `budget_line`, Budgets page | browser |
| FR-16 | Expense claims with policy checks | `expense` + policy flags (receipt, limit, weekend, duplicate), receipts, reimbursement | e2e "expense claims" |
| FR-17 | P&L, BS, cash flow, drill-down | `modules/reports`; account → lines → entry → source document | e2e "trial balance and balance sheet balance; cash flow reconciles" |
| FR-18 | NL questions via governed queries with citations | `modules/ai/assistant.controller.ts` (8 whitelisted, permission-checked tools; no free-form SQL) | e2e "assistant answers with citations and respects permissions" |
| FR-19 | Log every AI suggestion, confidence, outcome, reviewer | `ai_prediction` (immutable model output) + `v_ai_decision_log`; feedback endpoints; CSV export | AI Centre → Decision log |
| FR-20 | Append-only hash-chained audit log | `audit_log` + `trg_audit_chain` + `audit_verify()` + external anchors | invariants "append-only", "tampering is detected"; e2e auditor verify |
| FR-21 | RBAC/ABAC with tenant isolation | see [RBAC.md](RBAC.md) and [DATABASE.md](DATABASE.md) | 10 RBAC-denial e2e tests, tenant-isolation tests (API and DB) |
| FR-22 | REST API, webhooks, idempotency keys | `/api/v1/*`; `Idempotency-Key` on journal posting; HMAC-signed webhooks from the outbox | e2e "Idempotency-Key is replay-safe" |
| FR-23 | Audit evidence packs | `GET /v1/audit/export?type=audit\|journal\|ai` (CSV) | e2e export |
| FR-24 | Self-service data export and deletion | `GET /v1/auth/export`; admin "anonymise" (pseudonymisation; ledger references retained) | Profile page |

## Non-functional requirements (Table 4.3), as far as a single-node build can show them

| ID | How it is addressed |
|---|---|
| NFR-04 Integrity | Database-level invariants above. Test "every posted entry balances individually" runs the nightly invariant query. |
| NFR-05 Security | STRIDE controls from Table 5.5. **Spoofing**: scrypt passwords, account lockout, TOTP MFA, HttpOnly SameSite cookies. **Tampering**: triggers, hash chain, least-privilege roles. **Repudiation**: audit records carry actor, IP and user agent. **Disclosure**: RLS with a signed context, column grants, AES-256-GCM field encryption (bank account numbers, MFA secrets). **DoS**: login throttle, upload size limits, statement timeouts. **EoP**: ABAC limits, SoD, users cannot edit their own roles. |
| NFR-06 Privacy | Field-level encryption; the ML sidecar receives minimal fields; no external LLM calls. |
| NFR-07 Explainability | Every AI output shows confidence and reasons (highlighted text, similar items, reason codes); thresholds are configurable per tenant. |
| NFR-09 Maintainability | Module boundaries (one Nest module per thesis module), TypeScript strict mode, 56 automated tests. |
| NFR-10 Auditability | Audit and AI logs cannot be deleted by the application role. |

## Deviations from the reference deployment (§5.8, §7.2), and why

| Proposal | Here | Reason |
|---|---|---|
| Kubernetes, Terraform, managed PostgreSQL | single machine; embedded PostgreSQL started by `scripts/dev.mjs` | runs on a laptop with `npm install`; the schema and roles are unchanged |
| Keycloak / OIDC | built-in auth: scrypt, DB sessions, TOTP MFA | no external IdP needed for the demonstrator; `auth` module is the replacement point |
| Redis | sessions in PostgreSQL; in-memory throttle | single node |
| RabbitMQ | transactional outbox table + in-process dispatcher (webhooks) | keeps the outbox pattern; a broker can consume the same table |
| S3 / MinIO | content-addressed files in `.data/storage` (SHA-256 names) | `StorageService` is the swap point |
| MLflow | registry in `ml_model` (versions, metrics, model cards, approval) + joblib artefacts with SHA-256 | lightweight, same governance flow |
| OCR / multimodal LLM | text-layer PDF extraction; images reported as unsupported | no paid provider required; `extract.py` is the extension point |
| LLM assistant (RAG + function calling) | rule-based router over the same whitelisted tools | no data leaves the system; `route()` can be replaced by an LLM tool-caller |
| LHDN MyInvois API | sandbox simulator (real payload and rule validation) | needs LHDN credentials and certificates |
| pgvector | not used | no embedding feature required yet |

## Evidence

- `npm run test:db`: 17 tests executing the Appendix B rules. The thesis listed "untested status of the illustrative SQL" as a limitation; these tests address it.
- `npm run test:api`: 39 end-to-end tests covering RBAC, ABAC, SoD, isolation and every workflow.
- Bootstrap model metrics on the demo tenant: categoriser hold-out accuracy ≈ 97% vs ≈ 16% majority baseline; anomaly hybrid CV PR-AUC ≈ 0.77; matcher 100% on replayed confirmed matches; forecaster champion chosen per series by backtest. As in thesis Chapter 6, these are **synthetic-data, design-stage** figures.
