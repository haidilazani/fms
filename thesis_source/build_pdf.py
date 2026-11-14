import json, os, sys
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from pdflib import *
from reportlab.platypus import NextPageTemplate

HERE = os.path.dirname(os.path.abspath(__file__))
R = json.load(open(os.path.join(HERE, "results.json"))); I = json.load(open(os.path.join(HERE, "impact.json")))
OUT = "/Users/a1234/Documents/Personal Project/Financial Management System/FMS_Thesis_Proposal.pdf"
TITLE = "AI-Enabled Financial Management System"
STATE["short"] = TITLE

S = []
_sec = {"n": 0}
def sec(t, lvl=2):
    if lvl == 2:
        _sec["n"] += 1; _sub["n"] = 0
        return H(f"{STATE['ch']}.{_sec['n']}  {t}", 2)
    _sub["n"] += 1
    return H(f"{STATE['ch']}.{_sec['n']}.{_sub['n']}  {t}", 3)
_sub = {"n": 0}
def new_ch(t):
    _sec["n"] = 0; _sub["n"] = 0
    return chapter(t)
def pct(x, d=1): return f"{x*100:.{d}f}%"

F = R["forecast"]; A = R["anomaly"]; C = R["categorisation"]; RC = R["recon"]
hit = C["hitl"]
red = I["reduction_pct"]; hrs = I["hours_total"]
be = I["breakeven"]; be_vals = list(be.values())

# ============================================================ COVER
from reportlab.platypus import Flowable
class Cover(Flowable):
    def wrap(self, aw, ah): return aw, ah
    def draw(self):
        c = self.canv; W, H_ = A4
        c.setFillColor(NAVY); c.rect(0, H_ - 9.6 * cm, W, 9.6 * cm, fill=1, stroke=0)
        c.setFillColor(TEAL); c.rect(0, H_ - 9.6 * cm, W, .35 * cm, fill=1, stroke=0)
        c.setFillColor(colors.white); c.setFont("Helvetica", 10); c.drawString(2.5 * cm, H_ - 2.4 * cm, "THESIS PROPOSAL  |  SOFTWARE ENGINEERING & APPLIED MACHINE LEARNING")
        c.setFont("Helvetica-Bold", 27); c.drawString(2.5 * cm, H_ - 4.6 * cm, "AI-Enabled Financial")
        c.drawString(2.5 * cm, H_ - 5.9 * cm, "Management System")
        c.setFont("Helvetica", 12.5); c.drawString(2.5 * cm, H_ - 7.3 * cm, "A design-science proposal for an intelligent, auditable and")
        c.drawString(2.5 * cm, H_ - 7.95 * cm, "affordable accounting platform for small and medium enterprises")
        c.setFillColor(colors.HexColor("#222222")); c.setFont("Helvetica", 10.5)
        y = H_ - 12.5 * cm
        for lab, val in [("Submitted by", "[Author name]"), ("Student / staff ID", "[ID]"), ("Supervisor", "[Supervisor name]"), ("Institution", "[Faculty / University]"),
                         ("Programme", "[Degree programme]"), ("Date", "October 2026"), ("Document status", "Draft v1.0 for supervisory review")]:
            c.setFont("Helvetica-Bold", 9); c.setFillColor(GREY); c.drawString(2.5 * cm, y, lab.upper())
            c.setFont("Helvetica", 11); c.setFillColor(colors.HexColor("#222222")); c.drawString(6.6 * cm, y, val); y -= .95 * cm
        c.setFont("Helvetica-Oblique", 8); c.setFillColor(GREY)
        c.drawString(2.5 * cm, 2.2 * cm, "Bracketed fields are placeholders. Experimental results in this document are produced on synthetic data (see Chapter 6 and Appendix A).")
S += [NextPageTemplate("port"), Cover(), PageBreak()]

# ============================================================ ABSTRACT
S += [Paragraph("Abstract", H1)]
S += [P(f"Small and medium enterprises (SMEs) still run a large share of their financial operations on spreadsheets and loosely connected tools. Published industry surveys report that finance teams spend roughly 30–60% of their time on manual, transactional work, that manual invoice handling costs an order of magnitude more than automated handling, and that occupational fraud consumes an estimated 5% of organisational revenue. Mature accounting products exist, but desk research shows that the capabilities that would address these problems most directly — machine-learning categorisation, proactive anomaly detection, probabilistic cash-flow forecasting, explainable model output and jurisdiction-specific e-invoicing — are either absent, sold as costly add-ons, or opaque to the user."),
      P("This proposal specifies the design of an <b>AI-enabled Financial Management System (FMS)</b>: a multi-tenant, double-entry accounting platform built as a modular monolith with a Python machine-learning sidecar. Its distinguishing features are (i) an append-only, hash-chained audit trail and balanced-entry invariants enforced in the database, (ii) a human-in-the-loop AI layer in which every model output is confidence-scored, explained and reversible, and (iii) a compliance-by-design approach to Malaysian e-invoicing (MyInvois) and data-protection requirements that is kept region-agnostic through a rule-engine abstraction."),
      P(f"The proposal contributes a requirements baseline, a layered architecture, a 22-entity relational model, a technology-selection rationale, a security and governance model, and a delivery plan. To make the AI claims testable before any production system exists, four ML components were prototyped and benchmarked on <i>synthetic</i> data: on a held-out set a text classifier categorised {pct(C['ml_acc_full'])} of transactions correctly against {pct(C['rule_baseline_acc'])} for a keyword-rule baseline; a hybrid Isolation-Forest/gradient-boosting detector reached an average precision of {A['Hybrid (IForest + GBM, analyst labels)']['PR_AUC']:.2f} versus {A['Fixed amount threshold']['PR_AUC']:.2f} for a fixed-threshold rule; Holt-Winters exponential smoothing and ARIMA with Fourier terms cut 13-week forecast error (MAPE) from {F['Seasonal naive']['MAPE']:.1f}% to about {F['Holt-Winters (ETS)']['MAPE']:.1f}%; and scored fuzzy matching auto-reconciled {pct(RC['Scored fuzzy matching'])} of bank lines against {pct(RC['Tolerance rules'])} for tolerance rules. A transparent scenario model projects a reduction in monthly finance-team workload from {hrs[0]:.0f} to {hrs[-1]:.0f} hours ({red[-1]:.0f}%) for a reference SME when all modules are adopted, and {I['sens']['50']:.0f}–{I['sens']['70']:.0f}% if only 50–70% of the modelled savings materialise."),
      P("Because the benchmark data are synthetic and the scenario model is assumption-driven, the figures should be read as design-stage evidence and upper bounds, not as validated field results. Chapter 3 and Appendix A state precisely which numbers come from external sources, which were computed by the author, and which could not be verified."),
      P("<b>Keywords:</b> financial management system; double-entry accounting; machine learning; anomaly detection; cash-flow forecasting; explainable AI; modular monolith; e-invoicing; SME; design science.", BODYL)]
S += [PageBreak()]

# ============================================================ TOC / LOF / LOT
S += [Paragraph("Table of Contents", H1)]
toc = Index("TOCEntry", dotsMinLevel=0); toc.levelStyles = [TOC1, TOC2]; S += [toc, PageBreak()]
S += [Paragraph("List of Figures", H1)]
lof = Index("LOFEntry", dotsMinLevel=0); lof.levelStyles = [LOF]; S += [lof, PageBreak()]
S += [Paragraph("List of Tables", H1)]
lot = Index("LOTEntry", dotsMinLevel=0); lot.levelStyles = [LOF]; S += [lot]

# ============================================================ CH1 INTRODUCTION
S += new_ch("Introduction")
S += [sec("Background and motivation")]
S += [P("Financial management is the discipline of planning, recording, controlling and reporting the monetary affairs of an organisation. Its software form has evolved from the double-entry ledger formalised by Pacioli in 1494, through mainframe general-ledger packages and enterprise resource planning (ERP) suites, to today's cloud accounting platforms. For large enterprises the problem of capturing and reconciling transactions is largely solved at high cost. For SMEs — which dominate the enterprise population in almost every economy, including Malaysia — it is solved only partially: many still depend on spreadsheets, exported bank statements and manual re-keying, which makes the books slow to close, error-prone and hard to audit."),
      P("Three developments make the present moment favourable for a new system. First, machine-learning techniques that were research topics a decade ago (gradient-boosted trees, isolation-based anomaly detection, transformer-based document understanding, large language models) are now available as mature open-source libraries and affordable APIs. Second, regulators are pushing structured digital reporting — for example Malaysia's phased MyInvois e-invoicing mandate, which started on 1 August 2024 and is rolled out by taxpayer turnover band, and the EU's growing Peppol and ISO 20022 footprint — which forces software vendors to expose clean, machine-readable data. Third, the cost of cloud infrastructure has fallen far enough that a multi-tenant system can be offered at an SME price point."),
      P("Against this background, the project proposed here asks a practical question: <i>what would a financial management system look like if intelligence, auditability and affordability were treated as first-class design requirements rather than add-ons?</i>")]
S += [sec("Problem statement")]
S += [P("Desk research summarised in Chapter 2 identifies five recurring weaknesses in existing offerings:")]
S += bullets(["<b>Manual, repetitive effort.</b> Categorising bank transactions, keying supplier invoices and matching bank lines to ledger entries consume a large share of finance time and introduce errors.",
              "<b>Reactive control.</b> Duplicate payments, inflated invoices and unusual transactions are usually discovered at month-end review or audit — after the cash has left.",
              "<b>Weak forward visibility.</b> Forecasting in SME tools is mostly rule-based or spreadsheet-driven; late payments (reported at roughly half of all invoices in a 2024 SME survey) make cash position hard to predict.",
              "<b>Opaque AI.</b> Where machine learning is present, outputs are rarely explained, scored for confidence or tied to a feedback loop, which conflicts with audit expectations and emerging regulation such as the EU AI Act.",
              "<b>Compliance as an afterthought.</b> Jurisdiction-specific obligations (e-invoicing, tax codes, data protection) are bolted on, creating vendor lock-in and costly custom development."])
S += callout("Problem in one sentence", "There is no affordable, auditable accounting platform for SMEs that combines a trustworthy double-entry core with explainable, human-supervised machine-learning automation and built-in regional compliance.", AMBER)
S += [sec("Aim, objectives and research questions")]
S += [P("<b>Aim.</b> To specify, justify and partially validate the design of an AI-enabled financial management system suitable for SMEs.")]
S += numbered(["<b>O1</b> – Establish the functional and non-functional requirements of a modern FMS from literature and market analysis.",
               "<b>O2</b> – Identify capability gaps in current products and map them to feasible AI/ML interventions.",
               "<b>O3</b> – Design a system architecture, data model and technology stack that satisfy those requirements.",
               "<b>O4</b> – Prototype and benchmark the core ML components on controlled synthetic data to test feasibility.",
               "<b>O5</b> – Estimate the operational impact, cost, schedule and risks of building and adopting the system."])
S += [P("The objectives are addressed through four research questions:")]
S += numbered(["<b>RQ1</b> – Which capabilities define a modern FMS, and where do current products fall short for SMEs?",
               "<b>RQ2</b> – Which AI/ML techniques are appropriate for each gap, and how well do they perform in a controlled benchmark?",
               "<b>RQ3</b> – What architecture and technology stack deliver ledger integrity, explainable AI and regional compliance at SME cost?",
               "<b>RQ4</b> – What operational and economic impact can reasonably be expected, and under which assumptions?"])
S += [sec("Scope and delimitations")]
S += [P("The proposal covers the accounting core (general ledger, accounts payable and receivable, banking and reconciliation, expenses, budgeting, tax/e-invoicing, reporting), the AI services attached to it, and the platform on which both run. It deliberately excludes payroll computation, inventory/manufacturing, full ERP functionality, direct payment initiation, and statutory consolidation of multi-entity groups; these are listed as future work in Chapter 10. The system is designed for a multi-tenant SaaS deployment, but all regional rules (tax codes, e-invoice schemas, chart-of-accounts templates) are data-driven so that the design is not tied to one country. Malaysia is used as the reference jurisdiction.")]
S += [sec("Significance")]
S += [P("For practitioners, the proposal provides an implementable blueprint with explicit trade-offs. For researchers, it provides a reproducible benchmark harness for finance-specific ML tasks and a transparent method for reporting synthetic-data results without over-claiming. For SMEs, it describes a path to automation that preserves what auditors care about most: traceability, immutability and human accountability.")]
S += [sec("Organisation of the thesis")]
S += [P("Chapter 2 reviews literature and the market. Chapter 3 states the methodology and the evidence standards used. Chapter 4 derives requirements. Chapter 5 presents the architecture, data model and security design. Chapter 6 details the AI/ML components and their benchmark results. Chapter 7 justifies the technology stack. Chapter 8 projects operational and economic impact. Chapter 9 gives the delivery plan and risk register. Chapter 10 concludes. Appendices provide data provenance, illustrative database definitions, experimental details, model assumptions and a glossary.")]

# ============================================================ CH2 LITERATURE REVIEW
S += new_ch("Literature Review and Market Analysis")
S += [sec("Foundations of financial management systems")]
S += [P("Every serious accounting system rests on the <b>double-entry principle</b>: each economic event is recorded as at least two journal lines whose debits equal credits, so that the accounting equation (Assets = Liabilities + Equity) holds after every posting (Pacioli, 1494). This invariant is both a data-quality control and the basis of the trial balance. Modern systems add period locking, reversal-instead-of-edit, and sub-ledgers (accounts payable, accounts receivable, fixed assets) whose control accounts must reconcile to the general ledger."),
      P("From an architectural standpoint, ledgers are naturally <i>event-sourced</i>: the truth is the append-only sequence of postings, and balances are derived views (Fowler, 2005). This idea recurs throughout the proposed design because it simultaneously supports audit, replay and machine-learning feature construction."),
      P("Information-systems research has documented the cost of ignoring such discipline. Panko's review of spreadsheet-error studies found that a large majority of audited spreadsheets contained errors (Panko, 1998), and the widely quoted 'around 94%' figure comes from field audits summarised in that line of work. The point is not the exact percentage but the persistent finding that unconstrained, manually maintained models fail silently — which is the operational situation of many SMEs.")]
S += [sec("Core modules of a modern FMS")]
S += [P("Synthesising vendor documentation, standards and the desk-research report produced for this proposal, Table 2.1 lists the modules expected of a modern FMS and the corresponding design priority in this project.")]
S += table([["Module", "Purpose", "Key capabilities", "Priority"],
            ["General ledger", "System of record", "Chart of accounts, balanced journals, period close, reversals, multi-currency revaluation", "Must"],
            ["Accounts payable", "Supplier bills and payments", "Bill capture/OCR, approval workflow, 3-way match, payment batches, ageing", "Must"],
            ["Accounts receivable", "Customer invoicing and collections", "Invoice templates, e-invoice submission, dunning, credit notes, ageing", "Must"],
            ["Bank &amp; reconciliation", "Cash truth", "Statement import/open banking, rule + ML matching, exceptions queue", "Must"],
            ["Expense management", "Staff spend", "Receipt capture, policy checks, claims approval, reimbursement", "Should"],
            ["Budgeting &amp; forecasting", "Planning", "Budget vs actual, rolling forecast, scenario analysis, cash-flow projection", "Should"],
            ["Tax &amp; e-invoicing", "Compliance", "Tax codes, SST/GST/VAT, MyInvois/Peppol payloads, filing exports", "Must"],
            ["Reporting &amp; dashboards", "Insight", "P&amp;L, balance sheet, cash-flow statement, KPI dashboards, drill-down", "Must"],
            ["Audit &amp; governance", "Trust", "Immutable log, RBAC/ABAC, segregation of duties, evidence export", "Must"],
            ["Integrations/API", "Openness", "REST/webhooks, bank APIs, payment gateways, CSV/ISO 20022 import", "Should"],
            ["AI services", "Automation &amp; foresight", "Categorisation, anomaly detection, forecasting, OCR, NL assistant, XAI", "Must (differentiator)"]],
           [3.2, 3.2, 7.2, 2.4], caption="Core FMS modules and design priority (MoSCoW).")
S += [sec("Market and adoption context")]
S += [P("Estimates of market size depend strongly on definition. Vendor-research firms cited in the desk research place the global financial-software market at roughly USD 55–63 billion in 2024, with the broader fintech sector projected to grow at high-single to mid-teens percentage compound annual growth rates through the early 2030s; the spread of published projections is wide and they are therefore used here only to indicate order of magnitude. Cloud accounting adoption among SMEs is reported to have risen from about two-thirds in 2022 to nearly four-fifths by 2025, which indicates that the target segment is already comfortable with SaaS delivery."),
      P("Table 2.2 collects the operational statistics that motivate the system. All are <i>externally reported</i> and were not independently re-measured by the author; their verification status is recorded in Appendix A.")]
S += table([["Metric", "Reported value", "Year", "Source (as reported)"],
            ["Cost to process one invoice – manual", "≈ USD 15–16 (range 10–40)", "2024", "Multiple fintech / AP-automation studies"],
            ["Cost to process one invoice – automated", "≈ USD 1–3", "2024", "AP-automation vendors and studies"],
            ["Manual invoice data-entry error rate", "≈ 1.6% per invoice", "2024", "Sterling Commerce (as cited)"],
            ["Finance time on manual / transactional work", "30–60%", "2024", "PwC, Deloitte (as cited)"],
            ["Share of close cycle spent on bank reconciliation", "≈ 17%", "2024", "Sage / PwC research (as cited)"],
            ["Average monthly close duration", "7.2–8 working days", "2024–25", "Ventana Research; AICPA benchmark"],
            ["Firms completing quarterly close in 5–6 days", "≈ 38%", "2024", "AICPA benchmark"],
            ["Invoices paid late (SME survey)", "49.3% (2024) vs 43% (2023)", "2024", "FreeAgent SME research"],
            ["Average payment delay", "46 days (2024) vs 34 days (2023)", "2024", "SME industry survey"],
            ["Occupational fraud – typical loss share", "≈ 5% of annual revenue", "2024", "ACFE Report to the Nations 2024"],
            ["Occupational fraud – total losses in study", "> USD 3 billion", "2024", "ACFE Report to the Nations 2024"]],
           [5.0, 4.4, 1.5, 5.1], caption="Operational statistics motivating the system (externally reported; see Appendix A for verification status).")
S += fig("fig_problem_stats.png", "Reported problem indicators: (a) invoice cost, (b) late payment, (c) financial-close duration, (d) share of time and revenue lost. Values are those reported in the sources of Table 2.2; error bars show reported ranges.", 15.5 * cm)
S += [sec("Competitive landscape")]
S += [P("Leading products fall into four groups: enterprise ERP (e.g., SAP-class), mid-market cloud ERP/financials (e.g., Oracle NetSuite, Sage Intacct), SME cloud accounting (e.g., Xero, QuickBooks, Zoho Books) and open-source ERP (e.g., Odoo). Figure 2.2 summarises the author's qualitative assessment of how well each group covers eleven capabilities, based on public product positioning in 2024–25. It is an assessment, not a benchmark: vendor capabilities change quickly and a formal feature audit would be required before commercial positioning."),
      P("Two patterns stand out. First, the <i>core accounting</i> rows are well covered everywhere; competing on bookkeeping alone is not viable. Second, the <i>intelligence</i> rows — proactive anomaly detection, ML forecasting, explainability, natural-language access — are thin across all groups, and the SME-priced groups are weakest in regional e-invoicing depth. That intersection (strong core + explainable intelligence + SME price + regional compliance) is the opening this project targets.")]
S += fig("fig_gap_heatmap.png", "Capability coverage by product group (author's qualitative assessment from public positioning, 2024–25; not a benchmark). The 'Proposed FMS' column shows design targets, not delivered functionality.", 14.5 * cm)
S += [sec("Artificial intelligence and machine learning in finance")]
S += [P("The finance function offers unusually well-structured data (amounts, dates, counterparties, free-text descriptions) and a strong tradition of human review, which makes it a good setting for <i>assistive</i> machine learning. Table 2.3 maps each AI opportunity to a method family, the principal literature, and the maturity judged from the desk research.")]
S += table([["Use case", "Method family", "Principal references", "Maturity / main risk"],
            ["Transaction categorisation", "Char/word n-gram text classifiers, gradient boosting, embeddings", "Chen &amp; Guestrin (2016)", "Mainstream; needs human QA for ambiguous merchants"],
            ["Anomaly / fraud detection", "Isolation Forest, autoencoders, supervised GBM on analyst labels", "Liu et al. (2008); Chandola et al. (2009); Bolton &amp; Hand (2002)", "Emerging–mature; severe class imbalance, label scarcity"],
            ["Cash-flow forecasting", "ETS, ARIMA, Prophet, gradient boosting, Temporal Fusion Transformer", "Hyndman &amp; Athanasopoulos (2021); Taylor &amp; Letham (2018); Lim et al. (2021)", "Emerging; needs ≥ 12 months history; model selection by backtest"],
            ["Invoice / receipt extraction", "OCR + layout-aware / multimodal LLM extraction", "Vendor and open-source document-AI literature", "Mainstream; field-level confidence essential"],
            ["Bank reconciliation", "Fuzzy matching with scored candidates, 1-to-1 assignment", "Record-linkage literature", "Mainstream; 1-to-many splits remain hard"],
            ["Late-payment / credit risk", "Gradient boosting, logistic regression, SHAP", "Lundberg &amp; Lee (2017)", "Mature; fairness and explainability obligations"],
            ["NL finance assistant", "LLM + retrieval-augmented generation, function calling", "Lewis et al. (2020)", "Emerging; hallucination, data leakage"],
            ["Explainability", "SHAP, LIME, reason codes, counterfactuals", "Lundberg &amp; Lee (2017); Ribeiro et al. (2016)", "Standard expectation under EU AI Act high-risk rules"]],
           [3.3, 4.6, 4.4, 3.7], caption="AI/ML opportunities in financial management.")
S += [sec("Regulatory and compliance landscape")]
S += table([["Instrument", "Relevance to the FMS", "Design response"],
            ["Malaysia MyInvois (LHDN) e-invoicing, phased from 1 Aug 2024 by turnover band", "Structured e-invoice (XML/JSON) submitted/validated via API; UUID and QR on validated documents", "Tax &amp; e-invoicing module with schema versioning and a validation rule engine"],
            ["Malaysia PDPA 2010 (Act 709) and 2024 amendments", "Personal data of staff, customers and suppliers", "Data minimisation, encryption, consent/retention rules, breach-notification runbook"],
            ["EU General Data Protection Regulation (GDPR)", "Applies if EU data subjects are served", "Same controls; DPIA template; regional data residency"],
            ["EU AI Act, Regulation (EU) 2024/1689", "Credit-scoring style models may be high-risk; transparency and human oversight", "Model cards, reason codes, human override, logging of AI decisions"],
            ["PCI DSS v4.0", "Only if card data is stored/processed", "Avoid scope by delegating card handling to a certified gateway"],
            ["SOX-style internal control principles; IFRS / MFRS reporting", "Segregation of duties, evidence, traceability", "RBAC/ABAC with SoD rules, immutable audit trail, report templates"],
            ["OWASP ASVS (v5.0, 2025)", "Application-security verification baseline", "Target Level 2 for the whole system; Level 3 for ledger and key management"],
            ["ISO 20022", "Rich structured payment messaging used by banks", "Import/export adapters; internal model uses compatible fields"]],
           [5.4, 5.0, 5.6], caption="Regulatory and standards landscape considered in the design.")
S += [sec("Research gaps")]
S += [P("The review yields ten gaps, of which the following six are addressed directly by this proposal:")]
S += numbered(["<b>G1 – Reactive fraud/error control.</b> Detection is manual and after the fact; ML-based, per-transaction risk scoring at the point of entry is rare in SME tools.",
               "<b>G2 – Residual manual categorisation and matching.</b> Even where automation exists, there is no standard workflow for confidence thresholds and learning from corrections.",
               "<b>G3 – Weak forecasting.</b> Commercial SME tools mostly extrapolate; backtested model selection with uncertainty bands is uncommon.",
               "<b>G4 – Unexplained AI.</b> Outputs without reasons or logs cannot satisfy auditors or emerging regulation.",
               "<b>G5 – Regional compliance as custom work.</b> e-Invoicing and tax rules are hard-coded per vendor, producing lock-in.",
               "<b>G6 – Price-capability mismatch.</b> Governance-grade controls and AI sit in high-priced tiers, leaving SMEs with weaker controls."])
S += [P("The remaining gaps — data silos across multiple entities, natural-language access at production quality, limited interoperability and the absence of standard model-governance tooling — are treated as secondary or future work.")]

# ============================================================ CH3 METHODOLOGY
S += new_ch("Research Methodology")
S += [sec("Research approach")]
S += [P("The work follows the <b>Design Science Research</b> paradigm (Hevner et al., 2004): the artefact is a system design, and rigour comes from grounding the design in prior knowledge, building prototypes of the riskiest elements and evaluating them against explicit criteria. Delivery planning follows an <b>Agile</b> process with two-week sprints (Beck et al., 2001), extended with compliance-by-design checkpoints in sprint planning."),
      P("The research proceeded in five stages: (1) problem identification and desk research, (2) requirements derivation, (3) architecture and data design, (4) component prototyping with benchmark experiments, and (5) impact, cost and risk assessment.")]
S += fig("fig_context.png", "System context diagram showing the actors and external systems that interact with the proposed FMS.", 12.5 * cm)
S += [sec("Evidence standards and data provenance")]
S += [P("Because the proposal mixes external statistics, the author's own computations and assumptions, every quantitative statement is assigned to one of four evidence classes:")]
S += table([["Class", "Meaning", "How it is used"],
            ["E1 – Reported", "Value taken from an external source via desk research; not independently verified by the author", "Motivation only; always attributed; never used as an input to a model without being flagged"],
            ["E2 – Computed", "Result produced by code written for this proposal on synthetic data, with fixed seeds", "Feasibility evidence; upper-bound interpretation"],
            ["E3 – Modelled", "Output of a scenario model whose assumptions are listed in Appendix D", "Projection, with sensitivity analysis"],
            ["E4 – Design target", "Requirement or goal set by the author", "Acceptance criteria for later phases"]],
           [3.0, 7.0, 6.0], caption="Evidence classes used throughout the document.")
S += [P("Several figures supplied by the desk research were <b>excluded</b> because they appeared internally inconsistent, could not be traced to a primary source, or looked implausible (for example, a projected 2026 market value lower than the 2024 value, a reported median fraud loss per case of USD 1.66 million that conflicts with the author's recollection of the ACFE report, and benchmark accuracies for forecasting and fraud detection that came from single, non-comparable studies). Excluded items are listed in Appendix A.")]
S += [sec("Experimental design for the ML prototypes")]
S += [P("Four prototypes were built in Python (scikit-learn 1.x, statsmodels, pandas) and evaluated on synthetic data generated with fixed random seeds, so that every number in Chapter 6 can be regenerated exactly. Synthetic data were chosen because real SME ledgers are confidential and because synthetic generation allows ground truth to be known. Each experiment compares the proposed approach with at least one deliberately simple baseline that represents the status quo of rule-based tooling.")]
S += table([["Prototype", "Synthetic data", "Baseline(s)", "Proposed method(s)", "Metric"],
            ["Categorisation", "12,000 bank-description strings, 12 categories, typos, prefixes, 8 deliberately ambiguous merchants", "Keyword rules", "Char n-gram TF-IDF + logistic regression", "Accuracy; coverage vs accuracy"],
            ["Anomaly detection", f"{R['anomaly_meta']['transactions']:,} transactions, {R['anomaly_meta']['anomaly_rate']*100:.1f}% injected anomalies of 5 kinds", "Fixed threshold; per-vendor z-score", "Isolation Forest; hybrid IForest + GBM", "PR-AUC, ROC-AUC, best-F1"],
            ["Forecasting", "156 weeks of inflows with trend, yearly + month-end seasonality, 4 shocks", "Seasonal naïve", "Holt-Winters; ARIMA+Fourier; gradient boosting", "MAPE over 10 rolling origins, 13-week horizon"],
            ["Reconciliation", "3,000 ledger–bank pairs, 0–3 day lag, 18% with bank fees, noisy descriptions", "Exact match; tolerance rules", "Scored fuzzy matching, 1-to-1 greedy assignment", "Correct auto-match rate"]],
           [2.4, 4.6, 2.6, 3.6, 2.8], caption="Design of the four benchmark experiments.")
S += [sec("Threats to validity")]
S += bullets(["<b>Construct validity.</b> Synthetic anomalies reflect the author's assumptions about fraud patterns; real fraud is adversarial and adapts. Reported precision/recall are therefore optimistic.",
              "<b>Internal validity.</b> Single synthetic seed per experiment; no confidence intervals beyond fold-to-fold variation for forecasting. Replication across seeds is planned.",
              "<b>External validity.</b> Results may not transfer to other languages, industries or ledger conventions; Malaysian merchants are used for categorisation flavour only.",
              "<b>Conclusion validity.</b> Scenario-model outputs depend on stated time-per-task assumptions; sensitivity analysis is provided but cannot replace time-and-motion studies.",
              "<b>Source reliability.</b> Desk-research statistics (E1) vary in quality; none is used as a model input."])

# ============================================================ CH4 REQUIREMENTS
S += new_ch("Requirements Analysis")
S += [sec("Stakeholders and actors")]
S += table([["Actor", "Goals", "Typical permissions"],
            ["Business owner / CFO", "Cash visibility, approvals, KPIs, forecasts", "Approve payments, view all reports, manage users"],
            ["Accountant / bookkeeper", "Accurate, fast posting and reconciliation", "Create/post journals, manage sub-ledgers, review AI suggestions"],
            ["AP/AR clerk", "Capture and process bills/invoices", "Create drafts, submit for approval, no posting rights above threshold"],
            ["Employee", "Submit expense claims", "Create claims, view own status"],
            ["External auditor", "Evidence and traceability", "Read-only access to ledger, audit log and AI decision log"],
            ["System administrator", "Tenant configuration, security", "Roles, integrations, retention; no access to posted-data edits"],
            ["ML steward (internal)", "Model quality and governance", "Model registry, thresholds, drift dashboards; no raw PII beyond need"]],
           [3.6, 6.0, 6.4], caption="Stakeholders and their principal goals.")
S += [sec("Functional requirements")]
S += [P("Table 4.2 lists the functional requirements. Priorities follow MoSCoW: M = must (MVP), S = should (post-MVP release), C = could.")]
S += table([["ID", "Requirement", "Module", "Pri."],
            ["FR-01", "Maintain a hierarchical chart of accounts with templates per jurisdiction", "GL", "M"],
            ["FR-02", "Post journal entries only if total debits equal total credits (enforced in DB)", "GL", "M"],
            ["FR-03", "Prevent edits to posted entries; corrections only by reversal entries", "GL", "M"],
            ["FR-04", "Support accounting periods with soft and hard close", "GL", "M"],
            ["FR-05", "Record multi-currency transactions with FX-rate history and revaluation", "GL", "S"],
            ["FR-06", "Capture supplier bills by upload/email with automatic field extraction and confidence scores", "AP / AI", "M"],
            ["FR-07", "Configurable approval workflows with segregation-of-duties rules", "AP/AR", "M"],
            ["FR-08", "Issue customer invoices, credit notes and statements; track ageing", "AR", "M"],
            ["FR-09", "Submit and validate e-invoices via MyInvois and store returned UUID/QR", "Tax", "M"],
            ["FR-10", "Import bank statements (CSV/OFX/ISO 20022) and, where available, open-banking feeds", "Bank", "M"],
            ["FR-11", "Automatically match bank lines to ledger entries with a score; queue low-score items", "Bank / AI", "M"],
            ["FR-12", "Suggest GL account and tax code per transaction line with top-k options and reasons", "AI", "M"],
            ["FR-13", "Score each transaction for anomaly risk and explain the drivers", "AI", "M"],
            ["FR-14", "Produce cash-flow forecasts (13-week and 12-month) with uncertainty bands", "AI / Budget", "S"],
            ["FR-15", "Create budgets and compare with actuals by account/period", "Budget", "S"],
            ["FR-16", "Capture expense receipts on mobile; apply policy checks", "Expense", "S"],
            ["FR-17", "Provide P&amp;L, balance sheet, cash-flow statement and drill-down to source documents", "Reporting", "M"],
            ["FR-18", "Provide natural-language questions answered via governed queries with cited sources", "AI", "C"],
            ["FR-19", "Log every AI suggestion, confidence, accepted/rejected outcome and reviewer", "AI / Audit", "M"],
            ["FR-20", "Append-only, hash-chained audit log of all state-changing actions", "Audit", "M"],
            ["FR-21", "Role- and attribute-based access control with tenant isolation", "Security", "M"],
            ["FR-22", "REST API and webhooks with scoped tokens and idempotency keys", "Integration", "S"],
            ["FR-23", "Export audit evidence packs (PDF/CSV) for a period", "Audit", "S"],
            ["FR-24", "Self-service data export and deletion per privacy law", "Privacy", "M"]],
           [1.4, 10.4, 2.7, 1.5], caption="Functional requirements.", fs=7.8)
S += [sec("Non-functional requirements")]
S += table([["ID", "Category", "Requirement (design target, evidence class E4)", "Verification"],
            ["NFR-01", "Performance", "p95 API latency &lt; 300 ms for ledger reads and &lt; 500 ms for journal posting at 50 req/s per tenant cluster", "Load test (k6)"],
            ["NFR-02", "Scalability", "MVP sized for 50,000 journal lines/day; designed to scale 20× by read replicas and partitioning", "Capacity test"],
            ["NFR-03", "Availability", "99.9% monthly availability; RPO ≤ 15 min, RTO ≤ 1 h", "DR drills"],
            ["NFR-04", "Integrity", "Zero unbalanced posted entries; hash-chain verification passes daily", "Automated invariant job"],
            ["NFR-05", "Security", "OWASP ASVS Level 2 overall; Level 3 for ledger, auth and key management", "SAST/DAST, pen-test"],
            ["NFR-06", "Privacy", "Encryption in transit (TLS 1.3) and at rest; field-level encryption for PII; PII redaction before external LLM calls", "Review + tests"],
            ["NFR-07", "Explainability", "Every AI output shows confidence and top reasons; thresholds configurable per tenant", "UX review"],
            ["NFR-08", "Usability", "WCAG 2.1 AA; English and Bahasa Malaysia UI; task completion ≥ 90% in usability tests", "Usability study"],
            ["NFR-09", "Maintainability", "Module boundaries enforced by lint rules; ≥ 80% unit-test coverage on domain layer", "CI gates"],
            ["NFR-10", "Auditability", "Retain audit and AI-decision logs ≥ 7 years (configurable)", "Retention policy test"],
            ["NFR-11", "Portability", "Run on any Kubernetes cluster; no proprietary managed-service lock-in for core data", "IaC review"]],
           [1.6, 2.3, 9.6, 2.5], caption="Non-functional requirements.", fs=7.8)

# ============================================================ CH5 SYSTEM DESIGN
S += new_ch("System Architecture and Design")
S += [sec("Architectural drivers and style selection")]
S += [P("The dominant drivers are, in order: (1) <b>ledger integrity</b> — no design choice may compromise atomic, balanced posting; (2) <b>auditability</b>; (3) <b>time-to-market for a small team</b>; (4) <b>AI evolvability</b> — models change faster than accounting rules; and (5) <b>cost at SME scale</b>. These favour a <i>modular monolith</i> for the transactional core (one deployable, one ACID database, strict internal module boundaries) with the ML capability separated as a service because it has a different language ecosystem, scaling profile and release cadence. Fowler's 'monolith first' guidance (2015) and the operational overhead documented for microservices (Newman, 2021) support this choice for a team of this size; the module boundaries are drawn so that AP/AR, banking or AI could later be extracted without schema surgery.")]
S += table([["Criterion", "Modular monolith + ML sidecar (chosen)", "Full microservices", "Serverless functions"],
            ["Atomic ledger posting", "Native (single DB transaction)", "Needs sagas / 2-phase patterns", "Awkward; connection limits"],
            ["Operational complexity", "Low–moderate", "High (service mesh, tracing, many pipelines)", "Moderate; vendor-specific"],
            ["Team size needed (MVP)", "4–8 engineers", "10+ engineers", "4–8 engineers"],
            ["Independent scaling of AI", "Yes (sidecar)", "Yes", "Yes"],
            ["Cost at low volume", "Low", "Higher baseline", "Lowest idle cost"],
            ["Path to extraction", "Clear (module = future service)", "n/a", "Limited"]],
           [3.5, 4.8, 3.9, 3.8], caption="Architecture style comparison.")
S += [sec("Logical architecture")]
S += [P("Figure 5.1 shows the five-layer logical architecture on a landscape page. Clients reach the system through a CDN/WAF and an API gateway; authentication and fine-grained authorisation are applied before any module is invoked. The application layer contains nine business modules and a shared kernel that owns the ledger posting engine, domain-event outbox, FX service, tenant context and workflow scheduler. The AI layer exposes seven services behind a single internal API. The data layer is PostgreSQL for transactional data (with pgvector for embeddings), Redis for cache/sessions, RabbitMQ for events and jobs, object storage for documents, MLflow for model registry and a hash-chained audit store.")]
S += [NextPageTemplate("land"), PageBreak()]
S += fig("fig_architecture.png", "Layered logical architecture of the proposed FMS (modular monolith with a Python machine-learning sidecar).", 21.5 * cm)
S += [NextPageTemplate("port"), PageBreak()]
S += [sec("Module responsibilities and boundaries")]
S += table([["Module", "Owns (data)", "Publishes events", "Consumes / calls"],
            ["General ledger (kernel)", "account, journal_entry, journal_line, fx_rate, period", "EntryPosted, EntryReversed, PeriodClosed", "—  (other modules call it; it calls none)"],
            ["Accounts payable", "invoice (AP), invoice_line, payment, document", "BillReceived, BillApproved, PaymentMade", "GL posting, AI (OCR, categorise, anomaly)"],
            ["Accounts receivable", "invoice (AR), invoice_line, contact", "InvoiceIssued, PaymentReceived", "GL posting, Tax/e-invoice"],
            ["Bank &amp; reconciliation", "bank_account, bank_transaction, reconciliation_match", "BankLineImported, MatchConfirmed", "GL posting, AI matcher"],
            ["Expense", "expense, document", "ClaimSubmitted, ClaimApproved", "GL posting, AI categoriser"],
            ["Budget &amp; forecast", "budget, budget_line", "BudgetPublished", "GL read model, AI forecaster"],
            ["Tax &amp; e-invoicing", "tax_code, e-invoice payloads", "EInvoiceValidated", "AR, external LHDN API"],
            ["Audit &amp; compliance", "audit_log, evidence packs", "—", "All modules (subscribes to all events)"],
            ["AI services", "ml_model, ai_prediction, feature store", "PredictionMade, FeedbackRecorded", "Read-only views of ledger; MLflow"]],
           [3.4, 5.0, 3.8, 3.8], caption="Module ownership and event contracts (cross-module calls go through public interfaces or events only).", fs=7.8)
S += [sec("Data architecture")]
S += [sec("Entity-relationship model", 3)]
S += [P("The relational model has 22 entities in seven groups (Figure 5.2, landscape). Design decisions that matter for correctness are summarised in Table 5.3. Money is stored as exact <font name=\"Courier\">NUMERIC(19,4)</font> together with an ISO 4217 currency code; floating-point types are never used. Posted journals are immutable: the database rejects UPDATE/DELETE on them, and a reversal creates a new entry that references the original via <font name=\"Courier\">reversal_of</font>. A deferred constraint trigger checks that every entry balances at commit time. Every tenant-scoped table carries <font name=\"Courier\">org_id</font> and is protected by PostgreSQL row-level security.")]
S += [NextPageTemplate("land"), PageBreak()]
S += fig("fig_erd.png", "Entity-relationship diagram of the proposed FMS data model (22 entities; tenant org_id links to organization omitted on most tables for readability).", 24.0 * cm)
S += [NextPageTemplate("port"), PageBreak()]
S += table([["Decision", "Choice", "Rationale"],
            ["Monetary type", "NUMERIC(19,4) + currency code", "Exact arithmetic; avoids binary-float rounding; supports 4-dp FX and unit prices"],
            ["Balanced entries", "Deferred constraint trigger: SUM(debit) = SUM(credit) per entry", "Invariant enforced at the data layer, independent of application bugs"],
            ["Immutability", "Triggers block UPDATE/DELETE on posted entries; corrections via reversal", "Matches accounting practice and audit expectations"],
            ["Audit trail", "Append-only audit_log with prev_hash/hash chain (SHA-256 of canonical record + previous hash)", "Tamper evidence; daily verification job; anchoring of the head hash externally is a future option"],
            ["Multi-tenancy", "Shared schema + org_id + row-level security", "Cost-efficient; RLS provides defence in depth against missing WHERE clauses"],
            ["Source linkage", "journal_entry.source_type/source_id + invoice.entry_id", "Drill-down from any report line to document and bank line"],
            ["AI traceability", "ai_prediction stores model version, score, explanation JSONB, reviewer, outcome", "Reproducibility and regulatory evidence; feeds retraining labels"],
            ["Indexing / partitioning", "Composite indexes on (org_id, entry_date); range-partition journal_line by year when &gt; 100 M rows", "Predictable reporting performance"]],
           [3.0, 6.0, 7.0], caption="Key data-design decisions.", fs=7.8)
S += [sec("Core workflow and state design")]
S += [P("Figure 5.3 shows the end-to-end flow for a supplier invoice, the most AI-intensive workflow. Two design principles are visible: AI output is always an <i>advisory input to a human decision</i> (steps 8–9), and the posting step (10–11) is atomic — the journal entry and its audit record commit or fail together. Figure 5.4 gives the invoice lifecycle; an erroneous posted invoice can only be voided by a reversal entry.")]
S += fig("fig_sequence.png", "Sequence diagram: supplier invoice capture, AI assistance, approval and atomic posting.", 15.5 * cm)
S += fig("fig_states.png", "Invoice life-cycle state machine.", 12.5 * cm)
S += [sec("Interface design")]
S += table([["Method and path", "Purpose", "Notes"],
            ["POST /v1/journal-entries", "Create and post a balanced entry", "Idempotency-Key header; 422 if unbalanced; 409 if period closed"],
            ["POST /v1/journal-entries/{id}/reverse", "Reverse a posted entry", "Creates new entry with reversal_of reference"],
            ["POST /v1/bills", "Upload supplier bill (multipart)", "Returns 202 + extraction job id; webhook on completion"],
            ["GET /v1/bills/{id}/suggestions", "AI categorisation and anomaly info", "Returns top-3 with score, reasons, model version"],
            ["POST /v1/suggestions/{id}/feedback", "Accept / correct / reject", "Stored as training label and audit event"],
            ["POST /v1/bank-accounts/{id}/statements", "Import statement", "CSV, OFX, ISO 20022 camt.053"],
            ["GET /v1/reconciliation/proposals", "Proposed matches with scores", "Pagination; filter by score band"],
            ["GET /v1/forecast/cash?horizon=13w", "Cash forecast with intervals", "Returns p10/p50/p90 per week and model id"],
            ["POST /v1/assistant/query", "Natural-language question", "Answer + cited records; executes only whitelisted parameterised queries"],
            ["GET /v1/audit/verify?from=&amp;to=", "Verify hash chain for a range", "Auditor role; returns first break if any"]],
           [5.5, 4.8, 5.7], caption="Illustrative REST interface (OpenAPI 3.1 to be published with the MVP).", fs=7.8)
S += [sec("Security architecture")]
S += [P("Security is designed around the STRIDE threat categories and the OWASP ASVS control families. Table 5.5 maps principal threats to controls. The ML sidecar is treated as an untrusted-by-default internal consumer: it receives only the minimum fields required and never holds ledger-write credentials; all writes occur through the API with the user's or a scoped service identity.")]
S += table([["Threat (STRIDE)", "Example in FMS", "Control"],
            ["Spoofing", "Stolen credentials used to approve payments", "OIDC with MFA, short-lived tokens, device binding, step-up auth for approvals"],
            ["Tampering", "Editing posted entries or the audit log", "Immutable posting rules, DB triggers, hash chain, least-privilege DB roles"],
            ["Repudiation", "User denies approving a bill", "Signed audit records with actor, IP, device, before/after"],
            ["Information disclosure", "Cross-tenant data leak; PII sent to external LLM", "Row-level security, field encryption, PII redaction, zero-retention LLM contracts, egress allow-list"],
            ["Denial of service", "Flooding upload/OCR endpoints", "WAF, rate limiting, queue back-pressure, per-tenant quotas"],
            ["Elevation of privilege", "Clerk posts above approval limit", "ABAC with amount thresholds, segregation-of-duties rules, periodic access review"],
            ["AI-specific", "Prompt injection through invoice text; poisoned feedback labels", "Treat document text as data not instructions, tool whitelisting, label anomaly checks, canary models"]],
           [3.2, 5.2, 7.6], caption="Threat model summary and controls.", fs=7.8)
S += [sec("Deployment architecture")]
S += [P("The reference deployment runs on Kubernetes in a single cloud region across multiple availability zones, with the data tier in private subnets, point-in-time recovery backups, and an observability stack based on OpenTelemetry. Infrastructure is declared in Terraform and delivered by CI/CD with image scanning, so that any compliant Kubernetes provider can host it (NFR-11). For the MVP a managed PostgreSQL service is acceptable provided logical backups remain portable.")]
S += fig("fig_deployment.png", "Reference deployment architecture.", 15.5 * cm)

# ============================================================ CH6 AI
S += new_ch("AI and Machine-Learning Design and Evaluation")
S += [sec("Design principles for the AI layer")]
S += numbered(["<b>Assist, don't decide.</b> Models propose; accountants dispose. Every proposal carries a calibrated confidence and top reasons.",
               "<b>Confidence-routed automation.</b> Items above a tenant-configurable threshold are auto-prepared, the rest are queued for review; the threshold is chosen from the coverage–accuracy curve (Section 6.2).",
               "<b>Feedback is data.</b> Accept/correct/reject outcomes are stored as labels and drive scheduled retraining.",
               "<b>Reproducible and reversible.</b> Each prediction records model version and inputs; AI-created postings can be reversed like any other.",
               "<b>Least data.</b> Features are derived inside the platform; free-text sent to external LLMs is redacted."])
S += fig("fig_mlpipeline.png", "ML lifecycle: event-sourced features, offline training, registry with approval gate, online serving, human review and drift monitoring.", 16 * cm)
S += [sec("Transaction categorisation")]
S += [P(f"<b>Method.</b> Bank descriptions are normalised and converted into character n-gram (2–5) TF-IDF vectors, then classified with multinomial logistic regression. Character n-grams are robust to typos, concatenated tokens and store numbers. <b>Data.</b> 12,000 synthetic descriptions over 12 categories (utilities, transport, F&amp;B, software, payroll, rent, marketing, tax, travel, insurance, office, customer receipts) with Malaysian-style merchants, payment-channel prefixes, random typos and 12% of rows drawn from eight deliberately ambiguous merchants (e.g., a ride-hailing/food-delivery merchant that is legitimately transport, food or travel depending on context). 3,000 rows are held out for testing."),
      P(f"<b>Results.</b> With the full 9,000-row training pool the classifier reaches <b>{pct(C['ml_acc_full'])}</b> accuracy versus <b>{pct(C['rule_baseline_acc'])}</b> for the keyword-rule baseline (Figure 6.2, left). Accuracy exceeds 88% with only 500 labelled transactions and plateaus near 93%, the residual error being almost entirely the ambiguous merchants, which are irreducible from text alone. This shape matters commercially: a new tenant can get useful suggestions after roughly one month of corrections, and pre-training on pooled, anonymised data could shorten this further. Confidence-based routing (right panel) shows that auto-posting predictions whose confidence is at least {hit['threshold']:.2f} would cover {pct(hit['coverage'],0)} of transactions at {pct(hit['accuracy'])} accuracy, leaving the remaining {100-hit['coverage']*100:.0f}% for human review.")]
S += fig("fig_categorisation.png", "Categorisation: learning curve vs. keyword rules (left) and coverage-accuracy trade-off under confidence routing (right). Synthetic data.", 15.5 * cm)
S += [sec("Anomaly and fraud detection")]
S += [P(f"<b>Method.</b> Each transaction is described by log-amount, deviation from the vendor's historical amount (vendor-level z-score), duplicate flag (same vendor and amount seen before), off-hours and weekend indicators, hour, day of week and a round-number flag. Three detectors are compared with a fixed-threshold rule: a per-vendor z-score rule, an unsupervised Isolation Forest (Liu et al., 2008), and a <i>hybrid</i> in which the Isolation-Forest score is added as a feature to a gradient-boosted classifier trained on analyst-labelled alerts. <b>Data.</b> {R['anomaly_meta']['transactions']:,} synthetic transactions with {R['anomaly_meta']['anomaly_rate']*100:.1f}% anomalies: inflated amounts, off-hours entries, just-below-threshold round amounts, large Sunday payments and exact duplicates; 40% held out."),
      P("<b>Results.</b> Table 6.1 and Figure 6.3 show that a fixed amount threshold is almost useless (average precision about 0.1) because anomalies are anomalous <i>relative to the vendor</i>, not in absolute terms. Per-vendor context raises average precision to about 0.36 and the unsupervised Isolation Forest to 0.46 (with a much higher ROC-AUC, 0.95, indicating good ranking but a hard precision/recall trade-off at low prevalence). Once analyst feedback labels are available, the hybrid model reaches an average precision of 0.83 and a best-F1 of 0.77 at 87% precision and 69% recall. The practical reading is a staged deployment: start with unsupervised scoring plus vendor rules on day one, then switch on the supervised layer as reviewers accumulate labels.")]
rows = [["Detector", "PR-AUC", "ROC-AUC", "Best F1", "Precision @F1", "Recall @F1"]]
for k, v in A.items():
    rows.append([k, f"{v['PR_AUC']:.3f}", f"{v['ROC_AUC']:.3f}", f"{v['best_F1']:.3f}", f"{v['precision']:.3f}", f"{v['recall']:.3f}"])
S += table(rows, [5.6, 2.0, 2.0, 2.0, 2.4, 2.0], caption="Anomaly-detection benchmark (synthetic data, 40% hold-out).")
S += fig("fig_anomaly.png", "Anomaly detection: precision-recall curves (left) and precision/recall at the best-F1 operating point (right). The hybrid model uses analyst labels; the others do not.", 15.5 * cm)
S += [sec("Cash-flow forecasting")]
S += [P(f"<b>Method.</b> Four forecasters are compared on weekly inflows with a 13-week horizon using rolling-origin evaluation (ten origins, the first after 104 weeks of history): seasonal naïve; Holt-Winters additive trend and seasonality; ARIMA(1,1,1) with three Fourier terms for yearly seasonality (dynamic harmonic regression); and a gradient-boosting regressor on lag features with recursive prediction. <b>Data.</b> 156 synthetic weeks with linear growth, yearly seasonality, a month-end effect, Gaussian noise and four negative 'delayed payment' shocks."),
      P(f"<b>Results.</b> Holt-Winters ({F['Holt-Winters (ETS)']['MAPE']:.1f}% MAPE) and ARIMA with Fourier terms ({F['ARIMA + Fourier']['MAPE']:.1f}%) clearly beat seasonal naïve ({F['Seasonal naive']['MAPE']:.1f}%), while the gradient-boosting model ({F['Gradient boosting']['MAPE']:.1f}%) was <i>worse</i> than both classical models in this short-history setting. This is an honest and useful result: with about two years of weekly data, classical statistical models are hard to beat, and deep-learning forecasters such as the Temporal Fusion Transformer (Lim et al., 2021) should be reserved for tenants with long, multi-signal histories. The system therefore adopts <b>backtest-driven model selection per tenant</b> — the champion model is whichever has the lowest rolling-origin error — and always publishes prediction intervals rather than a single line.")]
S += fig("fig_forecast.png", "Forecasting: 13-week-ahead forecasts at the final origin (left) and mean MAPE over ten rolling origins (right). Synthetic data.", 15.5 * cm)
S += [sec("Bank reconciliation")]
S += [P(f"<b>Method.</b> Candidate (bank line, ledger entry) pairs are generated within an amount window that allows for bank charges (up to 3.00) and a −1 to +4 day posting lag, scored as 0.5 × amount agreement + 0.2 × date proximity + 0.3 × description similarity (sequence-matcher ratio), and assigned one-to-one greedily in descending score with a minimum score of 0.62. <b>Data.</b> 3,000 synthetic pairs; 18% have a bank fee deducted; bank descriptions are truncated, re-prefixed and noisy. <b>Results.</b> Exact amount-and-date matching correctly matches only {pct(RC['Exact amount+date'])}; tolerance rules (exact amount, ±3 days) reach {pct(RC['Tolerance rules'])}, being unable to handle fee-adjusted amounts; scored fuzzy matching reaches <b>{pct(RC['Scored fuzzy matching'])}</b> with {RC['wrong_fuzzy']} incorrect match out of {RC['n']:,}. Real data will include one-to-many (batch) payments, partial payments and timing differences across month-ends, so production auto-match rates will be lower; the design therefore keeps a review queue ordered by score and records every confirmed or corrected match as training data.")]
S += fig("fig_recon.png", "Bank reconciliation: correct auto-match rate by method (3,000 synthetic pairs).", 9.5 * cm)
S += [sec("Document extraction and natural-language assistant")]
S += [P("These two components were <i>not</i> benchmarked in this proposal because meaningful evaluation requires real documents and real user questions. Their design is nevertheless constrained by lessons from the other experiments."),
      P("<b>Invoice/receipt extraction.</b> An OCR plus layout-aware or multimodal-LLM pipeline returns structured fields (vendor, tax id, date, currency, lines, tax, total) <i>with per-field confidence</i>. Arithmetic cross-checks (line sum = subtotal, subtotal + tax = total) and master-data lookups (known vendor tax id) provide independent validation. Fields below threshold are highlighted for the reviewer. Acceptance target: ≥ 95% correct header fields and ≥ 90% correct line items on a labelled sample of 500 real invoices before enabling auto-posting.")]
S += [P("<b>Natural-language assistant.</b> The assistant answers questions such as 'what was my travel spend last quarter versus budget?'. To limit hallucination and injection risk it does <b>not</b> generate free-form SQL. Instead, the LLM selects among a whitelist of parameterised query tools (function calling) over read-only reporting views, receives the result rows, and must cite the records it used; answers without citations are suppressed. All prompts are logged, document text is treated strictly as data, and PII is redacted or tokenised before leaving the tenant boundary. Acceptance target: ≥ 90% correct answers on a curated set of 200 questions with zero un-cited numeric claims.")]
S += [sec("Explainability, governance and monitoring")]
S += bullets(["<b>Reason codes.</b> Tree-based models expose SHAP contributions (Lundberg &amp; Lee, 2017); the UI shows the top three drivers in plain language, e.g. 'amount is 3.4 standard deviations above this vendor's norm'.",
              "<b>Model cards and registry.</b> Each model version has a card (data, metrics by slice, intended use, limitations) stored in MLflow; promotion to production requires an ML-steward approval and a shadow-mode period.",
              "<b>Drift and quality monitoring.</b> Population-stability index on key features, accuracy against reviewer outcomes, calibration curves and alert-rate dashboards; automatic fallback to the previous champion if thresholds are breached.",
              "<b>Fairness and bias.</b> Models do not use protected attributes; slices by vendor size and industry are reviewed to avoid systematically over-flagging small suppliers.",
              "<b>Human oversight.</b> Auto-posting is opt-in per tenant and per category, limited by amount, and always reversible."])
S += [sec("Summary of prototype results")]
S += table([["Component", "Baseline", "Proposed", "Metric", "Interpretation"],
            ["Categorisation", pct(C["rule_baseline_acc"]), pct(C["ml_acc_full"]), "Accuracy", "Large gain; remaining error is genuinely ambiguous merchants"],
            ["Anomaly detection", f"AP {A['Fixed amount threshold']['PR_AUC']:.2f}", f"AP {A['Hybrid (IForest + GBM, analyst labels)']['PR_AUC']:.2f}", "Average precision", "Needs analyst labels for best results; unsupervised start"],
            ["Forecasting", f"{F['Seasonal naive']['MAPE']:.1f}%", f"{F['Holt-Winters (ETS)']['MAPE']:.1f}%", "MAPE, 13 weeks", "Classical models win on short history; select by backtest"],
            ["Reconciliation", pct(RC["Tolerance rules"]), pct(RC["Scored fuzzy matching"]), "Correct auto-match", "Real-world rate will be lower (batch / partial payments)"]],
           [3.0, 2.2, 2.2, 3.0, 5.6], caption="Prototype benchmark summary (evidence class E2, synthetic data).")
S += callout("How to read these results", "All four experiments use synthetic data whose difficulty was set by the author. They show that the chosen techniques are <i>capable</i> of the stated improvement and expose design lessons (confidence routing, label-driven staging, backtest-based model selection). They do not predict field accuracy; the first production milestone is therefore a shadow-mode evaluation on real tenant data.", AMBER)

# ============================================================ CH7 TECH STACK
S += new_ch("Technology Stack")
S += [sec("Selection principles")]
S += bullets(["<b>Boring where it matters.</b> The ledger uses PostgreSQL, a mature ACID database, rather than novel stores.",
              "<b>One language per concern.</b> TypeScript for web and API; Python for ML.",
              "<b>Open and portable.</b> Open-source components and Kubernetes avoid proprietary lock-in (NFR-11).",
              "<b>Operable by a small team.</b> Managed services are acceptable when data remain portable."])
S += [sec("Recommended stack")]
S += table([["Layer", "Choice", "Main alternatives considered", "Rationale"],
            ["Frontend", "Next.js 14+ / React, TypeScript, Tailwind, TanStack Query, Recharts/ECharts", "Vue/Nuxt, Angular, SvelteKit", "Largest ecosystem and talent pool; SSR for fast first paint; strong dashboard libraries"],
            ["API / business logic", "Node.js with NestJS (TypeScript), modular structure", "Spring Boot, .NET, Django", "Module system maps to bounded contexts; shared types with frontend; see Section 7.3"],
            ["ML services", "Python 3.12, FastAPI, scikit-learn, XGBoost/LightGBM, statsmodels, Prophet, PyTorch, SHAP", "Java ML, R, cloud AutoML", "Richest ML ecosystem; same libraries as the prototypes in Chapter 6"],
            ["Database", "PostgreSQL 16 (ACID, RLS, JSONB, partitioning) + pgvector", "MySQL, SQL Server, CockroachDB, event-store DB", "Strong constraints and triggers for ledger invariants; single store for relational + vector data"],
            ["Cache / sessions", "Redis 7", "Memcached, Valkey", "Sub-millisecond balances cache, rate limiting, ephemeral sessions"],
            ["Messaging", "RabbitMQ (MVP), Kafka when volume warrants", "Kafka from day one, SQS/Pub-Sub", "Simpler ops for MVP volumes; transactional outbox keeps DB and events consistent"],
            ["Object storage", "S3-compatible (S3, MinIO) with server-side encryption", "Database blobs, NFS", "Cheap, durable store for documents; lifecycle policies"],
            ["ML platform", "MLflow (tracking, registry), Evidently (drift), Airflow/dbt for pipelines", "Kubeflow, SageMaker, Vertex AI", "Lightweight, portable, adequate for dozens of models"],
            ["LLM / OCR", "Provider-agnostic gateway (Claude, GPT-class, open-weights fallback); Tesseract/PaddleOCR + multimodal LLM", "Single-vendor lock-in", "Swap models by cost/quality; zero-retention terms; redaction layer"],
            ["Identity &amp; secrets", "Keycloak or managed OIDC IdP; HashiCorp Vault / cloud KMS", "Home-grown auth", "Standards-based MFA, SSO; secrets never in code"],
            ["Infrastructure", "Docker, Kubernetes, Helm, Terraform", "ECS, Nomad, VMs", "Portable, scalable, declarative"],
            ["CI/CD &amp; quality", "GitHub Actions, Trivy, Snyk/Dependabot, SonarQube, Playwright, k6", "GitLab CI, Jenkins", "Shift-left security, automated gates for coverage and invariants"],
            ["Observability", "OpenTelemetry, Prometheus, Grafana, Loki, Sentry", "Datadog, New Relic", "Open standards; avoids per-host pricing at small scale"]],
           [2.4, 4.7, 3.7, 5.2], caption="Technology stack by layer, with alternatives and rationale.", fs=7.6)
S += [sec("Backend decision matrix")]
cands = ["NestJS (TS)", "Spring Boot", ".NET", "FastAPI", "Django"]
crit = ["Ecosystem and hiring", "Type safety / maintainability", "Fit for modular monolith", "ML interoperability", "Raw performance", "Financial-grade libraries", "Learning curve for small team"]
sc = [[4, 4, 5, 3, 4, 3, 4], [5, 5, 4, 2, 4, 5, 2], [4, 5, 4, 2, 5, 4, 3], [4, 3, 3, 5, 4, 2, 4], [4, 3, 4, 4, 3, 3, 4]]
wA = [.20, .20, .15, .15, .10, .10, .10]; wB = [.20, .15, .15, .10, .10, .10, .20]
def tot(s, w): return sum(a * b for a, b in zip(s, w))
rows = [["Criterion", "Weight A", "Weight B"] + cands]
for i, c in enumerate(crit):
    rows.append([c, f"{wA[i]*100:.0f}%", f"{wB[i]*100:.0f}%"] + [str(sc[j][i]) for j in range(5)])
rows.append(["<b>Weighted total – scenario A (enterprise-style team)</b>", "", ""] + [f"<b>{tot(sc[j], wA):.2f}</b>" for j in range(5)])
rows.append(["<b>Weighted total – scenario B (small team, shared TypeScript)</b>", "", ""] + [f"<b>{tot(sc[j], wB):.2f}</b>" for j in range(5)])
S += table(rows, [4.6, 1.4, 1.4, 1.7, 1.7, 1.7, 1.7, 1.8], caption="Weighted decision matrix for the API framework (scores 1–5 are the author's judgement; evidence class E4).", fs=7.6)
S += [P(f"Under scenario A, Spring Boot ({tot(sc[1], wA):.2f}) edges NestJS ({tot(sc[0], wA):.2f}); under scenario B, which weights learning curve and ecosystem more heavily for a small team that already writes the frontend in TypeScript, NestJS leads ({tot(sc[0], wB):.2f} vs {tot(sc[1], wB):.2f}). The spread is small, so the recommendation is deliberately conditional: <b>choose NestJS if the team is TypeScript-first; choose Spring Boot or .NET if it is already strong in the JVM/.NET ecosystem</b>. Because the ML layer is a separate Python service and the data model is framework-independent, this decision is reversible at moderate cost."),
      P("Python frameworks score highest on ML interoperability but lower on module structure for a large transactional codebase; this is the reason FastAPI is used for the ML sidecar rather than the core API.")]
S += [sec("Cloud and cost considerations")]
S += [P("Infrastructure cost is dominated by the managed database, Kubernetes node pool and LLM/OCR usage. LLM cost is controlled by routing: deterministic parsers and small models handle most documents, with the large model used only for low-confidence cases, and by caching. The desk-research report quoted very large monthly cloud figures for revenue-scale systems; these were not retained because they could not be traced to a source. Chapter 8 instead uses a conservative flat operating-cost assumption (USD 14k/month after launch) clearly labelled as an assumption.")]

# ============================================================ CH8 IMPACT
S += new_ch("Projected Impact and Economic Analysis")
S += [sec("Scenario model")]
S += [P("To show what the system would look like when particular modules are adopted, a transparent scenario model estimates the monthly finance-team workload of a reference SME that processes 1,500 invoices and 6,000 bank transactions per month. The system is adopted in six stages (S0 = spreadsheets, S1 = ledger and AP/AR workflow, S2 = automatic bank reconciliation, S3 = AI categorisation, S4 = invoice OCR, S5 = anomaly detection and forecasting). Per-task times and automation rates are listed in Appendix D. They are assumptions (evidence class E3), deliberately more conservative than the prototype results — for example 85% auto-match and 90% auto-categorisation versus 99.9% and 96% in the synthetic benchmarks.")]
S += fig("fig_impact_hours.png", f"Projected monthly finance-team hours by adoption stage (left) and sensitivity to the share of modelled savings realised (right). Base case: {hrs[0]:.0f} to {hrs[-1]:.0f} hours ({red[-1]:.0f}% reduction); at 50–70% realisation the reduction is {I['sens']['50']:.0f}–{I['sens']['70']:.0f}%. Scenario model, not measured data.", 16 * cm)
S += [P(f"Three observations follow. First, the biggest single steps come from reconciliation (S2: −{hrs[1]-hrs[2]:.0f} h) and invoice OCR (S4: −{hrs[3]-hrs[4]:.0f} h), because these tasks are high-volume and repetitive. Second, categorisation (S3: −{hrs[2]-hrs[3]:.0f} h) is smaller in hours but important for data quality, since consistent categories drive every report and forecast. Third, the final stage reduces review and planning time by shifting from sampling to exception-driven work. Even in the pessimistic band the system removes roughly 40–50% of workload, which is the number that should be validated first in a pilot.")]
S += [sec("Unit economics of invoice processing")]
S += [P(f"Using the reported per-invoice costs (Table 2.2) as assumptions of USD 15.5 for manual and USD 2.0 for automated processing, a business handling 1,000 invoices per month saves about USD {I['inv_saving_1000']/1000:.0f}k per year (Figure 8.2). The model is linear and ignores error-correction costs and early-payment discounts, both of which would increase the benefit; it also ignores subscription fees, which would reduce it.")]
S += fig("fig_invoice_cost.png", "Annual invoice-processing cost versus monthly volume under the reported manual and automated unit costs (assumptions). The shaded area is the modelled annual saving.", 10.5 * cm)
S += [sec("Key performance indicators")]
S += table([["KPI", "Baseline (reference SME)", "Target at pilot exit", "Measurement"],
            ["Finance-team hours per month", f"{hrs[0]:.0f} h (modelled)", f"≤ {hrs[0]*0.6:.0f} h (≥ 40% reduction)", "Time-tracking before/after in pilot tenants"],
            ["Monthly close duration", "7–8 working days (reported industry average)", "≤ 5 days", "Close checklist timestamps"],
            ["Auto-categorised share of transactions", "0%", "≥ 85% at ≥ 95% accuracy", "Reviewer outcomes in ai_prediction"],
            ["Auto-reconciled share of bank lines", "0%", "≥ 85% with ≤ 0.5% wrong matches", "reconciliation_match audit"],
            ["Duplicate / anomalous payments caught pre-payment", "Not measured", "≥ 80% recall on seeded test cases", "Red-team seeding + analyst labels"],
            ["Forecast error (13-week MAPE)", "Not available", "≤ 10% on tenants with ≥ 18 months history", "Rolling-origin backtest in production"],
            ["Unbalanced posted entries", "n/a", "0", "Nightly invariant job"],
            ["System availability", "n/a", "≥ 99.9%", "Uptime monitoring"]],
           [4.6, 3.8, 4.0, 3.6], caption="Success metrics (targets are design goals, evidence class E4).", fs=7.8)
S += [sec("Cost and break-even analysis")]
S += [P(f"The desk research estimates a commercial-grade MVP (GL, AP/AR, bank reconciliation, basic reporting, RBAC, audit log, ML integration, security hardening and regional compliance) at <b>about 30 weeks, an average of eight full-time-equivalents, and USD 400–555k</b> at in-house or nearshore rates, with a further USD 150–250k for production hardening. These are E1 estimates from a single report and depend heavily on local salary levels; a university or solo prototype would be a small fraction of this and would cover a thinner scope (GL, AP, reconciliation and two AI modules)."),
      P(f"Figure 8.3 (right) shows an <i>illustrative</i> SaaS break-even under assumptions of an initial capital outlay of USD 478k (the midpoint), pre-launch spend of USD 3k/month, post-launch operating cost of USD 14k/month, 2% monthly churn, and the stated price and net tenant-growth rates. Cumulative cash turns positive after about <b>{be_vals[0]} months at USD 49/tenant with +25 tenants/month</b>, <b>{be_vals[1]} months at USD 99 with +25</b>, and <b>{be_vals[2]} months at USD 99 with +50</b>, all counted from project start. The message is not the specific month but the sensitivity: viability depends on acquiring a few hundred paying tenants, which makes go-to-market and retention at least as important as engineering cost.")]
S += fig("fig_cost.png", "MVP cost by phase with reported ranges (left) and illustrative SaaS break-even under three pricing/growth scenarios (right). Assumptions in Appendix D.", 16 * cm)

# ============================================================ CH9 PLAN & RISK
S += new_ch("Project Plan and Risk Management")
S += [sec("Delivery approach")]
S += [P("Delivery uses Scrum with two-week sprints, trunk-based development, feature flags and continuous deployment to a staging environment. Compliance and security checks are part of the definition of done: every story touching money must include an invariant test, every AI story must include a metric and a rollback path. Ledger changes are released behind flags with canary tenants, and financial data is never rolled back — errors are fixed by compensating entries.")]
S += [sec("Work breakdown and schedule")]
S += table([["Phase", "Weeks", "Team", "Deliverables", "Cost (USD k)"],
            ["Discovery &amp; requirements", "1–4", "PM, architect", "Requirements baseline, compliance audit, data model draft", "20–30"],
            ["Architecture &amp; infrastructure", "5–6", "Backend lead, DevOps, DBA", "Terraform/K8s scaffold, CI/CD, observability, ADRs", "15–20"],
            ["Core development", "7–20", "4 backend, 2 frontend", "GL, AP, AR, bank import, RBAC, audit log, reporting", "180–240"],
            ["ML / AI integration", "15–22", "2 ML, 1 backend", "Categoriser, anomaly, reconciliation matcher, OCR, review queue", "80–120"],
            ["Regional compliance", "21–23", "Backend, compliance", "MyInvois integration and validation rules", "25–35"],
            ["Security, compliance &amp; testing", "23–28", "2 QA, security, auditor", "ASVS L2 verification, pen-test, mock audit, load tests", "60–80"],
            ["Deployment &amp; go-live", "29–30", "SRE, DevOps, support, PM", "Production cut-over, runbooks, hypercare", "20–30"]],
           [3.8, 1.5, 3.2, 5.7, 1.8], caption="Phases, effort and cost (desk-research estimate; E1).", fs=7.8)
S += fig("fig_gantt.png", "Indicative schedule with milestones M1–M5 (30 weeks). Costs are the reported USD ranges per phase.", 15.5 * cm)
S += [sec("Risk register")]
S += table([["ID", "Risk", "L", "I", "Mitigation", "Owner"],
            ["R1", "Ledger imbalance / posting bug", "2", "5", "DB-level balance constraint, property-based tests, nightly invariant job, canary releases", "Tech lead"],
            ["R2", "LLM hallucination in assistant", "4", "4", "Whitelisted query tools, citation-required answers, PII redaction, evaluation set, kill-switch", "ML steward"],
            ["R3", "Model drift / degraded accuracy", "4", "3", "Drift monitoring, shadow mode, champion/challenger, automatic fallback", "ML steward"],
            ["R4", "Data breach / cross-tenant leakage", "2", "5", "RLS, encryption, ASVS L2/L3, pen-tests, least privilege, incident runbook", "Security lead"],
            ["R5", "Regulatory change (e-invoice schema, AI rules)", "4", "3", "Rule engine with versioned schemas, compliance owner, monitoring of LHDN notices", "Compliance"],
            ["R6", "Scope creep", "4", "3", "MoSCoW discipline, change-control board, quarterly roadmap review", "Product owner"],
            ["R7", "Poor OCR on low-quality scans", "3", "2", "Pre-processing, confidence thresholds, manual fallback, user guidance in app", "ML lead"],
            ["R8", "Key-person dependency", "3", "3", "Pair programming, documentation, ADRs, cross-training", "PM"],
            ["R9", "Cloud cost overrun", "3", "2", "Budgets and alerts, autoscaling limits, LLM routing and caching", "DevOps"],
            ["R10", "Low user adoption", "3", "4", "Pilot with design partners, onboarding wizard, data-import tools, support", "Product owner"]],
           [1.0, 3.8, 0.7, 0.7, 7.6, 2.2], caption="Risk register (L = likelihood, I = impact; scale 1–5).", fs=7.6)
S += fig("fig_risk.png", "Risk heat map for risks R1–R10 (positions from Table 9.2).", 10.5 * cm)

# ============================================================ CH10 CONCLUSION
S += new_ch("Conclusion and Future Work")
S += [sec("Summary of findings")]
S += numbered(["<b>RQ1.</b> Core accounting is well covered by existing products; the capability gaps are in proactive anomaly detection, explainable ML, forecasting with uncertainty, regional compliance depth and SME-priced governance (Chapter 2).",
               "<b>RQ2.</b> In controlled synthetic benchmarks, text-based categorisation, label-assisted anomaly detection, scored reconciliation and statistically sound forecasting each outperformed rule-based or naïve baselines — with the instructive exception that classical forecasters beat gradient boosting on short histories (Chapter 6).",
               "<b>RQ3.</b> A modular monolith on PostgreSQL with an event-driven shared kernel, hash-chained audit and a Python ML sidecar satisfies integrity, auditability and cost requirements for a small team; the API framework choice is a near tie that should follow team skills (Chapters 5 and 7).",
               f"<b>RQ4.</b> A scenario model projects a {red[-1]:.0f}% workload reduction for a reference SME (about {I['sens']['50']:.0f}–{I['sens']['70']:.0f}% if only half to 70% of savings materialise) and shows that commercial viability depends on reaching a few hundred paying tenants (Chapter 8)."])
S += [sec("Contributions")]
S += bullets(["A requirements baseline and capability-gap analysis for AI-enabled SME accounting.",
              "A reference architecture, 22-entity data model and security/governance design that embed ledger integrity and AI accountability.",
              "A reproducible benchmark harness and honest, evidence-classified results for four finance-specific ML tasks.",
              "A scenario model, KPI set, cost estimate, schedule and risk register for delivery."])
S += [sec("Limitations")]
S += [P("Synthetic data, assumption-driven scenario modelling, externally reported statistics of uneven provenance, the absence of user studies and the untested status of the illustrative SQL are the principal limitations. None of the figures in this document should be quoted as field results.")]
S += [sec("Future work")]
S += bullets(["Pilot with two to three real SMEs under data-processing agreements; replace synthetic benchmarks with shadow-mode evaluation; replicate across seeds and tenants.",
              "Add batch/partial-payment reconciliation (many-to-many assignment), and evaluate multimodal LLM extraction on a labelled invoice corpus.",
              "Investigate federated or privacy-preserving pooled training so new tenants benefit from cross-tenant patterns without sharing data.",
              "Extend scope to payroll, fixed assets, inventory and multi-entity consolidation; open-banking payment initiation.",
              "Anchor audit-log head hashes in an external timestamping service; formal verification of posting invariants.",
              "Conduct a formal usability study and an independent security assessment."])

# ============================================================ REFERENCES
S += [PageBreak(), Paragraph("References", H1)]
refs = [
 "ACFE (2024) <i>Occupational Fraud 2024: A Report to the Nations</i>. Association of Certified Fraud Examiners.",
 "Beck, K. et al. (2001) <i>Manifesto for Agile Software Development</i>. agilemanifesto.org.",
 "Bolton, R.J. and Hand, D.J. (2002) 'Statistical fraud detection: a review', <i>Statistical Science</i>, 17(3), pp. 235–255.",
 "Chandola, V., Banerjee, A. and Kumar, V. (2009) 'Anomaly detection: a survey', <i>ACM Computing Surveys</i>, 41(3), Article 15.",
 "Chen, P.P. (1976) 'The entity-relationship model – toward a unified view of data', <i>ACM Transactions on Database Systems</i>, 1(1), pp. 9–36.",
 "Chen, T. and Guestrin, C. (2016) 'XGBoost: a scalable tree boosting system', in <i>Proc. 22nd ACM SIGKDD Conference</i>, pp. 785–794.",
 "European Union (2016) Regulation (EU) 2016/679 (General Data Protection Regulation).",
 "European Union (2024) Regulation (EU) 2024/1689 laying down harmonised rules on artificial intelligence (Artificial Intelligence Act).",
 "Fowler, M. (2005) 'Event Sourcing'. martinfowler.com.",
 "Fowler, M. (2015) 'MonolithFirst'. martinfowler.com.",
 "Government of Malaysia (2010) <i>Personal Data Protection Act 2010 (Act 709)</i>, as amended by the Personal Data Protection (Amendment) Act 2024.",
 "Hevner, A.R., March, S.T., Park, J. and Ram, S. (2004) 'Design science in information systems research', <i>MIS Quarterly</i>, 28(1), pp. 75–105.",
 "Hyndman, R.J. and Athanasopoulos, G. (2021) <i>Forecasting: Principles and Practice</i>, 3rd edn. Melbourne: OTexts.",
 "Hyndman, R.J. and Koehler, A.B. (2006) 'Another look at measures of forecast accuracy', <i>International Journal of Forecasting</i>, 22(4), pp. 679–688.",
 "IFRS Foundation (2018) <i>Conceptual Framework for Financial Reporting</i>.",
 "Inland Revenue Board of Malaysia (LHDN) (2024) <i>MyInvois e-Invoice guidelines and SDK documentation</i>. myinvois.hasil.gov.my.",
 "International Organization for Standardization (2013) <i>ISO 20022 Financial services – Universal financial industry message scheme</i>.",
 "Kleppmann, M. (2017) <i>Designing Data-Intensive Applications</i>. Sebastopol: O'Reilly.",
 "Lewis, P. et al. (2020) 'Retrieval-augmented generation for knowledge-intensive NLP tasks', <i>Advances in Neural Information Processing Systems</i>, 33.",
 "Lim, B., Arık, S.Ö., Loeff, N. and Pfister, T. (2021) 'Temporal Fusion Transformers for interpretable multi-horizon time series forecasting', <i>International Journal of Forecasting</i>, 37(4), pp. 1748–1764.",
 "Liu, F.T., Ting, K.M. and Zhou, Z.-H. (2008) 'Isolation Forest', in <i>Proc. 8th IEEE International Conference on Data Mining</i>, pp. 413–422.",
 "Lundberg, S.M. and Lee, S.-I. (2017) 'A unified approach to interpreting model predictions', <i>Advances in Neural Information Processing Systems</i>, 30.",
 "Newman, S. (2021) <i>Building Microservices</i>, 2nd edn. Sebastopol: O'Reilly.",
 "OWASP Foundation (2025) <i>Application Security Verification Standard (ASVS) v5.0.0</i>.",
 "Pacioli, L. (1494) <i>Summa de arithmetica, geometria, proportioni et proportionalita</i>. Venice.",
 "Panko, R.R. (1998) 'What we know about spreadsheet errors', <i>Journal of End User Computing</i>, 10(2), pp. 15–21.",
 "PCI Security Standards Council (2022) <i>Payment Card Industry Data Security Standard v4.0</i>.",
 "Pedregosa, F. et al. (2011) 'Scikit-learn: machine learning in Python', <i>Journal of Machine Learning Research</i>, 12, pp. 2825–2830.",
 "Ribeiro, M.T., Singh, S. and Guestrin, C. (2016) '\"Why should I trust you?\" Explaining the predictions of any classifier', in <i>Proc. 22nd ACM SIGKDD Conference</i>, pp. 1135–1144.",
 "Sarbanes-Oxley Act of 2002, Pub. L. 107-204 (United States).",
 "Seabold, S. and Perktold, J. (2010) 'Statsmodels: econometric and statistical modeling with Python', in <i>Proc. 9th Python in Science Conference</i>.",
 "Sommerville, I. (2016) <i>Software Engineering</i>, 10th edn. Harlow: Pearson.",
 "Taylor, S.J. and Letham, B. (2018) 'Forecasting at scale', <i>The American Statistician</i>, 72(1), pp. 37–45.",
]
for i, r in enumerate(refs, 1):
    S += [Paragraph(r, ParagraphStyle("ref", parent=BODYL, fontSize=9.8, leading=13, leftIndent=22, firstLineIndent=-22, spaceAfter=4), bulletText=None)]
S += [Spacer(1, 6), P("<i>Statistics attributed to PwC, Deloitte, Ventana Research, AICPA, Sage, FreeAgent, Sterling Commerce, Gartner and market-research firms were obtained through a desk-research report and are not listed as formal references because primary documents were not individually verified; see Appendix A.</i>", SMALL)]

# ============================================================ APPENDICES
S += [PageBreak(), Paragraph("Appendix A – Data Provenance and Verification Status", H1)]
S += [P("This appendix lists how each class of figure used in the document should be treated.")]
S += table([["Item", "Used in", "Class", "Status / caution"],
            ["Invoice processing cost: manual ≈ USD 15–16, automated ≈ USD 1–3", "Ch. 2, 8", "E1", "Reported by several AP-automation sources; wide range; vendor bias possible. Treated as assumption in Ch. 8."],
            ["Manual entry error rate 1.6% per invoice", "Ch. 2", "E1", "Single industry citation; used for motivation only."],
            ["30–60% of finance time on manual work; ≈17% of close on reconciliation", "Ch. 2", "E1", "Consultancy/vendor surveys; definitions differ across studies."],
            ["Close duration 7.2–8 days; 38% reach 5–6 days", "Ch. 2", "E1", "Benchmark surveys; sample composition unknown."],
            ["Late-payment 49.3% (2024) vs 43% (2023); delay 46 vs 34 days", "Ch. 2", "E1", "SME survey by an accounting-software vendor; country-specific (UK-centric); indicative only."],
            ["ACFE: ≈5% revenue; &gt; USD 3 billion total losses", "Ch. 1–2", "E1", "Well-known headline figures from the ACFE 2024 report; verify page-level values before submission."],
            ["Global financial-software market USD 55–63 bn (2024)", "Ch. 2", "E1", "Vendor-research estimates; definitions vary; order-of-magnitude only."],
            ["Cloud-accounting SME adoption ≈ 78% by 2025", "Ch. 2", "E1", "Unattributed 'industry reports'; weakest-sourced item; verify or remove."],
            ["Capability heat map (Fig 2.2)", "Ch. 2", "E4", "Author's qualitative assessment; not a feature audit."],
            ["Prototype results (Ch. 6)", "Abstract, Ch. 6, 10", "E2", "Synthetic data, fixed seeds; reproducible with scripts; upper-bound interpretation."],
            ["Scenario model and break-even (Ch. 8)", "Abstract, Ch. 8", "E3", "Assumptions in Appendix D; sensitivity shown."],
            ["MVP cost USD 400–555k; 30 weeks; 8 FTE", "Ch. 8–9", "E1", "Single desk-research estimate; salary-level dependent; not a quote."]],
           [5.7, 2.2, 1.0, 7.1], caption="Provenance and verification status of key figures.", fs=7.8)
S += [P("<b>Excluded from the document.</b> The following items from the desk-research report were not used because they appeared inconsistent, untraceable or implausible: (i) a 2026 enterprise market figure (USD 45.18 bn) lower than the 2024 figure; (ii) a fintech projection range from USD 124 bn to USD 1.1 trillion; (iii) an ACFE 'median per case USD 1.662 million' that conflicts with the author's recollection of the report; (iv) a 'Gartner 2025' claim that 42% of financial-services systems have below-average security and 36% poor maintainability; (v) benchmark accuracies for LSTM forecasting (96.62%), autoencoder and isolation-forest fraud detection (33.6% and 26%) and a 99.94% ensemble, which come from single, non-comparable studies and mix metrics; (vi) a claim that ISO 20022 is 'mandated' for all payments in November 2026, which overstates the position (adoption is scheme- and market-specific); and (vii) cloud-cost figures of USD 50–100k per month at USD 1M revenue. Readers should consult primary sources before reusing any E1 figure.")]

S += [PageBreak(), Paragraph("Appendix B – Illustrative Database Definitions", H1)]
S += [P("The following PostgreSQL fragments illustrate how the ledger invariants of Chapter 5 would be enforced. <b>They have not been executed against a database</b> and are provided as a design sketch; column lists are abbreviated.")]
S += [code("""CREATE TABLE journal_entry (
  entry_id     BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  org_id       BIGINT NOT NULL REFERENCES organization(org_id),
  entry_date   DATE   NOT NULL,
  memo         TEXT,
  status       TEXT   NOT NULL CHECK (status IN ('draft','posted','reversed')),
  source_type  TEXT, source_id BIGINT,
  reversal_of  BIGINT REFERENCES journal_entry(entry_id),
  posted_by    BIGINT REFERENCES app_user(user_id),
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE journal_line (
  line_id    BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  entry_id   BIGINT NOT NULL REFERENCES journal_entry(entry_id),
  account_id BIGINT NOT NULL REFERENCES account(account_id),
  debit      NUMERIC(19,4) NOT NULL DEFAULT 0 CHECK (debit  >= 0),
  credit     NUMERIC(19,4) NOT NULL DEFAULT 0 CHECK (credit >= 0),
  currency   CHAR(3) NOT NULL,
  fx_rate    NUMERIC(19,8) NOT NULL DEFAULT 1,
  CHECK ((debit = 0) <> (credit = 0))          -- one side only per line
);

-- Balanced-entry invariant, checked at COMMIT
CREATE FUNCTION assert_entry_balanced() RETURNS trigger AS $$
DECLARE d NUMERIC; c NUMERIC;
BEGIN
  SELECT COALESCE(SUM(debit*fx_rate),0), COALESCE(SUM(credit*fx_rate),0)
    INTO d, c FROM journal_line WHERE entry_id = NEW.entry_id;
  IF d <> c THEN
    RAISE EXCEPTION 'Entry % is unbalanced: debit % <> credit %', NEW.entry_id, d, c;
  END IF;
  RETURN NULL;
END $$ LANGUAGE plpgsql;

CREATE CONSTRAINT TRIGGER trg_entry_balanced
  AFTER INSERT OR UPDATE ON journal_line
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION assert_entry_balanced();

-- Immutability of posted entries
CREATE FUNCTION forbid_posted_change() RETURNS trigger AS $$
BEGIN
  IF OLD.status IN ('posted','reversed') THEN
    RAISE EXCEPTION 'Posted entries are immutable; post a reversal instead';
  END IF;
  RETURN COALESCE(NEW, OLD);
END $$ LANGUAGE plpgsql;
CREATE TRIGGER trg_no_change BEFORE UPDATE OR DELETE ON journal_entry
  FOR EACH ROW EXECUTE FUNCTION forbid_posted_change();
-- (status transition posted->reversed is performed by a SECURITY DEFINER function.)

-- Tenant isolation
ALTER TABLE journal_entry ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_iso ON journal_entry
  USING (org_id = current_setting('app.org_id')::bigint);""")]
S += [P("<b>Audit hash chain (pseudocode).</b> <font name=\"Courier\">hash(n) = SHA256( prev_hash(n) || canonical_json(record(n)) )</font>, where <font name=\"Courier\">prev_hash(n) = hash(n-1)</font> for the same tenant. Verification recomputes the chain over a range and reports the first mismatch.")]

S += [PageBreak(), Paragraph("Appendix C – Experimental Setup and Reproducibility", H1)]
S += table([["Item", "Detail"],
            ["Software", "Python 3.14, scikit-learn, statsmodels, pandas, numpy, matplotlib (versions pinned in the project environment)"],
            ["Seeds", "Forecasting: 42; anomaly: 7; categorisation: Python random seed 3; reconciliation: 11 (numpy and random)"],
            ["Categorisation model", "TfidfVectorizer(analyzer='char_wb', ngram_range=(2,5), sublinear_tf=True) + LogisticRegression(C=20, max_iter=2000)"],
            ["Anomaly models", "IsolationForest(n_estimators=300, contamination=0.015); HistGradientBoostingClassifier(max_depth=4, lr=0.08, 200 iterations, balanced class weight) with IForest score as extra feature; stratified 60/40 split"],
            ["Forecast models", "Seasonal naive (52 weeks); ExponentialSmoothing(add trend, add seasonal, 52); ARIMA(1,1,1) + 3 Fourier pairs (period 52); GradientBoostingRegressor(200 trees, depth 3) on lags 1, 2, 4, 52, 4-week mean, week-of-year, week-of-month with recursive prediction"],
            ["Forecast evaluation", "Ten rolling origins from week 104 in steps of 4; horizon 13 weeks; MAPE and MAE averaged across origins"],
            ["Reconciliation scoring", "score = 0.5·amount + 0.2·date + 0.3·description; amount = 1.0 if equal (±0.005) or 0.75 if bank amount lower by ≤ 3.00; date window −1…+4 days; threshold 0.62; greedy one-to-one"],
            ["Caveat", "Single run per experiment; results are indicative. Code is kept alongside the proposal and regenerates all figures and numbers."]],
           [3.4, 12.6], caption="Experimental configuration.", fs=7.8)

S += [CondPageBreak(9 * cm), Paragraph("Appendix D – Scenario-Model Assumptions", H1)]
S += table([["Task", "Unit", "S0", "S1", "S2", "S3", "S4", "S5"],
            ["Invoice processing (min per invoice; 1,500 / month)", "min", "10", "6", "6", "6", "2.5", "2.5"],
            ["Bank reconciliation (min per line; 6,000 / month)", "min", "1.5", "1.5", "0.15×1.5 + 0.85×0.1", "same", "same", "same"],
            ["Categorisation (min per txn; 6,000 / month)", "min", "0.5", "0.5", "0.5", "0.10×0.5 + 0.90×0.03", "same", "same"],
            ["Month-end close and reporting", "h/month", "40", "28", "28", "28", "28", "12"],
            ["Exception / fraud review", "h/month", "20", "20", "20", "20", "20", "8"],
            ["Budget and forecast preparation", "h/month", "24", "24", "24", "24", "24", "8"],
            ["<b>Total (computed)</b>", "h/month"] + [f"<b>{h:.0f}</b>" for h in hrs]],
           [5.0, 1.5, 1.2, 1.2, 2.2, 2.2, 1.3, 1.4], caption="Per-task time assumptions by adoption stage (author's assumptions; E3).", fs=7.6)
S += [P("Reconciliation assumes 85% auto-matched lines needing a 0.1-minute review and 15% handled manually at 1.5 minutes. Categorisation assumes 90% auto-categorised with a 0.03-minute spot check and 10% reviewed at 0.5 minutes. Invoice processing times are chosen to be consistent in order of magnitude with, but not derived from, the reported unit costs. Sensitivity scales the modelled savings (baseline minus S5) between 30% and 120%.", SMALL),
      P("<b>Break-even model.</b> Capital outlay USD 478k spread over the first eight months is simplified to a single initial deficit; pre-launch run-rate USD 3k/month; post-launch operating cost USD 14k/month (hosting, LLM/OCR usage, support, security); tenants added per month as stated; monthly churn 2%; revenue = active tenants × price. Taxes, discounts, sales cost and staff growth are ignored.", SMALL)]

S += [CondPageBreak(9 * cm), Paragraph("Appendix E – Glossary", H1)]
S += table([["Term", "Meaning"],
            ["ACID", "Atomicity, consistency, isolation, durability – transactional guarantees of relational databases"],
            ["AP / AR", "Accounts payable / accounts receivable"],
            ["ABAC / RBAC", "Attribute-based / role-based access control"],
            ["ASVS", "OWASP Application Security Verification Standard"],
            ["Double-entry", "Recording each transaction as equal debits and credits across accounts"],
            ["ERD", "Entity-relationship diagram"],
            ["ETS / ARIMA", "Exponential smoothing / autoregressive integrated moving-average time-series models"],
            ["MAPE", "Mean absolute percentage error"],
            ["MyInvois", "Malaysia's national e-invoicing platform operated by LHDN"],
            ["PR-AUC / ROC-AUC", "Area under the precision-recall / receiver-operating-characteristic curve"],
            ["RAG", "Retrieval-augmented generation"],
            ["RLS", "Row-level security (PostgreSQL)"],
            ["SHAP", "SHapley Additive exPlanations – feature-attribution method"],
            ["SME", "Small and medium enterprise"],
            ["STRIDE", "Spoofing, tampering, repudiation, information disclosure, denial of service, elevation of privilege"]],
           [3.5, 12.5], caption="Glossary of terms.", fs=7.8)

doc = Doc(OUT, title="AI-Enabled Financial Management System - Thesis Proposal", author="[Author name]", subject="Thesis proposal")
doc.multiBuild(S)
print("built", OUT)
