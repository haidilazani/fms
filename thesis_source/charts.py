"""Statistical / scenario charts for the thesis. Also emits impact.json (scenario model outputs)."""
import os, json
import numpy as np
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt

HERE = os.path.dirname(os.path.abspath(__file__)); FIG = os.path.join(HERE, "figs")
NAVY, TEAL, AMBER, RED, GREY = "#1F3A5F", "#2A9D8F", "#E9A23B", "#C8553D", "#8A94A6"
plt.rcParams.update({"font.family": "DejaVu Sans", "font.size": 9, "axes.spines.top": False, "axes.spines.right": False, "axes.grid": True,
                     "grid.color": "#DDD", "grid.linewidth": .5, "axes.axisbelow": True, "savefig.dpi": 200, "savefig.bbox": "tight"})
def save(n): plt.savefig(os.path.join(FIG, n)); plt.close()
OUT = {}

# ---------------------------------------------------------------- A. Problem statistics (desk research; see provenance table)
fig, ax = plt.subplots(2, 2, figsize=(9, 6))
a = ax[0, 0]
a.bar(["Manual", "Automated\n(workflow + OCR)"], [15.5, 2.0], color=[RED, TEAL], width=.55)
a.errorbar([0, 1], [15.5, 2.0], yerr=[[5.5, 1.0], [24.5, 1.0]], fmt="none", ecolor="#333", capsize=4, lw=1)
a.text(0.3, 18, "~USD 15-16\n(range 10-40)", ha="left", va="bottom", fontsize=7.5); a.text(1, 2.0 + 1, "~USD 1-3", ha="center", va="bottom", fontsize=7.5)
a.set_ylim(0, 48); a.set_ylabel("Cost per invoice (USD)"); a.set_title("(a) Invoice processing cost", loc="left", fontsize=9.5); a.grid(axis="x", visible=False)
a = ax[0, 1]
x = np.arange(2); w = .35
a.bar(x - w / 2, [43, 34], w, color=GREY, label="2023"); a.bar(x + w / 2, [49.3, 46], w, color=RED, label="2024")
a.set_xticks(x); a.set_xticklabels(["Invoices paid late (%)", "Avg. payment delay (days)"])
for i, (u, v) in enumerate([(43, 49.3), (34, 46)]):
    a.text(i - w / 2, u + 1, f"{u:g}", ha="center", fontsize=8); a.text(i + w / 2, v + 1, f"{v:g}", ha="center", fontsize=8)
a.legend(frameon=False, fontsize=8); a.set_ylim(0, 60); a.set_title("(b) Late payment pressure on SMEs", loc="left", fontsize=9.5); a.grid(axis="x", visible=False)
a = ax[1, 0]
labs = ["Reported typical\nmonthly close", "Target of\n'fast close' teams"]
a.barh(["Typical monthly close\n(reported 7.2-8 days)", "Fast-close target\n(5-6 days)"], [7.6, 5.5], color=[AMBER, TEAL], height=.5)
a.invert_yaxis()
a.text(7.6 + .3, 0, "only ~38% of firms\nreach the target", va="center", fontsize=7.5)
a.set_xlim(0, 12); a.set_xlabel("Working days to close"); a.set_title("(c) Financial close duration", loc="left", fontsize=9.5); a.grid(axis="y", visible=False)
a = ax[1, 1]
cats = ["Time on manual /\ntransactional work", "Time on bank\nreconciliation\n(share of close)", "Typical org. revenue\nlost to occupational fraud"]
lo = [30, 17, 5]; hi = [60, 17, 5]
a.bar(range(3), [(l + h) / 2 for l, h in zip(lo, hi)], color=[NAVY, NAVY, RED], width=.5)
a.errorbar([0], [45], yerr=[[15], [15]], fmt="none", ecolor="#333", capsize=4)
for i, t in enumerate(["30-60%", "~17%", "~5%"]): a.text(i, [60.6, 17.7, 5.7][i], t, ha="center", fontsize=8)
a.set_xticks(range(3)); a.set_xticklabels(cats, fontsize=7.4); a.set_ylabel("%"); a.set_ylim(0, 70); a.set_title("(d) Where finance effort and money leak", loc="left", fontsize=9.5); a.grid(axis="x", visible=False)
plt.tight_layout(); save("fig_problem_stats.png")

# ---------------------------------------------------------------- B. Qualitative capability coverage (author's assessment)
caps = ["Double-entry GL & audit trail", "AP/AR workflow automation", "Automated bank reconciliation", "AI transaction categorisation", "Invoice OCR / extraction",
        "Anomaly & fraud detection", "ML cash-flow forecasting", "Explainable AI outputs", "Natural-language finance Q&A", "Malaysia MyInvois e-invoicing", "Entry-level SME pricing"]
prods = ["Enterprise ERP\n(SAP-class)", "Mid-market cloud\n(NetSuite/Intacct)", "SME cloud\n(Xero/QuickBooks)", "Open-source\n(Odoo CE)", "Proposed FMS\n(target)"]
S = np.array([  # 0 none, 1 limited/add-on, 2 good, 3 strong
    [3, 3, 3, 2, 3], [3, 3, 2, 2, 3], [2, 3, 3, 2, 3], [1, 1, 2, 1, 3], [1, 2, 2, 1, 3],
    [1, 1, 0, 0, 3], [1, 1, 1, 0, 3], [0, 0, 0, 0, 3], [0, 1, 1, 0, 2], [1, 1, 1, 1, 3], [0, 1, 3, 3, 3]])
fig, ax = plt.subplots(figsize=(8.2, 4.6))
from matplotlib.colors import ListedColormap
cm = ListedColormap(["#F2F2F2", "#F6DDD6", "#BFE3DD", "#2A9D8F"])
ax.imshow(S, cmap=cm, vmin=0, vmax=3, aspect="auto")
ax.set_xticks(range(5)); ax.set_xticklabels(prods, fontsize=7.8); ax.xaxis.tick_top(); ax.set_yticks(range(len(caps))); ax.set_yticklabels(caps, fontsize=8)
ax.grid(False)
for i in range(S.shape[0]):
    for j in range(S.shape[1]):
        ax.text(j, i, ["none/\nadd-on", "limited", "good", "strong"][S[i, j]], ha="center", va="center", fontsize=7, color="white" if S[i, j] == 3 else "#333")
for s in ax.spines.values(): s.set_visible(False)
ax.set_xticks(np.arange(-.5, 5, 1), minor=True); ax.set_yticks(np.arange(-.5, len(caps), 1), minor=True); ax.grid(which="minor", color="white", lw=2); ax.tick_params(which="both", length=0)
plt.tight_layout(); save("fig_gap_heatmap.png")

# ---------------------------------------------------------------- C. Scenario model: monthly finance workload by module stage
# Assumptions (documented in thesis Table): SME with 1,500 invoices, 6,000 bank txns / month
inv, tx = 1500, 6000
def hours(stage):
    h = {}
    h["Invoice processing"] = [inv * 10 / 60, inv * 6 / 60, inv * 6 / 60, inv * 6 / 60, inv * 2.5 / 60, inv * 2.5 / 60][stage]
    h["Bank reconciliation"] = [tx * 1.5 / 60, tx * 1.5 / 60, tx * (0.15 * 1.5 + 0.85 * 0.1) / 60, tx * (0.15 * 1.5 + 0.85 * 0.1) / 60, tx * (0.15 * 1.5 + 0.85 * 0.1) / 60, tx * (0.15 * 1.5 + 0.85 * 0.1) / 60][stage]
    h["Transaction categorisation"] = [tx * .5 / 60, tx * .5 / 60, tx * .5 / 60, tx * (0.10 * .5 + 0.90 * .03) / 60, tx * (0.10 * .5 + 0.90 * .03) / 60, tx * (0.10 * .5 + 0.90 * .03) / 60][stage]
    h["Month-end close & reporting"] = [40, 28, 28, 28, 28, 12][stage]
    h["Exception / fraud review"] = [20, 20, 20, 20, 20, 8][stage]
    h["Budget & forecast prep"] = [24, 24, 24, 24, 24, 8][stage]
    return h
stages = ["S0\nSpreadsheets\n(baseline)", "S1\n+ Ledger,\nAP/AR workflow", "S2\n+ Auto bank\nreconciliation", "S3\n+ AI\ncategorisation", "S4\n+ Invoice\nOCR", "S5\n+ Anomaly &\nforecasting"]
H = [hours(i) for i in range(6)]; keys = list(H[0])
tot = [sum(h.values()) for h in H]
OUT["hours_total"] = tot; OUT["reduction_pct"] = [(1 - t / tot[0]) * 100 for t in tot]; OUT["H"] = H
fig, ax = plt.subplots(1, 2, figsize=(9.2, 3.9), gridspec_kw={"width_ratios": [1.7, 1]})
cols = [NAVY, TEAL, AMBER, "#6B5B95", RED, GREY]
bottom = np.zeros(6)
for k, c in zip(keys, cols):
    v = np.array([h[k] for h in H]); ax[0].bar(range(6), v, bottom=bottom, color=c, width=.65, label=k); bottom += v
for i, t in enumerate(tot): ax[0].text(i, t + 9, f"{t:.0f} h", ha="center", fontsize=8, fontweight="bold")
ax[0].set_xticks(range(6)); ax[0].set_xticklabels(stages, fontsize=6.6); ax[0].set_ylabel("Finance-team hours per month"); ax[0].set_ylim(0, 640)
ax[0].legend(fontsize=6.5, frameon=False, ncol=2, loc="upper right"); ax[0].grid(axis="x", visible=False)
ax[0].set_title("Monthly workload as modules are adopted", loc="left", fontsize=9.5)
# sensitivity: realised share of modelled savings
shares = np.linspace(.3, 1.2, 10); red = [(1 - (tot[0] - s * (tot[0] - tot[-1])) / tot[0]) * 100 for s in shares]
ax[1].plot(shares * 100, red, color=NAVY, lw=2); ax[1].axvspan(50, 70, color=AMBER, alpha=.18)
ax[1].axvline(100, color=GREY, ls=":", lw=1)
ax[1].set_xlabel("Modelled savings realised (%)"); ax[1].set_ylabel("Workload reduction vs. baseline (%)")
ax[1].set_title("Sensitivity", loc="left", fontsize=9.5)
ax[1].text(60, 85, "pessimistic\nband", ha="center", fontsize=7, color="#8a5a00")
ax[1].text(97, 30, "base case", fontsize=7, rotation=90, color="#555", ha="right")
plt.tight_layout(); save("fig_impact_hours.png")
OUT["sens"] = {"50": (1 - (tot[0] - .5 * (tot[0] - tot[-1])) / tot[0]) * 100, "70": (1 - (tot[0] - .7 * (tot[0] - tot[-1])) / tot[0]) * 100}

# ---------------------------------------------------------------- D. Invoice cost curve vs volume and per-module savings
vol = np.array([200, 500, 1000, 2000, 3000, 5000]); man = vol * 15.5 * 12 / 1000; auto = vol * 2.0 * 12 / 1000
fig, ax = plt.subplots(figsize=(5.4, 3.2))
ax.plot(vol, man, color=RED, lw=2, marker="o", ms=4, label="Manual (USD 15.5 / invoice)"); ax.plot(vol, auto, color=TEAL, lw=2, marker="o", ms=4, label="Automated (USD 2.0 / invoice)")
ax.fill_between(vol, auto, man, color=AMBER, alpha=.2); ax.set_xlabel("Invoices per month"); ax.set_ylabel("Annual processing cost (USD thousand)")
ax.legend(frameon=False, fontsize=8); ax.text(3200, (man[4] + auto[4]) / 2 + 5, "annual saving", fontsize=8, color="#8a5a00")
ax.set_title("Annual invoice-processing cost vs. volume", loc="left", fontsize=9.5)
plt.tight_layout(); save("fig_invoice_cost.png")
OUT["inv_saving_1000"] = float((1000 * 15.5 - 1000 * 2.0) * 12)

# ---------------------------------------------------------------- E. Cost breakdown + break-even
ph = ["Discovery", "Architecture\n& infra", "Core dev\n(GL/AR/AP)", "ML / AI", "Regional\ncompliance", "Security &\ntesting", "Deploy"]
lo = [20, 15, 180, 80, 25, 60, 20]; hi = [30, 20, 240, 120, 35, 80, 30]
mid = [(a + b) / 2 for a, b in zip(lo, hi)]
fig, ax = plt.subplots(1, 2, figsize=(9.2, 3.4), gridspec_kw={"width_ratios": [1.25, 1]})
ax[0].bar(range(7), mid, color=[NAVY, NAVY, TEAL, AMBER, "#6B5B95", RED, GREY], width=.62)
ax[0].errorbar(range(7), mid, yerr=[[m - l for m, l in zip(mid, lo)], [h - m for h, m in zip(hi, mid)]], fmt="none", ecolor="#333", capsize=3)
for i, m in enumerate(mid): ax[0].text(i, hi[i] + 6, f"{m:.0f}", ha="center", fontsize=7.5)
ax[0].set_xticks(range(7)); ax[0].set_xticklabels(ph, fontsize=6.9); ax[0].set_ylabel("USD thousand (midpoint, range bars)"); ax[0].grid(axis="x", visible=False)
ax[0].set_title(f"MVP cost by phase (total USD {sum(lo)}-{sum(hi)}k)", loc="left", fontsize=9.5)
months = np.arange(0, 61)
def cum(price, tenants_per_month, churn=0.02, opex=14.0, capex=478):
    t = 0; c = -capex; out = []
    for m in months:
        if m > 7: t = t * (1 - churn) + tenants_per_month
        rev = t * price / 1000; c += rev - (opex if m > 7 else 3.0); out.append(c)
    return np.array(out)
scn = [("USD 49 / mo, +25 tenants/mo", 49, 25, NAVY), ("USD 99 / mo, +25 tenants/mo", 99, 25, TEAL), ("USD 99 / mo, +50 tenants/mo", 99, 50, AMBER)]
OUT["breakeven"] = {}
for lab, p, g, c in scn:
    y = cum(p, g); ax[1].plot(months, y, color=c, lw=1.8, label=lab)
    pos = np.where(y >= 0)[0]; OUT["breakeven"][lab] = int(pos[0]) if len(pos) else None
ax[1].axhline(0, color="#333", lw=.8); ax[1].set_xlabel("Month from project start"); ax[1].set_ylabel("Cumulative cash (USD thousand)")
ax[1].legend(fontsize=6.6, frameon=False, loc="upper left"); ax[1].set_title("Illustrative SaaS break-even", loc="left", fontsize=9.5)
plt.tight_layout(); save("fig_cost.png")

# ---------------------------------------------------------------- F. Risk matrix
risks = [("R1 Ledger imbalance / posting bug", 2, 5), ("R2 LLM hallucination in assistant", 4, 4), ("R3 Model drift", 4, 3), ("R4 Data breach", 2, 5), ("R5 Regulatory change (e-invoice)", 4, 3),
         ("R6 Scope creep", 4, 3), ("R7 Poor OCR on low-quality scans", 3, 2), ("R8 Key-person dependency", 3, 3), ("R9 Cloud cost overrun", 3, 2), ("R10 Low user adoption", 3, 4)]
fig, ax = plt.subplots(figsize=(6.2, 4.2))
for i in range(1, 6):
    for j in range(1, 6):
        sc = i * j; c = "#BFE3DD" if sc <= 5 else ("#FBEBCF" if sc <= 12 else "#F6DDD6")
        ax.add_patch(plt.Rectangle((i - .5, j - .5), 1, 1, fc=c, ec="white", lw=2))
import collections; cnt = collections.Counter()
for n, l, imp in risks:
    k = (l, imp); off = cnt[k] * .22; cnt[k] += 1
    ax.text(l - .38, imp + .3 - off, n.split(" ")[0], fontsize=8, fontweight="bold", color=NAVY)
ax.set_xlim(.5, 5.5); ax.set_ylim(.5, 5.5); ax.set_xticks(range(1, 6)); ax.set_yticks(range(1, 6)); ax.set_xlabel("Likelihood (1 low - 5 high)"); ax.set_ylabel("Impact (1 low - 5 high)"); ax.grid(False)
ax.set_title("Risk heat map (IDs defined in Table 9.2)", loc="left", fontsize=9.5)
plt.tight_layout(); save("fig_risk.png")

json.dump(OUT, open(os.path.join(HERE, "impact.json"), "w"), indent=2)
OUT["final60"]={lab: float(cum(p,g)[-1]) for lab,p,g,c in scn}
print(OUT["final60"])
print(json.dumps({k: OUT[k] for k in ["hours_total", "reduction_pct", "sens", "inv_saving_1000", "breakeven"]}, indent=1))
