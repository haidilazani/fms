"""Invoice field extraction (FR-06, thesis §6.6).

Text-layer PDFs (and plain text) are parsed with label-anchored patterns. Every field carries a
confidence; arithmetic cross-checks (lines = subtotal, subtotal + tax = total) are reported so
the reviewer sees which fields to verify. Scanned images need an OCR / multimodal provider,
which is not bundled: they are returned as 'unsupported' and keyed in manually.
Document text is treated strictly as data.
"""
from __future__ import annotations

import io
import re
from datetime import datetime

MONTHS = {m: i for i, m in enumerate(["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"], 1)}
AMOUNT = r"(?:RM|MYR|USD|\$)?\s*([0-9]{1,3}(?:,[0-9]{3})*(?:\.[0-9]{2})|[0-9]+\.[0-9]{2})"


def pdf_text(data: bytes) -> str:
    from pypdf import PdfReader
    reader = PdfReader(io.BytesIO(data))
    return "\n".join((p.extract_text() or "") for p in reader.pages[:5])


def _num(s: str) -> float:
    return float(s.replace(",", ""))


def _date(s: str) -> str | None:
    s = s.strip().upper()
    for fmt in ("%d/%m/%Y", "%d-%m-%Y", "%Y-%m-%d", "%d.%m.%Y"):
        try:
            return datetime.strptime(s, fmt).date().isoformat()
        except ValueError:
            pass
    m = re.match(r"(\d{1,2})\s+([A-Z]{3})[A-Z]*\s+(\d{4})", s)
    if m and m.group(2) in MONTHS:
        return f"{m.group(3)}-{MONTHS[m.group(2)]:02d}-{int(m.group(1)):02d}"
    return None


DATE_RX = r"(\d{1,2}[/\-.]\d{1,2}[/\-.]\d{4}|\d{4}-\d{2}-\d{2}|\d{1,2}\s+[A-Za-z]{3,9}\s+\d{4})"


def _field(value, confidence, source):
    return {"value": value, "confidence": round(confidence, 2), "source": source}


def extract_fields(text: str) -> dict:
    lines = [l.strip() for l in text.splitlines() if l.strip()]
    up = text.upper()
    f: dict = {}

    supplier = next((l for l in lines[:8] if re.search(r"\b(SDN\.? BHD|BERHAD|BHD|ENTERPRISE|PLT|LTD|INC)\b", l.upper())), None)
    f["supplier_name"] = _field(supplier, 0.85, "legal-entity suffix") if supplier else _field(lines[0] if lines else None, 0.4, "first line")
    tin = re.search(r"\b(?:TIN|TAX ID)\s*(?:NO\.?)?\s*[:#]?\s*([A-Z]{1,2}\d{8,11})\b", up) or re.search(r"\b(C\d{10}|IG\d{9,11})\b", up)
    f["supplier_tin"] = _field(tin.group(1), 0.9 if "TIN" in tin.group(0) else 0.7, "pattern") if tin else _field(None, 0, "not found")
    inv = re.search(r"(?:INVOICE|INV|BILL)\s*(?:NO\.?|NUMBER|#)\s*[:\-]?\s*([A-Z0-9][A-Z0-9\-/]{2,})", up)
    f["invoice_number"] = _field(inv.group(1), 0.9, "labelled") if inv else _field(None, 0, "not found")
    issue = re.search(r"(?:INVOICE DATE|DATE OF ISSUE|ISSUE DATE|DATE)\s*[:\-]?\s*" + DATE_RX, up)
    due = re.search(r"(?:DUE DATE|PAYMENT DUE|DUE)\s*[:\-]?\s*" + DATE_RX, up)
    f["issue_date"] = _field(_date(issue.group(1)), 0.9, "labelled") if issue and _date(issue.group(1)) else _field(None, 0, "not found")
    f["due_date"] = _field(_date(due.group(1)), 0.85, "labelled") if due and _date(due.group(1)) else _field(None, 0, "not found")
    cur = "USD" if re.search(r"\bUSD\b|US\$", up) else "MYR"
    f["currency"] = _field(cur, 0.9 if re.search(r"\b(RM|MYR|USD)\b", up) else 0.5, "symbol")

    def labelled_amount(labels: str):
        m = None
        for m in re.finditer(r"(?:" + labels + r")[^\n0-9]{0,25}(?:\d{1,2}(?:\.\d+)?\s*%[^\n0-9]{0,10})?" + AMOUNT, up):
            pass
        return _num(m.group(1)) if m else None

    total = labelled_amount(r"GRAND TOTAL|TOTAL AMOUNT DUE|AMOUNT DUE|TOTAL PAYABLE|(?<!SUB)(?<!SUB-)TOTAL")
    subtotal = labelled_amount(r"SUB-?TOTAL|TOTAL EXCLUDING TAX|NET AMOUNT")
    tax = labelled_amount(r"SERVICE TAX|SALES TAX|SST|TAX")
    f["total"] = _field(total, 0.9, "labelled") if total is not None else _field(None, 0, "not found")
    f["subtotal"] = _field(subtotal, 0.85, "labelled") if subtotal is not None else _field(None, 0, "not found")
    f["tax"] = _field(tax, 0.8, "labelled") if tax is not None else _field(0.0 if total is not None else None, 0.4, "assumed none")

    items = []
    for l in lines:
        m = re.match(r"^(.{3,80}?)\s+(\d+(?:\.\d+)?)\s+" + AMOUNT + r"\s+" + AMOUNT + r"$", l.upper())
        if m and not re.search(r"TOTAL|TAX|SST", m.group(1)):
            items.append({"description": l[: len(m.group(1))].strip(), "qty": float(m.group(2)),
                          "unit_price": _num(m.group(3)), "amount": _num(m.group(4))})

    checks = []
    if items and subtotal is not None:
        s = round(sum(i["amount"] for i in items), 2)
        checks.append({"check": "line items sum to subtotal", "ok": abs(s - subtotal) < 0.011, "detail": f"{s:,.2f} vs {subtotal:,.2f}"})
    for it in items:
        if abs(it["qty"] * it["unit_price"] - it["amount"]) > 0.011:
            checks.append({"check": f"qty x price for '{it['description'][:30]}'", "ok": False, "detail": "line arithmetic does not agree"})
    if subtotal is not None and total is not None:
        t = subtotal + (tax or 0)
        ok = abs(t - total) < 0.011
        checks.append({"check": "subtotal + tax = total", "ok": ok, "detail": f"{t:,.2f} vs {total:,.2f}"})
        if ok:
            for k in ("total", "subtotal", "tax"):
                f[k]["confidence"] = min(0.99, f[k]["confidence"] + 0.08)
        else:
            for k in ("total", "subtotal", "tax"):
                f[k]["confidence"] = round(f[k]["confidence"] * 0.6, 2)
    if subtotal is None and total is not None and items:
        f["subtotal"] = _field(round(sum(i["amount"] for i in items), 2), 0.6, "sum of lines")
    return {"fields": f, "lines": items, "checks": checks,
            "needs_review": [k for k, v in f.items() if v["confidence"] < 0.8]}


def extract(data: bytes, mime: str, filename: str) -> dict:
    name = (filename or "").lower()
    if mime == "application/pdf" or name.endswith(".pdf"):
        text = pdf_text(data)
    elif mime.startswith("text/") or name.endswith((".txt", ".csv")):
        text = data.decode("utf-8", errors="replace")
    else:
        return {"status": "unsupported", "reason": "Images and scans need an OCR provider (not bundled); enter the fields manually.", "text": ""}
    if len(text.strip()) < 20:
        return {"status": "unsupported", "reason": "The PDF has no text layer (scanned image); OCR provider required.", "text": text}
    return {"status": "done", "text": text[:20000], **extract_fields(text)}
