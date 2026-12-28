<div align="center">

# FMS: AI-Enabled Financial Management System

**Double-entry accounting for Malaysian SMEs, with AI that suggests and people who decide.**

<p>
  <img alt="Next.js 16" src="https://img.shields.io/badge/Next.js%2016-000000?style=flat-square&logo=nextdotjs&logoColor=white">
  <img alt="NestJS" src="https://img.shields.io/badge/NestJS-E0234E?style=flat-square&logo=nestjs&logoColor=white">
  <img alt="FastAPI" src="https://img.shields.io/badge/FastAPI-009688?style=flat-square&logo=fastapi&logoColor=white">
  <img alt="PostgreSQL" src="https://img.shields.io/badge/PostgreSQL-4169E1?style=flat-square&logo=postgresql&logoColor=white">
  <img alt="TypeScript" src="https://img.shields.io/badge/TypeScript-3178C6?style=flat-square&logo=typescript&logoColor=white">
  <img alt="Python" src="https://img.shields.io/badge/Python-3776AB?style=flat-square&logo=python&logoColor=white">
</p>

<img src="docs/screenshots/dashboard.jpg" alt="FMS dashboard with cash, receivables, payables, profit, tasks and anomaly alerts" width="900">

</div>

A working build of a [thesis proposal](FMS_Thesis_Proposal.pdf) on affordable, auditable accounting software. The demo companies and all their books are synthetic.

## Highlights

- **The ledger protects itself.** PostgreSQL rejects unbalanced entries and edits to posted ones, and enforces closed periods.
- **AI output is reviewed by a person.** Bill categorising, anomaly alerts, bank matching and invoice reading come with scores and reasons, and every decision is logged.
- **Fraud controls are built in.** 53 permissions, amount limits per role, and segregation of duties, so the person who submits a bill cannot approve it.
- **Tampering is detectable.** The audit trail is a hash chain that an auditor can verify in the app.
- **Tenants are isolated** with row-level security and a signed tenant context.

| Review what the AI found | Forecast cash 13 weeks ahead |
|---|---|
| ![Review queue with anomaly alerts and an account suggestion, each with its reasons](docs/screenshots/ai-review.jpg) | ![Cash forecast with an 80 percent interval and a comparison of models](docs/screenshots/forecast.jpg) |

## How it is built

```mermaid
flowchart LR
    W["Web app<br/>Next.js"] --> A["API<br/>NestJS"]
    A --> D[("PostgreSQL<br/>ledger rules, audit chain,<br/>tenant isolation")]
    A --> M["ML service<br/>FastAPI"]
```

The ML service has no database access. The API sends it only the fields it needs.

## Quick start

You need **Node.js 20.19 or newer** and **Python 3.12 or newer**. Docker and PostgreSQL are not needed, because a PostgreSQL server comes with the npm packages. On Linux, run it as a normal user, since PostgreSQL will not start as root.

```bash
cd system
npm install
npm run setup    # settings, Python environment, database and demo data
npm run dev
```

Open http://localhost:3000 and pick a demo user on the sign-in page. The demo password is `Demo@12345`.

| Try signing in as | To see |
|---|---|
| `owner@nusantara.my` | Approvals, reports and the AI review queue |
| `clerk@nusantara.my` | Bill capture from a PDF, with no right to approve |
| `auditor@nusantara.my` | A read-only ledger and audit chain verification |
| `owner@teratai.my` | A second company that sees nothing of the first |

## Limits

- The data is synthetic, so the model results are design-stage evidence.
- MyInvois e-invoicing runs as a simulator. Nothing is sent to LHDN.
- Scanned images need an external OCR provider. PDFs with a text layer are read locally.

## Read more

| Document | What is in it |
|---|---|
| [System guide](system/README.md) | All demo users, commands, and things to try |
| [Architecture](system/docs/ARCHITECTURE.md) | Design, and how it traces back to the thesis |
| [Access control](system/docs/RBAC.md) | The full permission matrix |
| [Database](system/docs/DATABASE.md) | Schema, roles and enforced rules |

---

<div align="center">

Built by **Aidil Azani** in Kuala Lumpur · [Portfolio](https://aidilazani.netlify.app) · [LinkedIn](https://linkedin.com/in/azuhaidilazani) · [More projects](https://github.com/haidilazani)

</div>
