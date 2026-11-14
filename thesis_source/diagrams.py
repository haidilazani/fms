"""Architecture / ERD / UML-style diagrams drawn with matplotlib."""
import os
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
from matplotlib.patches import FancyBboxPatch, Rectangle, FancyArrowPatch, Circle

HERE = os.path.dirname(os.path.abspath(__file__)); FIG = os.path.join(HERE, "figs"); os.makedirs(FIG, exist_ok=True)
NAVY, TEAL, AMBER, RED, GREY, LIGHT = "#1F3A5F", "#2A9D8F", "#E9A23B", "#C8553D", "#8A94A6", "#E8ECF2"
PALE_T, PALE_N, PALE_A, PALE_R = "#DDF0ED", "#DCE5F2", "#FBEBCF", "#F6DDD6"
plt.rcParams.update({"font.family": "DejaVu Sans", "savefig.dpi": 220, "savefig.bbox": "tight", "savefig.pad_inches": 0.08})

def canvas(w, h, xl, yl):
    fig, ax = plt.subplots(figsize=(w, h)); ax.set_xlim(0, xl); ax.set_ylim(0, yl); ax.axis("off"); return fig, ax

def box(ax, x, y, w, h, text="", fc="white", ec=NAVY, fs=8, bold=False, tc="#111", lw=1.1, r=0.06, ha="center", va="center", z=3, ls="-"):
    p = FancyBboxPatch((x, y), w, h, boxstyle=f"round,pad=0,rounding_size={r}", fc=fc, ec=ec, lw=lw, zorder=z, linestyle=ls); ax.add_patch(p)
    if text:
        tx = x + w / 2 if ha == "center" else x + 0.08
        ax.text(tx, y + h / 2, text, ha=ha, va=va, fontsize=fs, color=tc, fontweight="bold" if bold else "normal", zorder=z + 1, linespacing=1.25)

def arrow(ax, p, q, color="#444", lw=1.1, style="-|>", ls="-", rad=0.0, z=2, ms=8):
    a = FancyArrowPatch(p, q, arrowstyle=style, mutation_scale=ms, color=color, lw=lw, linestyle=ls, connectionstyle=f"arc3,rad={rad}", zorder=z); ax.add_patch(a)

def save(name): plt.savefig(os.path.join(FIG, name)); plt.close()

# ============================================================ 1. ARCHITECTURE (layered)
def architecture():
    fig, ax = canvas(11, 7.6, 22, 15.2)
    # layer bands
    def band(y, h, label, fc):
        ax.add_patch(Rectangle((0.2, y), 21.6, h, fc=fc, ec="none", zorder=0, alpha=.55))
        ax.text(0.45, y + h - 0.25, label, fontsize=8.5, fontweight="bold", color=NAVY, va="top", zorder=1)
    band(13.2, 1.8, "1  PRESENTATION", "#EEF2F8")
    band(11.2, 1.8, "2  EDGE & SECURITY", "#F4F4F4")
    band(5.6, 5.4, "3  APPLICATION  -  Modular monolith (NestJS) with strict module boundaries", PALE_N)
    band(2.9, 2.5, "4  AI / ML SERVICES  -  Python FastAPI sidecar", PALE_T)
    band(0.2, 2.5, "5  DATA & PLATFORM", "#F7EFE1")
    # presentation
    for i, t in enumerate(["Web app (Next.js / React)", "Mobile PWA (receipt capture)", "Admin & auditor console", "Public REST / Webhook API"]):
        box(ax, 1.0 + i * 5.2, 13.35, 4.8, 0.95, t, fc="white", fs=8)
    # edge
    for i, (t, w) in enumerate([("CDN + WAF", 3.6), ("API gateway / rate limiting", 4.6), ("AuthN: OAuth2 / OIDC + MFA", 5.2), ("RBAC / ABAC policy engine", 4.6)]):
        box(ax, [1.0, 4.9, 9.8, 15.3][i], 11.35, w, 0.95, t, fc="white", fs=8, ec=GREY)
    # core modules 3x3 grid
    mods = [("General Ledger\n(double-entry, periods)", NAVY), ("Accounts Payable\n(bills, approvals)", NAVY), ("Accounts Receivable\n(invoices, dunning)", NAVY),
            ("Bank & Reconciliation", NAVY), ("Budgeting & Forecast", NAVY), ("Expense Management", NAVY),
            ("Tax & e-Invoicing\n(MyInvois / Peppol)", NAVY), ("Reporting & Dashboards\n(P&L, BS, CF)", NAVY), ("Audit, Compliance &\nNotifications", NAVY)]
    for k, (t, c) in enumerate(mods):
        r, cidx = divmod(k, 3)
        box(ax, 1.0 + cidx * 4.55, 9.1 - r * 1.55, 4.2, 1.3, t, fc="white", ec=NAVY, fs=8)
    # shared kernel
    box(ax, 14.9, 5.8, 6.6, 4.5, "", fc="white", ec=AMBER, lw=1.4)
    ax.text(18.2, 10.0, "Shared kernel", ha="center", fontsize=8.5, fontweight="bold", color="#8a5a00", zorder=5)
    for i, t in enumerate(["Domain events / outbox", "Ledger posting engine (invariants)", "Multi-currency & FX service", "Multi-tenant context", "Job scheduler / workflow"]):
        box(ax, 15.2, 8.95 - i * 0.62 - 0.0, 6.0, 0.5, t, fc=PALE_A, ec=AMBER, fs=7.6)
    # AI
    ai = ["Transaction\ncategoriser", "Anomaly &\nfraud detector", "Cash-flow\nforecaster", "Invoice OCR &\nextraction", "Auto-reconcile\nmatcher", "NL assistant\n(RAG + safe SQL)", "Explainability\n(SHAP) & feedback"]
    for i, t in enumerate(ai):
        box(ax, 0.7 + i * 2.97, 3.15, 2.75, 1.4, t, fc="white", ec=TEAL, fs=7.6)
    # data
    dat = [("PostgreSQL 16\nledger + pgvector", 3.8), ("Redis\ncache / sessions", 2.8), ("RabbitMQ\nevents & jobs", 2.8), ("Object storage\n(S3 / MinIO) docs", 3.4), ("MLflow\nmodel registry", 2.8), ("Immutable audit log\n(hash-chained)", 3.6)]
    xx = 0.7
    for t, w in dat:
        box(ax, xx, 0.45, w, 1.45, t, fc="white", ec="#B07D2B", fs=7.6); xx += w + 0.3
    # arrows between layers
    for x in (5, 11, 17):
        arrow(ax, (x, 13.3), (x, 12.35), color=GREY); arrow(ax, (x, 11.3), (x, 10.95), color=GREY)
    arrow(ax, (12.5, 5.95), (12.5, 4.6), color=TEAL, style="<|-|>"); arrow(ax, (19.5, 5.75), (19.5, 4.6), color=TEAL, style="<|-|>")
    arrow(ax, (7.5, 3.1), (7.5, 1.95), color="#B07D2B", style="<|-|>"); arrow(ax, (16, 3.1), (16, 1.95), color="#B07D2B", style="<|-|>")
    # external
    ax.text(21.9, 7.7, "", fontsize=7)
    save("fig_architecture.png")

# ============================================================ 2. CONTEXT DIAGRAM
def context():
    fig, ax = canvas(7.2, 4.8, 15, 10)
    circle = Circle((7.5, 5), 2.2, fc=PALE_N, ec=NAVY, lw=1.6, zorder=3); ax.add_patch(circle)
    ax.text(7.5, 5.15, "AI-Enabled\nFinancial Management\nSystem", ha="center", va="center", fontsize=9.5, fontweight="bold", color=NAVY, zorder=4)
    ext = [("Business owner / CFO", 1.6, 8.6, "KPIs, forecasts, approvals"), ("Accountant / bookkeeper", 1.6, 5.0, "journals, reconciliations"), ("External auditor", 1.6, 1.4, "read-only audit access"),
           ("Banks / open-banking APIs", 13.4, 8.6, "statements, payments"), ("LHDN MyInvois / Peppol", 13.4, 5.0, "e-invoice submit/validate"), ("Customers & suppliers", 13.4, 1.4, "invoices, remittance"),
           ("LLM / OCR provider", 7.5, 9.35, ""), ("Identity provider (OIDC)", 7.5, 0.65, "")]
    for t, x, y, lab in ext:
        box(ax, x - 1.55, y - 0.5, 3.1, 1.0, t, fc="white", ec=GREY, fs=7.6)
        dx, dy = 7.5 - x, 5 - y; n = (dx ** 2 + dy ** 2) ** .5
        sx, sy = x + dx / n * (1.55 if abs(dx) > 1 else 0), y + dy / n * (0.5 if abs(dx) <= 1 else 0.45)
        ex, ey = 7.5 - dx / n * 2.25, 5 - dy / n * 2.25
        arrow(ax, (sx, sy), (ex, ey), color="#555", style="<|-|>", ms=7)
        if lab: ax.text((sx + ex) / 2, (sy + ey) / 2 + 0.28, lab, fontsize=6.3, ha="center", color="#333", style="italic", zorder=6,
                        bbox=dict(fc="white", ec="none", pad=0.6, alpha=.85))
    save("fig_context.png")

# ============================================================ 3. ERD
def erd():
    ents = {
        "organization": ["PK org_id", "name", "base_currency", "tax_id", "fiscal_year_start"],
        "app_user": ["PK user_id", "FK org_id", "email", "password_hash", "mfa_enabled", "status"],
        "role": ["PK role_id", "name", "permissions (JSONB)"],
        "user_role": ["PK/FK user_id", "PK/FK role_id"],
        "audit_log": ["PK log_id", "FK user_id", "action", "entity / entity_id", "before / after (JSONB)", "prev_hash, hash", "created_at"],
        "account": ["PK account_id", "FK org_id", "FK parent_id", "code", "name", "type (A/L/E/R/X)"],
        "journal_entry": ["PK entry_id", "FK org_id", "FK posted_by", "FK reversal_of", "entry_date", "memo", "status", "source_type / source_id"],
        "journal_line": ["PK line_id", "FK entry_id", "FK account_id", "debit NUMERIC(19,4)", "credit NUMERIC(19,4)", "currency", "fx_rate"],
        "tax_code": ["PK tax_code_id", "code", "rate", "jurisdiction"],
        "fx_rate": ["PK (currency, rate_date)", "rate", "source"],
        "contact": ["PK contact_id", "FK org_id", "type (customer/vendor)", "name", "tax_id", "email"],
        "invoice": ["PK invoice_id", "FK org_id", "FK contact_id", "FK entry_id", "direction (AP/AR)", "number", "issue_date / due_date", "total, status", "einvoice_uuid"],
        "invoice_line": ["PK line_id", "FK invoice_id", "FK account_id", "FK tax_code_id", "description", "qty, unit_price"],
        "payment": ["PK payment_id", "FK invoice_id", "FK bank_txn_id", "amount", "paid_date", "method"],
        "document": ["PK doc_id", "FK org_id", "FK invoice_id", "FK expense_id", "storage_uri", "ocr_text", "extracted (JSONB)"],
        "bank_account": ["PK bank_account_id", "FK org_id", "FK gl_account_id", "bank_name", "account_no", "currency"],
        "bank_transaction": ["PK bank_txn_id", "FK bank_account_id", "txn_date", "amount", "description", "status"],
        "reconciliation_match": ["PK match_id", "FK bank_txn_id", "FK entry_id", "score", "method (rule/ML)", "FK confirmed_by"],
        "expense": ["PK expense_id", "FK user_id", "FK account_id", "merchant", "amount", "status"],
        "budget": ["PK budget_id", "FK org_id", "name", "fiscal_year"],
        "budget_line": ["PK line_id", "FK budget_id", "FK account_id", "period", "amount"],
        "ml_model": ["PK model_id", "name", "version", "metrics (JSONB)", "status"],
        "ai_prediction": ["PK pred_id", "FK model_id", "target_type / target_id", "label, score", "explanation (JSONB)", "FK reviewed_by", "outcome"],
    }
    cols = [["organization", "app_user", "role", "user_role", "audit_log"],
            ["account", "journal_entry", "journal_line", "tax_code", "fx_rate"],
            ["contact", "invoice", "invoice_line", "payment"],
            ["bank_account", "bank_transaction", "reconciliation_match", "expense", "document"],
            ["budget", "budget_line", "ml_model", "ai_prediction"]]
    pos = {}
    for ci, col in enumerate(cols):
        y = 11.5
        for n in col:
            pos[n] = (0.2 + ci * 3.75, y); y -= (0.3 + 0.22 * len(ents[n]) + 0.08) + 0.45
    W, LH = 3.2, 0.22
    geo = {}
    fig, ax = canvas(11.5, 7.5, 18.8, 12.0)
    for n, at in ents.items():
        x, yt = pos[n]; h = 0.3 + LH * len(at) + 0.08; geo[n] = (x, yt - h, W, h)
    def anchor(a, b):
        xa, ya, wa, ha = geo[a]; xb, yb, wb, hb = geo[b]
        ca, cb = (xa + wa / 2, ya + ha / 2), (xb + wb / 2, yb + hb / 2)
        def edge(g, c, o):
            x, y, w, h = g; dx, dy = o[0] - c[0], o[1] - c[1]
            if abs(dx) * h >= abs(dy) * w: return (x + w if dx > 0 else x, min(max(c[1] + dy * (w / 2) / abs(dx) if dx else c[1], y + .15), y + h - .15))
            return (min(max(c[0] + dx * (h / 2) / abs(dy) if dy else c[0], x + .3), x + w - .3), y + h if dy > 0 else y)
        return edge(geo[a], ca, cb), edge(geo[b], cb, ca)
    rels = [("organization", "app_user", "1", "N"), ("app_user", "user_role", "1", "N"), ("role", "user_role", "1", "N"), ("app_user", "audit_log", "1", "N"),
            ("organization", "account", "1", "N"), ("account", "journal_line", "1", "N"), ("journal_entry", "journal_line", "1", "N"),
            ("contact", "invoice", "1", "N"), ("invoice", "invoice_line", "1", "N"),
            ("tax_code", "invoice_line", "1", "N"), ("invoice", "payment", "1", "N"), ("invoice", "journal_entry", "N", "1"), ("invoice", "document", "1", "N"),
            ("bank_account", "bank_transaction", "1", "N"), ("bank_transaction", "payment", "1", "N"), ("bank_transaction", "reconciliation_match", "1", "N"),
            ("journal_entry", "reconciliation_match", "1", "N"), ("app_user", "expense", "1", "N"), ("expense", "document", "1", "N"),
            ("budget", "budget_line", "1", "N"), ("account", "budget_line", "1", "N"), ("ml_model", "ai_prediction", "1", "N"),
            ("account", "invoice_line", "1", "N")]
    for a, b, la, lb in rels:
        p, q = anchor(a, b)
        ax.plot([p[0], q[0]], [p[1], q[1]], color="#777", lw=.8, zorder=1)
        for pt, lab, other in ((p, la, q), (q, lb, p)):
            fx = pt[0] + (other[0] - pt[0]) * 0.22 / max(1e-6, ((other[0] - pt[0]) ** 2 + (other[1] - pt[1]) ** 2) ** .5) * 1
            fy = pt[1] + (other[1] - pt[1]) * 0.22 / max(1e-6, ((other[0] - pt[0]) ** 2 + (other[1] - pt[1]) ** 2) ** .5) * 1
            ax.text(fx, fy, lab, fontsize=7.2, color=RED if lab == "N" else NAVY, fontweight="bold", ha="center", va="center", zorder=6,
                    bbox=dict(fc="white", ec="none", pad=0.4))
    colors = {"organization": NAVY, "app_user": NAVY, "role": NAVY, "user_role": NAVY, "audit_log": RED, "account": TEAL, "journal_entry": TEAL, "journal_line": TEAL, "tax_code": TEAL, "fx_rate": TEAL,
              "contact": AMBER, "invoice": AMBER, "invoice_line": AMBER, "payment": AMBER, "document": AMBER, "bank_account": "#6B5B95", "bank_transaction": "#6B5B95", "reconciliation_match": "#6B5B95",
              "expense": AMBER, "budget": "#3D7EA6", "budget_line": "#3D7EA6", "ml_model": "#2F8F5B", "ai_prediction": "#2F8F5B"}
    for n, at in ents.items():
        x, y, w, h = geo[n]; c = colors[n]
        ax.add_patch(Rectangle((x, y), w, h, fc="white", ec=c, lw=1.1, zorder=4))
        ax.add_patch(Rectangle((x, y + h - 0.3), w, 0.3, fc=c, ec=c, zorder=5))
        ax.text(x + w / 2, y + h - 0.15, n, ha="center", va="center", color="white", fontsize=8.6, fontweight="bold", zorder=6)
        for i, a in enumerate(at):
            ty = y + h - 0.3 - LH * (i + .62)
            tag = a.split(" ")[0] if a.startswith(("PK", "FK")) else ""
            ax.text(x + 0.1, ty, a, fontsize=7.0, family="DejaVu Sans Mono", va="center", zorder=6,
                    color=("#8a5a00" if "PK" in tag else (NAVY if "FK" in tag else "#222")), fontweight="bold" if "PK" in tag else "normal")
    # legend
    lg = [("Identity & security", NAVY), ("Accounting core", TEAL), ("Sub-ledgers / docs", AMBER), ("Banking", "#6B5B95"), ("Planning", "#3D7EA6"), ("AI governance", "#2F8F5B"), ("Immutable audit", RED)]
    for i, (t, c) in enumerate(lg):
        ax.add_patch(Rectangle((0.3 + i * 2.65, 0.55), .3, .22, fc=c, ec=c, zorder=5)); ax.text(0.7 + i * 2.65, 0.66, t, fontsize=7.4, va="center")
    ax.text(0.3, 0.2, "PK = primary key   FK = foreign key   1 / N = cardinality.  Every tenant-scoped table also carries org_id (row-level security); those links are omitted for clarity.", fontsize=6.8, ha="left", va="center", color="#444")
    save("fig_erd.png")

# ============================================================ 4. DEPLOYMENT
def deployment():
    fig, ax = canvas(10.5, 6.2, 21, 12.4)
    ax.add_patch(Rectangle((3.6, 0.5), 13.2, 10.2, fc="#F7F9FC", ec=NAVY, lw=1.3, ls="--", zorder=0)); ax.text(3.8, 10.45, "Cloud region  (VPC, private subnets, multi-AZ)", fontsize=8.5, fontweight="bold", color=NAVY, va="top")
    ax.add_patch(Rectangle((4.0, 4.8), 12.4, 5.2, fc="#EEF3FA", ec=TEAL, lw=1.2, zorder=1)); ax.text(4.2, 9.75, "Kubernetes cluster (namespaces: app, ml, platform)", fontsize=8, fontweight="bold", color="#17695F", va="top")
    for i, t in enumerate(["web\nNext.js x3", "api\nNestJS x3", "worker\nqueue jobs x2", "ml-service\nFastAPI x2", "mlflow\nregistry"]):
        box(ax, 4.3 + i * 2.45, 6.6, 2.1, 2.2, t, fc="white", ec=TEAL, fs=8)
    box(ax, 4.3, 5.1, 12.0, 1.05, "Ingress controller + cert-manager  |  HPA autoscaling  |  network policies (default deny)", fc="white", ec=GREY, fs=7.6)
    # data tier
    for i, (t, w) in enumerate([("PostgreSQL primary\n+ streaming replica", 3.6), ("Redis\n(replicated)", 2.6), ("RabbitMQ\n(quorum queues)", 2.8), ("Object store\n(SSE-KMS)", 2.8)]):
        box(ax, [4.0, 7.8, 10.6, 13.6][i], 1.0, w, 2.3, t, fc="white", ec="#B07D2B", fs=8)
    ax.text(4.0, 3.75, "Data tier (private subnet, encrypted at rest, daily PITR backups)", fontsize=7.6, color="#8a5a00", fontweight="bold")
    # outside
    box(ax, 0.2, 7.2, 2.9, 1.5, "Users\n(browser / PWA)", fc="white", ec=GREY, fs=8)
    box(ax, 0.2, 4.6, 2.9, 1.5, "CDN + WAF\nDDoS protection", fc="white", ec=GREY, fs=8)
    box(ax, 17.6, 8.6, 3.2, 1.4, "Banks / open banking", fc="white", ec=GREY, fs=8)
    box(ax, 17.6, 6.7, 3.2, 1.4, "LHDN MyInvois\n/ Peppol", fc="white", ec=GREY, fs=8)
    box(ax, 17.6, 4.8, 3.2, 1.4, "LLM / OCR API\n(zero-retention)", fc="white", ec=GREY, fs=8)
    box(ax, 17.6, 2.2, 3.2, 2.0, "Observability\nPrometheus, Grafana,\nLoki, OpenTelemetry", fc="white", ec=GREY, fs=7.6)
    box(ax, 0.2, 1.3, 2.9, 2.0, "CI/CD\nGitHub Actions,\nTerraform, Trivy", fc="white", ec=GREY, fs=7.6)
    arrow(ax, (1.65, 7.2), (1.65, 6.15)); arrow(ax, (3.1, 5.35), (4.3, 5.6)); arrow(ax, (16.4, 8.0), (17.6, 9.2), style="<|-|>"); arrow(ax, (16.4, 7.4), (17.6, 7.4), style="<|-|>"); arrow(ax, (16.4, 6.9), (17.6, 5.5), style="<|-|>")
    arrow(ax, (15.0, 5.1), (15.0, 3.35), style="<|-|>", color="#B07D2B"); arrow(ax, (3.1, 2.3), (4.0, 2.3), color=GREY); arrow(ax, (16.8, 3.2), (17.6, 3.2), style="<|-", color=GREY)
    save("fig_deployment.png")

# ============================================================ 5. SEQUENCE
def sequence():
    fig, ax = canvas(10.5, 6.0, 21, 12)
    actors = ["Accountant\n(browser)", "API / Invoice\nmodule", "ML service\n(OCR + categorise)", "Anomaly\ndetector", "Ledger posting\nengine", "Audit log"]
    xs = [1.8, 5.3, 8.9, 12.5, 16.0, 19.4]
    for x, a in zip(xs, actors):
        box(ax, x - 1.45, 10.5, 2.9, 1.2, a, fc=PALE_N, ec=NAVY, fs=7.8)
        ax.plot([x, x], [0.4, 10.5], color=GREY, lw=.8, ls=(0, (4, 3)), zorder=1)
    msgs = [(0, 1, "1  Upload supplier invoice (PDF/image)", 9.7, False), (1, 2, "2  Extract fields (vendor, date, lines, tax, total)", 8.9, False),
            (2, 1, "3  Structured JSON + confidence per field", 8.1, True), (1, 2, "4  Suggest GL account / tax code per line", 7.3, False),
            (2, 1, "5  Top-3 categories + SHAP reasons", 6.5, True), (1, 3, "6  Score: duplicate? amount outlier? new vendor?", 5.7, False),
            (3, 1, "7  Risk score + explanation", 4.9, True), (1, 0, "8  Review screen (low-confidence fields highlighted)", 4.1, True),
            (0, 1, "9  Approve / correct (feedback label saved)", 3.3, False), (1, 4, "10  Post journal entry (Dr Expense, Cr AP) - atomic", 2.5, False),
            (4, 5, "11  Append hash-chained audit record", 1.7, False), (4, 1, "12  Posted OK (entry_id)", 0.9, True)]
    for a, b, t, y, dash in msgs:
        arrow(ax, (xs[a], y), (xs[b], y), color="#333", ls="--" if dash else "-", ms=8)
        ax.text((xs[a] + xs[b]) / 2, y + 0.17, t, fontsize=6.9, ha="center", va="bottom", color="#111", zorder=5, bbox=dict(fc="white", ec="none", pad=0.5, alpha=.9))
    save("fig_sequence.png")

# ============================================================ 6. ML PIPELINE
def mlpipe():
    fig, ax = canvas(10.5, 3.6, 21, 7.2)
    steps = [("Ledger & bank\nevents", "append-only\nsource of truth"), ("Feature store", "windowed stats,\nvendor profiles,\ntext embeddings"), ("Training\n(offline)", "scikit-learn,\nXGBoost, Prophet,\nPyTorch"),
             ("Model registry\n(MLflow)", "versioned, signed,\napproval gate"), ("Online serving\n(FastAPI)", "<100 ms p95,\nshadow / canary"), ("Human review\nqueue", "accept / correct /\nreject")]
    w = 2.95; gap = 0.65
    for i, (t, s) in enumerate(steps):
        x = 0.3 + i * (w + gap)
        box(ax, x, 3.6, w, 2.2, t, fc=PALE_T if i % 2 == 0 else "white", ec=TEAL, fs=8.4, bold=True)
        ax.text(x + w / 2, 3.0, s, fontsize=6.9, ha="center", va="top", color="#333")
        if i < len(steps) - 1: arrow(ax, (x + w, 4.7), (x + w + gap, 4.7), color=TEAL, lw=1.6, ms=10)
    box(ax, 0.3, 0.2, 20.4, 0.95, "Monitoring: data drift (PSI), accuracy vs analyst feedback, calibration, fairness slices  ->  alert  ->  scheduled retrain", fc="#FFF7E6", ec=AMBER, fs=8)
    arrow(ax, (18.0, 3.55), (18.0, 1.2), color=AMBER, rad=0); arrow(ax, (3.0, 1.2), (3.0, 3.55), color=AMBER)
    ax.text(18.2, 2.4, "feedback labels", fontsize=6.8, color="#8a5a00", style="italic")
    save("fig_mlpipeline.png")

# ============================================================ 7. INVOICE STATE MACHINE
def states():
    fig, ax = canvas(8.0, 2.9, 16, 5.8)
    nodes = [("Draft", 0.3, 3.2), ("Pending\napproval", 3.5, 3.2), ("Approved", 6.7, 3.2), ("Posted\n(GL entry)", 9.9, 3.2), ("Paid", 13.1, 3.2), ("Rejected", 3.5, 0.5), ("Void\n(reversal entry)", 9.9, 0.5)]
    for t, x, y in nodes: box(ax, x, y, 2.6, 1.6, t, fc=PALE_N if y > 2 else PALE_R, ec=NAVY if y > 2 else RED, fs=8)
    for a, b in [(0, 1), (1, 2), (2, 3), (3, 4)]: arrow(ax, (nodes[a][1] + 2.6, 4.0), (nodes[b][1], 4.0), color="#333")
    arrow(ax, (4.8, 3.2), (4.8, 2.1), color=RED); arrow(ax, (3.5, 1.3), (1.6, 3.2), color=RED, rad=-0.2)
    arrow(ax, (11.2, 3.2), (11.2, 2.1), color=RED); ax.text(11.35, 2.6, "error found", fontsize=6.6, color=RED)
    ax.text(5.0, 2.55, "reject", fontsize=6.6, color=RED); ax.text(1.0, 2.1, "revise", fontsize=6.6, color=RED)
    ax.text(2.35, 4.3, "submit", fontsize=6.6, ha="center"); ax.text(5.55, 4.3, "approve", fontsize=6.6, ha="center"); ax.text(8.75, 4.3, "post", fontsize=6.6, ha="center"); ax.text(11.95, 4.3, "match payment", fontsize=6.6, ha="center")
    save("fig_states.png")

# ============================================================ 8. GANTT
def gantt():
    ph = [("Discovery & requirements", 1, 4, "20-30"), ("Architecture & infrastructure", 5, 6, "15-20"), ("Core development (GL, AR, AP)", 7, 20, "180-240"), ("ML / AI integration", 15, 22, "80-120"),
          ("Regional compliance (MyInvois)", 21, 23, "25-35"), ("Security, compliance & testing", 23, 28, "60-80"), ("Deployment & go-live", 29, 30, "20-30")]
    fig, ax = plt.subplots(figsize=(8.2, 3.0))
    cols = [NAVY, NAVY, TEAL, AMBER, "#6B5B95", RED, GREY]
    for i, (n, s, e, c) in enumerate(ph):
        ax.barh(i, e - s + 1, left=s - 1, color=cols[i], height=.55)
        ax.text(e + .15, i, f"USD {c}k", va="center", fontsize=7.2, color="#333")
    ax.set_yticks(range(len(ph))); ax.set_yticklabels([p[0] for p in ph], fontsize=8); ax.invert_yaxis()
    ax.set_xlim(0, 36); ax.set_xticks(range(0, 31, 2)); ax.set_xlabel("Project week"); ax.grid(axis="x", color="#DDD", lw=.5); ax.set_axisbelow(True)
    for s in ("top", "right"): ax.spines[s].set_visible(False)
    for wk, lab in [(6, "M1: architecture\nbaseline"), (14, "M2: ledger +\nAP/AR alpha"), (22, "M3: AI modules\nbeta"), (28, "M4: security\nsign-off"), (30, "M5: go-live")]:
        ax.axvline(wk, color="#999", ls=":", lw=.8)
        ax.text(wk, -0.85, lab, fontsize=6.3, ha="center", va="bottom", color="#333")
    ax.set_ylim(len(ph) - .4, -1.7)
    plt.tight_layout(); save("fig_gantt.png")

if __name__ == "__main__":
    architecture(); context(); erd(); deployment(); sequence(); mlpipe(); states(); gantt(); print("diagrams ok")
