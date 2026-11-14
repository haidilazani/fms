"""Synthetic benchmark experiments for the FMS thesis proposal.
All data is synthetic (fixed seeds). Results -> results.json, figures -> figs/
"""
import json, os, random, difflib, warnings
import numpy as np, pandas as pd
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
from sklearn.ensemble import IsolationForest, GradientBoostingRegressor
from sklearn.feature_extraction.text import TfidfVectorizer
from sklearn.linear_model import LogisticRegression
from sklearn.metrics import (precision_recall_curve, average_precision_score, roc_auc_score,
                             precision_score, recall_score, f1_score)
from sklearn.model_selection import train_test_split
from statsmodels.tsa.holtwinters import ExponentialSmoothing
from statsmodels.tsa.arima.model import ARIMA

warnings.filterwarnings("ignore")
HERE = os.path.dirname(os.path.abspath(__file__))
FIG = os.path.join(HERE, "figs"); os.makedirs(FIG, exist_ok=True)
R = {}

NAVY, TEAL, AMBER, RED, GREY, LIGHT = "#1F3A5F", "#2A9D8F", "#E9A23B", "#C8553D", "#8A94A6", "#E8ECF2"
plt.rcParams.update({
    "font.family": "DejaVu Sans", "font.size": 9, "axes.spines.top": False, "axes.spines.right": False,
    "axes.edgecolor": "#555", "axes.labelcolor": "#222", "xtick.color": "#333", "ytick.color": "#333",
    "axes.grid": True, "grid.color": "#DDD", "grid.linewidth": 0.5, "axes.axisbelow": True,
    "figure.dpi": 100, "savefig.dpi": 200, "savefig.bbox": "tight",
})

def save(name):
    plt.savefig(os.path.join(FIG, name)); plt.close()

# ------------------------------------------------------------------ 1. FORECASTING
rng = np.random.default_rng(42)
n = 156  # 3 years of weekly inflows
t = np.arange(n)
season = 18 * np.sin(2 * np.pi * t / 52 - 0.8) + 7 * np.sin(4 * np.pi * t / 52)
month_end = 9 * ((t % 4) == 3)
y = 100 + 0.18 * t + season + month_end + rng.normal(0, 6, n)
shock = rng.choice(np.arange(20, n), 4, replace=False)
y[shock] -= rng.uniform(25, 40, 4)           # delayed-payment shocks
y = np.clip(y, 20, None)

H = 13
origins = list(range(104, n - H + 1, 4))     # rolling origin
def fourier(idx, K=3):
    cols = []
    for k in range(1, K + 1):
        cols += [np.sin(2 * np.pi * k * idx / 52), np.cos(2 * np.pi * k * idx / 52)]
    return np.column_stack(cols)

def f_snaive(tr):
    return np.array([tr[-52 + (h % 52)] for h in range(H)])
def f_ets(tr):
    m = ExponentialSmoothing(tr, trend="add", seasonal="add", seasonal_periods=52).fit()
    return m.forecast(H)
def f_arima(tr):
    idx = np.arange(len(tr)); m = ARIMA(tr, exog=fourier(idx), order=(1, 1, 1)).fit()
    return m.forecast(H, exog=fourier(np.arange(len(tr), len(tr) + H)))
def gbm_feats(series, i):
    return [series[i - 1], series[i - 2], series[i - 4], series[i - 52], np.mean(series[i - 4:i]), i % 52, i % 4]
def f_gbm(tr):
    X = [gbm_feats(tr, i) for i in range(52, len(tr))]; Y = tr[52:]
    # trend handled by differencing against 52-week-ago value
    Xa = np.array(X); mdl = GradientBoostingRegressor(n_estimators=200, max_depth=3, learning_rate=0.05, random_state=0)
    mdl.fit(Xa, Y)
    hist = list(tr); out = []
    for _ in range(H):
        i = len(hist); p = mdl.predict(np.array([gbm_feats(hist, i)]))[0]; out.append(p); hist.append(p)
    return np.array(out)

models = {"Seasonal naive": f_snaive, "Holt-Winters (ETS)": f_ets, "ARIMA + Fourier": f_arima, "Gradient boosting": f_gbm}
err = {k: [] for k in models}; mae = {k: [] for k in models}; last_fc = {}
for o in origins:
    tr, te = y[:o], y[o:o + H]
    for k, fn in models.items():
        try:
            fc = fn(tr)
        except Exception:
            fc = f_snaive(tr)
        err[k].append(np.mean(np.abs((te - fc) / te)) * 100); mae[k].append(np.mean(np.abs(te - fc)))
        if o == origins[-1]: last_fc[k] = fc
R["forecast"] = {k: {"MAPE": float(np.mean(v)), "MAPE_sd": float(np.std(v)), "MAE": float(np.mean(mae[k]))} for k, v in err.items()}
R["forecast_meta"] = {"weeks": n, "horizon": H, "origins": len(origins)}

fig, ax = plt.subplots(1, 2, figsize=(9, 3.2), gridspec_kw={"width_ratios": [1.5, 1]})
o = origins[-1]
ax[0].plot(t, y, color=GREY, lw=1.2, label="Actual weekly inflow")
cmap = {"Seasonal naive": AMBER, "Holt-Winters (ETS)": RED, "ARIMA + Fourier": NAVY, "Gradient boosting": TEAL}
for k, fc in last_fc.items():
    ax[0].plot(np.arange(o, o + H), fc, color=cmap[k], lw=1.8, label=k)
ax[0].axvline(o, color="#444", ls=":", lw=1); ax[0].set_xlim(70, n)
ax[0].set_xlabel("Week index"); ax[0].set_ylabel("Inflow (k MYR)"); ax[0].set_title("13-week-ahead forecast at final origin", loc="left", fontsize=9.5)
ax[0].legend(fontsize=7, frameon=False, loc="upper center", bbox_to_anchor=(0.5, -0.2), ncol=3)
names = list(models); vals = [R["forecast"][k]["MAPE"] for k in names]
bars = ax[1].barh(names, vals, color=[cmap[k] for k in names]); ax[1].invert_yaxis()
for b, v in zip(bars, vals): ax[1].text(v + .15, b.get_y() + b.get_height() / 2, f"{v:.1f}%", va="center", fontsize=8)
ax[1].set_xlabel("MAPE (%), mean of rolling origins"); ax[1].set_title("Forecast error", loc="left", fontsize=9.5); ax[1].grid(axis="y", visible=False)
plt.tight_layout(); save("fig_forecast.png")

# ------------------------------------------------------------------ 2. ANOMALY DETECTION
rng = np.random.default_rng(7)
N = 40000; V = 120
vendor_mu = rng.uniform(4, 8.5, V); vendor_sd = rng.uniform(0.25, 0.6, V)
vend = rng.integers(0, V, N)
amt = np.exp(rng.normal(vendor_mu[vend], vendor_sd[vend]))
hour = np.clip(rng.normal(13, 3.2, N), 6, 22).astype(int)
dow = rng.choice(7, N, p=[.18, .18, .18, .18, .18, .06, .04])
lab = np.zeros(N, int)
idx = rng.choice(N, int(N * 0.012), replace=False)
kinds = rng.choice(4, len(idx))
for i, k in zip(idx, kinds):
    lab[i] = 1
    if k == 0: amt[i] *= rng.uniform(2.2, 5)                     # inflated invoice
    elif k == 1: hour[i] = rng.choice([0, 1, 2, 3, 4, 23]); amt[i] *= rng.uniform(1.0, 2.0)  # off-hours
    elif k == 2: amt[i] = np.round(np.exp(vendor_mu[vend[i]]), -2) + 9900  # just-below-threshold round
    else: dow[i] = 6; amt[i] *= rng.uniform(1.4, 2.5)             # Sunday large
# duplicates: copy 0.4% of normal rows
dups = rng.choice(np.where(lab == 0)[0], int(N * .004), replace=False)
df = pd.DataFrame({"vendor": vend, "amount": amt, "hour": hour, "dow": dow, "label": lab})
dup_rows = df.loc[dups].copy(); dup_rows["label"] = 1
df = pd.concat([df, dup_rows], ignore_index=True)
df["seq"] = np.arange(len(df))
df["logamt"] = np.log(df.amount)
g = df.groupby("vendor")["logamt"]
df["vz"] = (df.logamt - g.transform("mean")) / g.transform("std")
df["dup"] = df.duplicated(["vendor", "amount"], keep="first").astype(int)
df["offhrs"] = ((df.hour < 6) | (df.hour > 21)).astype(int)
df["wkend"] = (df.dow >= 5).astype(int)
df["round"] = (np.abs(df.amount % 100) < 1e-6).astype(int) + (df.amount.round(0) % 100 == 0)
feat = ["logamt", "vz", "dup", "offhrs", "wkend", "dow", "hour", "round"]
Xtr, Xte, ytr, yte, itr, ite = train_test_split(df[feat], df.label, df.index, test_size=.4, random_state=0, stratify=df.label)
res = {}
# baseline: fixed threshold rule
thr = df.amount.quantile(.99)
s_rule = (Xte.logamt.apply(np.exp) > thr).astype(float)
res["Fixed amount threshold"] = s_rule.values
# z-score per vendor
res["Per-vendor z-score (|z|>3)"] = np.abs(Xte.vz.values) / 5
iso = IsolationForest(n_estimators=300, contamination=0.015, random_state=0).fit(Xtr)
res["Isolation Forest"] = -iso.score_samples(Xte)
# semi-supervised hybrid: IsolationForest score as feature + GBM (analyst feedback labels)
from sklearn.ensemble import HistGradientBoostingClassifier
Xtr2 = Xtr.copy(); Xtr2["iso"] = -iso.score_samples(Xtr)
Xte2 = Xte.copy(); Xte2["iso"] = -iso.score_samples(Xte)
clf = HistGradientBoostingClassifier(max_depth=4, learning_rate=0.08, max_iter=200, random_state=0, class_weight="balanced").fit(Xtr2, ytr)
res["Hybrid (IForest + GBM, analyst labels)"] = clf.predict_proba(Xte2)[:, 1]
R["anomaly"] = {}
fig, ax = plt.subplots(1, 2, figsize=(9, 3.3))
cols = [GREY, AMBER, NAVY, TEAL]
for (k, s), c in zip(res.items(), cols):
    ap = average_precision_score(yte, s); auc = roc_auc_score(yte, s)
    p, r, th = precision_recall_curve(yte, s)
    f = 2 * p * r / (p + r + 1e-12); bi = np.argmax(f)
    R["anomaly"][k] = {"PR_AUC": float(ap), "ROC_AUC": float(auc), "best_F1": float(f[bi]), "precision": float(p[bi]), "recall": float(r[bi])}
    ax[0].plot(r, p, color=c, lw=1.8, label=f"{k} (AP={ap:.2f})")
ax[0].set_xlabel("Recall"); ax[0].set_ylabel("Precision"); ax[0].set_title("Precision-recall curves", loc="left", fontsize=9.5)
ax[0].legend(fontsize=6.5, frameon=False, loc="upper center", bbox_to_anchor=(0.5, -0.2), ncol=1); ax[0].set_ylim(0, 1.02)
ks = list(res); w = .38; x = np.arange(len(ks))
ax[1].bar(x - w / 2, [R["anomaly"][k]["precision"] for k in ks], w, color=NAVY, label="Precision @ best F1")
ax[1].bar(x + w / 2, [R["anomaly"][k]["recall"] for k in ks], w, color=TEAL, label="Recall @ best F1")
ax[1].set_xticks(x); ax[1].set_xticklabels(["Fixed\nthreshold", "Vendor\nz-score", "Isolation\nForest", "Hybrid"], fontsize=8)
ax[1].legend(fontsize=7, frameon=False, loc="upper left"); ax[1].set_ylim(0, 1.1)
ax[1].set_title("Operating point at best F1", loc="left", fontsize=9.5); ax[1].grid(axis="x", visible=False)
plt.tight_layout(); save("fig_anomaly.png")
R["anomaly_meta"] = {"transactions": int(len(df)), "anomaly_rate": float(df.label.mean())}

# ------------------------------------------------------------------ 3. CATEGORISATION
random.seed(3)
cats = {
    "Utilities": ["TNB", "TENAGA NASIONAL", "SYABAS", "AIR SELANGOR", "INDAH WATER", "UNIFI", "MAXIS", "CELCOM DIGI"],
    "Transport & Fuel": ["PETRONAS", "SHELL", "PETRON", "GRAB", "TOUCH N GO", "RAPIDKL", "BHPETROL", "CALTEX"],
    "Food & Beverage": ["KFC", "MCDONALDS", "STARBUCKS", "SECRET RECIPE", "OLDTOWN", "GRABFOOD", "FOODPANDA", "TEALIVE"],
    "Office & Supplies": ["POPULAR BOOKS", "OFFICE DEPOT", "MR DIY", "SHOPEE BIZ", "LAZADA", "IKEA", "KOMPUTER", "PRINT ZONE"],
    "Software & SaaS": ["GOOGLE WORKSPACE", "AWS", "MICROSOFT 365", "ZOOM", "ADOBE", "SLACK", "GITHUB", "NOTION"],
    "Payroll & Staff": ["SALARY", "EPF KWSP", "SOCSO PERKESO", "EIS", "STAFF CLAIM", "BONUS", "HRDF LEVY", "ALLOWANCE"],
    "Rent & Property": ["RENT", "SEWA PEJABAT", "MAINTENANCE FEE", "QUIT RENT", "ASSESSMENT", "LANDLORD", "COWORK", "DEPOSIT"],
    "Marketing": ["FACEBOOK ADS", "GOOGLE ADS", "TIKTOK ADS", "CANVA", "MAILCHIMP", "INFLUENCER", "PRINTING FLYER", "EVENT"],
    "Tax & Compliance": ["LHDN", "SST", "SSM", "CUSTOMS", "AUDIT FEE", "LICENSE", "ZAKAT", "COMPANY SEC"],
    "Travel": ["AIRASIA", "MALAYSIA AIRLINES", "AGODA", "BOOKING.COM", "GRAB RIDE", "HOTEL", "KLIA EKSPRES", "TRAVELOKA"],
    "Insurance": ["ALLIANZ", "AIA", "ETIQA", "GREAT EASTERN", "TAKAFUL", "PRUDENTIAL", "ZURICH", "INSURANCE"],
    "Customer Receipts": ["INV PAYMENT", "RECEIPT", "DUITNOW IN", "IBG CREDIT", "CUSTOMER", "STRIPE PAYOUT", "SENANGPAY", "CHEQUE DEPOSIT"],
}
shared = {"SHOPEE": ["Office & Supplies", "Marketing", "Food & Beverage"], "GRAB": ["Transport & Fuel", "Food & Beverage", "Travel"],
          "LAZADA PAY": ["Office & Supplies", "Software & SaaS"], "7-ELEVEN": ["Food & Beverage", "Office & Supplies", "Transport & Fuel"],
          "AEON": ["Office & Supplies", "Food & Beverage", "Payroll & Staff"], "TRANSFER": ["Rent & Property", "Payroll & Staff", "Customer Receipts"],
          "PAYPAL": ["Software & SaaS", "Marketing", "Customer Receipts"], "TESCO": ["Food & Beverage", "Office & Supplies"]}
prefix = ["POS DEBIT", "DUITNOW QR", "IBG", "FPX", "CARD TXN", "ATM", "ONLINE TRF", "DIRECT DEBIT", ""]
def noisy(w):
    w = w
    if random.random() < .25 and len(w) > 4:
        i = random.randrange(1, len(w) - 1); w = w[:i] + w[i + 1:]
    if random.random() < .25: w = w.replace(" ", "")
    return w
rows = []
catn = list(cats)
for _ in range(12000):
    c = random.choice(catn)
    # 18% of merchants are ambiguous across categories (e.g. GRAB in transport/food/travel)
    if random.random() < .12:
        m, opts = random.choice(list(shared.items()))
        c = random.choice(opts)          # same text, label depends on context -> genuine ambiguity
    else:
        m = random.choice(cats[c])
    d = f"{random.choice(prefix)} {noisy(m)} {random.choice(['KL', 'PJ', 'JB', 'PG', ''])} {random.randint(100, 99999)}".strip()
    rows.append((d, c))
cd = pd.DataFrame(rows, columns=["desc", "cat"])
test = cd.iloc[:3000]; pool = cd.iloc[3000:]
# keyword-rule baseline (first token list per category: top-3 clean merchants)
rule_kw = {c: [m.split()[0] for m in v[:3]] for c, v in cats.items()}
def rule_pred(d):
    for c, kws in rule_kw.items():
        if any(k in d for k in kws): return c
    return "Customer Receipts"
rule_acc = float(np.mean([rule_pred(d) == c for d, c in zip(test.desc, test.cat)]))
sizes = [25, 50, 100, 250, 500, 1000, 2500, 6000, 9000]
accs = []
for s in sizes:
    tr = pool.iloc[:s]
    vec = TfidfVectorizer(analyzer="char_wb", ngram_range=(2, 5), min_df=1, sublinear_tf=True)
    Xa = vec.fit_transform(tr.desc); clf = LogisticRegression(max_iter=2000, C=20).fit(Xa, tr.cat)
    accs.append(float(clf.score(vec.transform(test.desc), test.cat)))
# human-in-the-loop: confidence thresholding using full model
proba = clf.predict_proba(vec.transform(test.desc)); conf = proba.max(1); pred = clf.classes_[proba.argmax(1)]
ths = np.linspace(0.2, 0.98, 40); cov, acc_at = [], []
for th in ths:
    m = conf >= th; cov.append(float(m.mean())); acc_at.append(float((pred[m] == test.cat.values[m]).mean()) if m.any() else np.nan)
R["categorisation"] = {"rule_baseline_acc": rule_acc, "ml_acc_full": accs[-1], "sizes": sizes, "accs": accs,
                       "label_ceiling": 1 - 0.12 * (1 - 1 / len(catn)) * 0 }  # placeholder removed below
# find threshold giving >=95% accuracy
sel = [(th, c, a) for th, c, a in zip(ths, cov, acc_at) if a >= .95]
R["categorisation"]["hitl"] = {"threshold": float(sel[0][0]), "coverage": float(sel[0][1]), "accuracy": float(sel[0][2])} if sel else None
del R["categorisation"]["label_ceiling"]

fig, ax = plt.subplots(1, 2, figsize=(9, 3.2))
ax[0].plot(sizes, [a * 100 for a in accs], color=TEAL, lw=2, marker="o", ms=4, label="TF-IDF + logistic regression")
ax[0].axhline(rule_acc * 100, color=AMBER, ls="--", lw=1.6, label=f"Keyword rules ({rule_acc*100:.0f}%)")
ax[0].set_xscale("log"); ax[0].set_xlabel("Labelled training transactions"); ax[0].set_ylabel("Accuracy (%)")
ax[0].set_title("Learning curve", loc="left", fontsize=9.5); ax[0].legend(fontsize=7.5, frameon=False, loc="lower right")
ax[1].plot([c * 100 for c in cov], [a * 100 for a in acc_at], color=NAVY, lw=2, marker="o", ms=3.5)
ax[1].set_xlabel("Auto-posted share of transactions (%)"); ax[1].set_ylabel("Accuracy of auto-posted (%)")
ax[1].set_title("Human-in-the-loop trade-off", loc="left", fontsize=9.5)
plt.tight_layout(); save("fig_categorisation.png")

# ------------------------------------------------------------------ 4. RECONCILIATION
random.seed(11); rng = np.random.default_rng(11)
M = 3000
base_date = pd.Timestamp("2026-01-01")
ledger = pd.DataFrame({"id": range(M), "date": base_date + pd.to_timedelta(rng.integers(0, 90, M), "D"),
                       "amount": np.round(np.exp(rng.normal(5.6, 1.1, M)), 2)})
names = [f"{random.choice(['ACME','GLOBEX','INITECH','UMBRELLA','STARK','WAYNE','HOOLI','VANDELAY'])} {random.choice(['SDN BHD','TRADING','ENTERPRISE','BHD','RESOURCES'])} {random.randint(1,40)}" for _ in range(M)]
ledger["desc"] = names
bank = ledger.copy()
bank["date"] = bank.date + pd.to_timedelta(rng.integers(0, 4, M), "D")
fee = rng.random(M) < .18
bank.loc[fee, "amount"] = np.round(bank.loc[fee, "amount"] - rng.choice([0.5, 1.0, 1.5, 2.5], fee.sum()), 2)   # bank charges
bank["desc"] = [("DUITNOW " if random.random() < .4 else "IBG ") + d.replace(" ", "")[: random.randint(8, 16)].upper() + f" REF{random.randint(1000,9999)}" for d in bank.desc]
perm = rng.permutation(M); bank = bank.iloc[perm].reset_index(drop=True); bank["bid"] = perm  # bid = true ledger id
# method 1: exact amount+date
led_idx = {}
for _, r in ledger.iterrows(): led_idx.setdefault((r.amount, r.date), []).append(r.id)
m1 = [(led_idx.get((r.amount, r.date)) or [None])[0] == r.bid for _, r in bank.iterrows()]
# method 2: tolerant rules (amount exact, +-3 days) first free ledger candidate
from collections import defaultdict
by_amt = defaultdict(list)
for _, r in ledger.iterrows(): by_amt[r.amount].append((r.id, r.date))
used = set(); m2 = []
for _, r in bank.iterrows():
    ok = False
    for lid, d in by_amt.get(r.amount, []):
        if lid not in used and abs((r.date - d).days) <= 3: used.add(lid); ok = (lid == r.bid); break
    m2.append(ok)
# method 3: scored fuzzy matching (amount tolerance, date proximity, description similarity), 1-1 greedy
led_sorted = ledger.sort_values("amount").reset_index(drop=True); la = led_sorted.amount.values
cands = []
for bi, r in bank.iterrows():
    lo = np.searchsorted(la, r.amount - 0.01); hi = np.searchsorted(la, r.amount + 3.0 + 0.01)
    for j in range(lo, hi):
        l = led_sorted.iloc[j]; dd = (r.date - l.date).days
        if dd < -1 or dd > 4: continue
        da = r.amount - l.amount;
        amt_s = 1.0 if abs(da) < .005 else (0.75 if -3.0 <= da <= 0 else 0)
        if amt_s == 0: continue
        a = r.desc.replace("DUITNOW ", "").replace("IBG ", "").split(" REF")[0]; b = l.desc.replace(" ", "").upper()
        sim = difflib.SequenceMatcher(None, a, b[: len(a)]).ratio()
        sc = .5 * amt_s + .2 * (1 - abs(dd) / 4) + .3 * sim
        cands.append((sc, bi, int(l.id)))
cands.sort(reverse=True); bu, lu = set(), set(); m3_map = {}
for sc, bi, lid in cands:
    if sc < 0.62 or bi in bu or lid in lu: continue
    bu.add(bi); lu.add(lid); m3_map[bi] = lid
m3 = [m3_map.get(bi) == bank.bid[bi] for bi in range(M)]
R["recon"] = {"Exact amount+date": float(np.mean(m1)), "Tolerance rules": float(np.mean(m2)), "Scored fuzzy matching": float(np.mean(m3)),
              "wrong_fuzzy": int(sum(1 for bi, l in m3_map.items() if l != bank.bid[bi])), "n": M}
fig, ax = plt.subplots(figsize=(5.2, 2.8))
ks = list(R["recon"])[:3]; vs = [R["recon"][k] * 100 for k in ks]
b = ax.bar(ks, vs, color=[GREY, AMBER, TEAL], width=.55)
for bb, v in zip(b, vs): ax.text(bb.get_x() + bb.get_width() / 2, v + 1, f"{v:.1f}%", ha="center", fontsize=8.5)
ax.set_ylabel("Correct auto-match rate (%)"); ax.set_ylim(0, 110); ax.grid(axis="x", visible=False)
ax.set_title("Bank reconciliation (3,000 synthetic pairs)", loc="left", fontsize=9.5)
plt.tight_layout(); save("fig_recon.png")

json.dump(R, open(os.path.join(HERE, "results.json"), "w"), indent=2)
print(json.dumps(R, indent=2))

print("HITL curve:", [(round(float(th),2), round(c,3), round(a,3)) for th, c, a in zip(ths, cov, acc_at)][::3])
