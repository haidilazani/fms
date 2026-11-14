# FMS — AI-Enabled Financial Management System

Working implementation of the thesis proposal *"AI-Enabled Financial Management System"* (`../FMS_Thesis_Proposal.pdf`).
It is a multi-tenant, double-entry accounting platform for Malaysian SMEs. Its parts:

- **NestJS modular monolith** (TypeScript): the API with its business modules.
- **Python FastAPI ML sidecar**: categorisation, anomaly detection, forecasting, reconciliation and invoice extraction.
- **PostgreSQL**: the ledger rules, tenant isolation and the hash-chained audit trail are enforced *inside the database*.
- **Next.js web app**: the user interface.

| | |
|---|---|
| Web app | http://localhost:3000 |
| API | http://127.0.0.1:4000/api (health: `/api/health`) |
| ML sidecar | http://127.0.0.1:8001 (token protected, docs at `/docs`) |
| PostgreSQL | `127.0.0.1:54329`, database `fms` (see **Database access**) |

## Quick start

Requirements: **Node.js ≥ 20.19** and **Python ≥ 3.12**. Docker and a separately installed PostgreSQL are *not* needed. A real PostgreSQL 18 server ships as an npm package and keeps its data in `.data/pg`.

```bash
cd system
npm install          # Node dependencies (includes the PostgreSQL binaries)
npm run setup        # .env with random secrets, Python venv, database, migrations, demo data
npm run dev          # starts PostgreSQL, the ML sidecar, the API and the web app
```

Open http://localhost:3000 and sign in. Every demo user's password is **`Demo@12345`**. The login page has one-click buttons for each user.

| User | Role (thesis Table 4.1) | What it demonstrates |
|---|---|---|
| owner@nusantara.my | Business owner / CFO | approves without limit, sees all reports, manages users |
| accountant@nusantara.my | Accountant | posts journals (≤ RM 100k), approves bills (≤ RM 50k), reconciles |
| clerk@nusantara.my | AP/AR clerk | captures bills and invoices, posts approved bills (≤ RM 5k), cannot approve |
| employee@nusantara.my | Employee | sees only their own expense claims |
| auditor@nusantara.my | External auditor | read-only ledger, audit verification, evidence export, SQL console |
| admin@nusantara.my | System administrator | users, roles and settings; no posting rights |
| mlsteward@nusantara.my | ML steward | trains and promotes models, sets thresholds; cannot label data |
| owner@teratai.my | Owner of a **second company** | tenant isolation: sees nothing of Nusantara Digital |

The demo company, *Nusantara Digital Sdn Bhd*, has three years of consistent, synthetic books:

- AR invoices, AP bills in MYR and USD, payroll, bank statements, expense claims and an FY budget.
- Closed periods.
- Planted anomalies for the AI to find (a duplicate TNB bill, an inflated subcontractor bill, and RM 49,900 captured at 02:13 on a Sunday).

Other commands:

```bash
npm run build && npm start    # production mode
npm test                      # 17 database invariant tests + 39 API end-to-end tests (system must be running)
npm run db:reset              # drop and rebuild the database with fresh demo data
npm run db:info               # connection details for GUI tools
npm run db:sql -- "select count(*) from journal_entry"            # as DBA (all tenants)
npm run db:sql -- "select code, name from account" --org 1        # as fms_readonly inside tenant 1
```

## Database access

The database is a regular PostgreSQL server, so you can **view and query it with any tool**: TablePlus, DBeaver, pgAdmin, DataGrip, psql or the VS Code PostgreSQL extension.

```
Host 127.0.0.1   Port 54329   Database fms
User postgres    Password: PG_SUPERUSER_PASSWORD in system/.env   (DBA view, sees every tenant)
```

The server runs while `npm run dev` (or `npm run db`) is running. Inside the app, **Database** (admin and auditor) gives three views:

- **Tables & schema**: every table and view, grouped like the thesis ERD, with tenant-scoped row counts. The data grid supports sorting and filtering. The structure view lists columns, constraints, indexes, triggers, RLS policies and grants.
- **SQL console**: read-only and audited. It runs as `fms_readonly` in a read-only transaction, one statement at a time, with a 5 s timeout and a 500-row cap.
- **Connect a DB tool**: the connection details above.

See [docs/DATABASE.md](docs/DATABASE.md) for the schema, roles and the rules enforced by the database.

## Access control (RBAC + ABAC + SoD)

Access is checked at three levels, so a defect in one is caught by another:

1. **RBAC**: 53 permissions grouped into 7 system roles, plus custom roles. Every API route declares a policy (`@RequirePerm`). Routes without one are denied.
2. **ABAC**:
   - Amount limits per role and permission (for example accountant approves bills ≤ RM 50,000, clerk posts ≤ RM 5,000).
   - Ownership rules (employees see only their own claims).
   - Period status: posting into a soft-closed period needs the `gl.period.override` permission.
   - Tenant isolation through PostgreSQL row-level security with an HMAC-signed tenant context.
3. **Segregation of duties**:
   - 5 dynamic rules: maker-checker on bills and invoices, no self-approval of claims, approver ≠ payer, four-eyes on journals above RM 20k, and human confirmation of AI matches.
   - 4 static conflict rules, checked when roles are assigned. They can only be overridden with a logged reason.

The UI hides or locks what you can't do and shows the reason. The API enforces every check regardless. Full matrix: [docs/RBAC.md](docs/RBAC.md).

## What is where

```
system/
├── database/migrations/   11 SQL migrations: schema, triggers, posting engine, audit chain, RLS, grants, views
├── database/seed/         demo data generator (3 years, two tenants)
├── database/tests/        invariant tests (balance, immutability, periods, RLS, audit tamper detection)
├── apps/api/              NestJS API — common/ (shared kernel) + modules/ (one per thesis module)
├── apps/web/              Next.js 16 + Tailwind 4 + TanStack Query + Recharts
├── ml/                    FastAPI sidecar: categoriser, anomaly, forecast, reconcile, extract
├── samples/               PDF invoices and bank statements (CSV, OFX, camt.053) to try the features
├── scripts/               setup, dev orchestrator, database CLI, sample generator
└── docs/                  ARCHITECTURE (thesis traceability), RBAC, DATABASE
```

## Things to try

1. **AI invoice capture**: as `clerk`, go to Payables → New bill and upload `samples/invoice-cahaya-office.pdf`. Fields are extracted with confidence scores, checked arithmetically, and every line gets an account suggestion with reasons.
2. **Anomaly review**: as `owner`, open the Pixel Lab bill flagged on the dashboard. Approving asks for a risk acknowledgement, which becomes a training label.
3. **SoD in action**: as `accountant`, try to approve a bill you submitted, or pay a bill you approved.
4. **Reconciliation**: as `accountant`, go to Banking → Run AI matching, then confirm proposals and book unmatched lines using the AI suggestions. Import `samples/maybank-statement.csv` twice to see duplicates skipped.
5. **Closed periods**: post a journal dated in July 2026 (soft-closed) with and without "period override", then in June (hard-closed).
6. **Audit trail**: as `auditor`, verify the hash chain and run *Try to switch tenant* in the SQL console.
7. **Models**: as `mlsteward`, retrain the categoriser, read its model card and coverage/accuracy curve, then promote it.
8. **E-invoicing**: as `accountant`, open a posted invoice → MyInvois → Validate / Submit. This uses the sandbox simulator; nothing is sent to LHDN.

## Honest limits

- The data is synthetic, so the model metrics are design-stage evidence, as the thesis states.
- MyInvois runs as a **simulator**.
- OCR for scanned images needs an external provider; text-layer PDFs are extracted locally.
- The finance assistant routes questions to whitelisted queries without an LLM.
- Redis, RabbitMQ, MinIO, MLflow and Keycloak from the reference deployment are replaced by single-node equivalents: in-database sessions, a transactional outbox poller, a content-addressed file store, a PostgreSQL model registry and built-in auth with TOTP MFA.

Details: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).
