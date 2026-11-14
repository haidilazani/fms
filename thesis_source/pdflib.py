"""Thesis layout helpers (ReportLab platypus)."""
import os
from reportlab.lib.pagesizes import A4, landscape
from reportlab.lib.units import cm
from reportlab.lib import colors
from reportlab.lib.styles import ParagraphStyle
from reportlab.lib.enums import TA_JUSTIFY, TA_CENTER, TA_LEFT
from reportlab.platypus import Paragraph as _Paragraph
from reportlab.platypus import (BaseDocTemplate, PageTemplate, Frame, Spacer, PageBreak, Table, TableStyle, Image,
                                KeepTogether, NextPageTemplate, Preformatted, CondPageBreak)
from reportlab.platypus.tableofcontents import TableOfContents

HERE = os.path.dirname(os.path.abspath(__file__)); FIG = os.path.join(HERE, "figs")
NAVY = colors.HexColor("#1F3A5F"); TEAL = colors.HexColor("#2A9D8F"); AMBER = colors.HexColor("#E9A23B"); GREY = colors.HexColor("#8A94A6")
LIGHT = colors.HexColor("#EEF2F8"); ZEBRA = colors.HexColor("#F6F8FB")
_MAP = {"\u2265": "&gt;=", "\u2264": "&lt;=", "\u2248": "~", "\u2212": "-", "\u0131": "i", "\u2192": "to", "\u2260": "!="}
def sanitize(t):
    if t is None: return t
    for k, v in _MAP.items(): t = t.replace(k, v)
    return t
class Paragraph(_Paragraph):
    def __init__(self, text, *a, **k):
        super().__init__(sanitize(text), *a, **k)
STATE = {"body_start": None, "ch": 0, "fig": 0, "tab": 0, "short": ""}

def roman(n):
    vals = [(10, "x"), (9, "ix"), (5, "v"), (4, "iv"), (1, "i")]; out = ""
    for v, s in vals:
        while n >= v: out += s; n -= v
    return out
def disp(page):
    bs = STATE["body_start"]
    return str(page - bs + 1) if bs and page >= bs else roman(page)

BODY = ParagraphStyle("Body", fontName="Times-Roman", fontSize=11, leading=15.2, alignment=TA_JUSTIFY, spaceAfter=7)
BODYL = ParagraphStyle("BodyL", parent=BODY, alignment=TA_LEFT)
H1 = ParagraphStyle("H1", fontName="Helvetica-Bold", fontSize=20, leading=24, textColor=NAVY, spaceBefore=0, spaceAfter=14)
H2 = ParagraphStyle("H2", fontName="Helvetica-Bold", fontSize=13.5, leading=17, textColor=NAVY, spaceBefore=14, spaceAfter=6, keepWithNext=1)
H3 = ParagraphStyle("H3", fontName="Helvetica-Bold", fontSize=11, leading=14, textColor=colors.HexColor("#2B2B2B"), spaceBefore=9, spaceAfter=4, keepWithNext=1)
CELL = ParagraphStyle("Cell", fontName="Helvetica", fontSize=8, leading=10, alignment=TA_LEFT)
CELLB = ParagraphStyle("CellB", parent=CELL, fontName="Helvetica-Bold", textColor=colors.white)
CAP = ParagraphStyle("Cap", fontName="Helvetica-Oblique", fontSize=8.6, leading=11, textColor=colors.HexColor("#333333"), spaceBefore=3, spaceAfter=12, alignment=TA_JUSTIFY)
FIGCAP = ParagraphStyle("FigCap", parent=CAP); TABCAP = ParagraphStyle("TabCap", parent=CAP, spaceBefore=8, spaceAfter=4, keepWithNext=1)
BUL = ParagraphStyle("Bul", parent=BODY, leftIndent=18, bulletIndent=6, spaceAfter=3)
CODE = ParagraphStyle("Code", fontName="Courier", fontSize=7.2, leading=8.8, leftIndent=6, backColor=colors.HexColor("#F4F5F7"), borderPadding=5, spaceAfter=10)
SMALL = ParagraphStyle("Small", parent=BODY, fontSize=9, leading=12)
TOC1 = ParagraphStyle("TOC1", fontName="Helvetica-Bold", fontSize=10, leading=15, leftIndent=0, spaceBefore=4)
TOC2 = ParagraphStyle("TOC2", fontName="Helvetica", fontSize=9, leading=12.5, leftIndent=16)
LOF = ParagraphStyle("LOF", fontName="Helvetica", fontSize=9, leading=12.5, leftIndent=0)

class Index(TableOfContents):
    kind = "TOCEntry"
    def __init__(self, kind, **kw):
        super().__init__(**kw); self.kind = kind
    def notify(self, kind, stuff):
        if kind == self.kind: self.addEntry(*stuff)

def esc(t): return t.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")

class Doc(BaseDocTemplate):
    def __init__(self, fn, **kw):
        super().__init__(fn, pagesize=A4, leftMargin=2.5 * cm, rightMargin=2.5 * cm, topMargin=2.4 * cm, bottomMargin=2.3 * cm,
                         title=kw.get("title", ""), author=kw.get("author", ""), subject=kw.get("subject", ""))
        W, H = A4
        pf = Frame(2.5 * cm, 2.3 * cm, W - 5 * cm, H - 4.7 * cm, id="p", leftPadding=0, rightPadding=0, topPadding=0, bottomPadding=0)
        LW, LH = landscape(A4)
        lf = Frame(1.6 * cm, 1.9 * cm, LW - 3.2 * cm, LH - 3.9 * cm, id="l", leftPadding=0, rightPadding=0, topPadding=0, bottomPadding=0)
        self.addPageTemplates([PageTemplate(id="cover", frames=[Frame(0, 0, W, H, id="c", leftPadding=0, rightPadding=0, topPadding=0, bottomPadding=0)], onPage=self.cover_page, pagesize=A4),
                               PageTemplate(id="port", frames=[pf], onPage=self.footer, pagesize=A4),
                               PageTemplate(id="land", frames=[lf], onPage=self.footer, pagesize=landscape(A4))])
    def cover_page(self, c, d): pass
    def footer(self, c, d):
        w, h = c._pagesize
        c.saveState(); c.setFont("Helvetica", 8); c.setFillColor(colors.HexColor("#555555"))
        c.setStrokeColor(colors.HexColor("#CCCCCC")); c.setLineWidth(.5)
        c.line(1.6 * cm if w > h else 2.5 * cm, h - 1.7 * cm, w - (1.6 * cm if w > h else 2.5 * cm), h - 1.7 * cm)
        c.drawString(1.6 * cm if w > h else 2.5 * cm, h - 1.5 * cm, STATE["short"])
        c.drawRightString(w - (1.6 * cm if w > h else 2.5 * cm), h - 1.5 * cm, "Thesis Proposal")
        c.drawCentredString(w / 2, 1.2 * cm, disp(d.page)); c.restoreState()
    def afterFlowable(self, f):
        if not isinstance(f, Paragraph): return
        n = f.style.name; txt = f.getPlainText(); bs = STATE['body_start']; pg = (self.page - bs + 1) if bs and self.page >= bs else self.page
        if n in ("H1", "H2"):
            key = "h%d" % id(f); self.canv.bookmarkPage(key); self.canv.addOutlineEntry(txt, key, 0 if n == "H1" else 1, False)
            if n == "H1" and STATE["body_start"] is None and txt.startswith("1 "): STATE["body_start"] = self.page
            self.notify("TOCEntry", (0 if n == "H1" else 1, txt, pg, key))
        elif n == "FigCap":
            key = "f%d" % id(f); self.canv.bookmarkPage(key); self.notify("LOFEntry", (0, txt.split("  ")[0] + "   " + txt.split("  ", 1)[-1][:95], pg, key))
        elif n == "TabCap":
            key = "t%d" % id(f); self.canv.bookmarkPage(key); self.notify("LOTEntry", (0, txt.split("  ")[0] + "   " + txt.split("  ", 1)[-1][:95], pg, key))

# ---------- builders
def P(t, st=BODY): return Paragraph(t, st)
def H(t, lvl=2):
    return Paragraph(t, {1: H1, 2: H2, 3: H3}[lvl])
def bullets(items, st=BUL): return [Paragraph(i, st, bulletText="•") for i in items]
def numbered(items): return [Paragraph(i, BUL, bulletText=f"{k}.") for k, i in enumerate(items, 1)]

def callout(title, text, color=TEAL):
    inner = [Paragraph(f"<b>{title}</b>", ParagraphStyle("ct", fontName="Helvetica-Bold", fontSize=9, leading=12, textColor=color, spaceAfter=2)),
             Paragraph(text, ParagraphStyle("cb", fontName="Times-Roman", fontSize=10.2, leading=13.6, alignment=TA_JUSTIFY))]
    t = Table([[inner]], colWidths=[16 * cm])
    t.setStyle(TableStyle([("BACKGROUND", (0, 0), (-1, -1), colors.HexColor("#F3F8F7") if color == TEAL else colors.HexColor("#FFF8EA")), ("LINEBEFORE", (0, 0), (0, -1), 3, color),
                           ("LEFTPADDING", (0, 0), (-1, -1), 10), ("RIGHTPADDING", (0, 0), (-1, -1), 10), ("TOPPADDING", (0, 0), (-1, -1), 7), ("BOTTOMPADDING", (0, 0), (-1, -1), 7)]))
    return [Spacer(1, 4), t, Spacer(1, 10)]

def fig(name, caption, width=16 * cm, ch=None):
    path = os.path.join(FIG, name)
    from PIL import Image as PI
    w, h = PI.open(path).size
    STATE["fig"] += 1
    img = Image(path, width=width, height=width * h / w)
    cap = Paragraph(f"<b>Figure {STATE['ch']}.{STATE['fig']}  </b>{caption}", FIGCAP)
    return [KeepTogether([img, cap])]

def table(data, widths, caption=None, header=True, zebra=True, align_right=(), fs=None, valign="TOP"):
    st = CELL if not fs else ParagraphStyle("c2", parent=CELL, fontSize=fs, leading=fs + 2)
    sth = CELLB if not fs else ParagraphStyle("c2b", parent=CELLB, fontSize=fs, leading=fs + 2)
    rows = []
    for ri, r in enumerate(data):
        rows.append([Paragraph(str(c), sth if (header and ri == 0) else st) for c in r])
    t = Table(rows, colWidths=[w * cm for w in widths], repeatRows=1 if header else 0)
    ts = [("VALIGN", (0, 0), (-1, -1), valign), ("GRID", (0, 0), (-1, -1), .4, colors.HexColor("#CBD2DC")), ("LEFTPADDING", (0, 0), (-1, -1), 4), ("RIGHTPADDING", (0, 0), (-1, -1), 4),
          ("TOPPADDING", (0, 0), (-1, -1), 3), ("BOTTOMPADDING", (0, 0), (-1, -1), 3)]
    if header: ts += [("BACKGROUND", (0, 0), (-1, 0), NAVY)]
    if zebra:
        for i in range(1 if header else 0, len(rows)):
            if i % 2 == 0: ts.append(("BACKGROUND", (0, i), (-1, i), ZEBRA))
    t.setStyle(TableStyle(ts))
    out = []
    if caption:
        STATE["tab"] += 1
        out.append(Paragraph(f"<b>Table {STATE['ch']}.{STATE['tab']}  </b>{caption}", TABCAP))
    out.append(t); out.append(Spacer(1, 10))
    return out

def chapter(title):
    STATE["ch"] += 1; STATE["fig"] = 0; STATE["tab"] = 0
    return [PageBreak(), Paragraph(f"{STATE['ch']} {title}", H1)]

def code(txt): return Preformatted(txt, CODE)
