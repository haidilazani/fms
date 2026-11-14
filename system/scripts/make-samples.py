"""Generates the files in samples/: text-layer PDF invoices (for AI extraction) and bank statements."""
from datetime import date, timedelta
from pathlib import Path

OUT = Path(__file__).resolve().parents[1] / "samples"
OUT.mkdir(exist_ok=True)


def pdf(path: Path, lines: list[tuple[int, int, int, str]]):
    """Minimal PDF 1.4 writer: (x, y, size, text) using Helvetica / Helvetica-Bold (size<0 => bold)."""
    ops = []
    for x, y, size, text in lines:
        font = "F2" if size < 0 else "F1"
        t = text.replace("\\", "\\\\").replace("(", "\\(").replace(")", "\\)")
        ops.append(f"BT /{font} {abs(size)} Tf {x} {y} Td ({t}) Tj ET")
    stream = "\n".join(ops).encode("latin-1")
    objs = [
        b"<< /Type /Catalog /Pages 2 0 R >>",
        b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
        b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R /F2 5 0 R >> >> /Contents 6 0 R >>",
        b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
        b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>",
        b"<< /Length %d >>\nstream\n" % len(stream) + stream + b"\nendstream",
    ]
    out = bytearray(b"%PDF-1.4\n")
    offsets = []
    for i, o in enumerate(objs, 1):
        offsets.append(len(out))
        out += f"{i} 0 obj\n".encode() + o + b"\nendobj\n"
    xref = len(out)
    out += f"xref\n0 {len(objs) + 1}\n0000000000 65535 f \n".encode()
    for off in offsets:
        out += f"{off:010d} 00000 n \n".encode()
    out += f"trailer\n<< /Size {len(objs) + 1} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n".encode()
    path.write_bytes(out)


def invoice(path, supplier, addr, tin, number, issued, due, items, tax_rate, tax_label):
    sub = sum(q * p for _, q, p in items)
    tax = round(sub * tax_rate / 100, 2)
    L = [(50, 790, -18, supplier), (50, 772, 10, addr), (50, 758, 10, f"TIN: {tin}"), (400, 790, -16, "TAX INVOICE"),
         (400, 770, 10, f"Invoice No: {number}"), (400, 756, 10, f"Invoice Date: {issued:%d/%m/%Y}"), (400, 742, 10, f"Due Date: {due:%d/%m/%Y}"),
         (50, 710, -10, "Bill to: Nusantara Digital Sdn Bhd, Level 12, Menara Hartanah, Kuala Lumpur"),
         (50, 680, -10, "Description"), (330, 680, -10, "Qty"), (380, 680, -10, "Unit price"), (480, 680, -10, "Amount")]
    y = 660
    for d, q, p in items:
        L.append((50, y, 10, f"{d} {q} {p:,.2f} {q * p:,.2f}"))
        y -= 18
    L += [(380, y - 20, 10, f"Subtotal RM {sub:,.2f}"), (380, y - 36, 10, f"{tax_label} {tax_rate:g}% RM {tax:,.2f}"),
          (380, y - 56, -12, f"Total RM {sub + tax:,.2f}"), (50, 80, 8, "Payment by DuitNow / IBG to Maybank 5123 4567 8901. Thank you for your business.")]
    pdf(path, L)


t = date.today()
invoice(OUT / "invoice-print-zone.pdf", "Print Zone Enterprise", "22 Jalan SS2/72, 47300 Petaling Jaya, Selangor", "C5512345678", "PZ-2026-1187",
        t - timedelta(days=2), t + timedelta(days=28),
        [("Roll-up banner 85x200cm", 4, 165.00), ("Event backdrop 3x2m", 1, 780.00), ("A5 flyers (1,000 pcs)", 2, 145.00)], 0, "Service Tax")
invoice(OUT / "invoice-cahaya-office.pdf", "Cahaya Office Solutions Sdn Bhd", "8 Jalan Tandang, 46050 Petaling Jaya, Selangor", "C3398765432", "COS-INV-55210",
        t - timedelta(days=1), t + timedelta(days=30),
        [("Ergonomic office chair", 6, 489.00), ("Standing desk frame", 2, 1150.00), ("Delivery and installation", 1, 250.00)], 8, "Service Tax")

# Bank statements: one genuinely new card spend + fee, and one line already imported (to show de-duplication)
d1, d2 = t - timedelta(days=1), t
csv = ["Date,Description,Reference,Debit,Credit",
       f"{d1:%d/%m/%Y},POS DEBIT STARBUCKS KLCC 30211,,38.60,",
       f"{d1:%d/%m/%Y},DUITNOW QR PETRONAS SS2 7781,,95.00,",
       f"{d2:%d/%m/%Y},IBG CHARGES,,1.00,",
       f"{d2:%d/%m/%Y},INSTANT TRF CR CENDANA FOODS,REF550912,,4860.00"]
(OUT / "maybank-statement.csv").write_text("\n".join(csv) + "\n")

ofx = f"""OFXHEADER:100
DATA:OFXSGML
VERSION:102

<OFX><BANKMSGSRSV1><STMTTRNRS><STMTRS><CURDEF>MYR<BANKTRANLIST>
<STMTTRN><TRNTYPE>DEBIT<DTPOSTED>{d1:%Y%m%d}<TRNAMT>-64.90<FITID>OFX0001<NAME>GRAB RIDE KL<MEMO>Trip to client
<STMTTRN><TRNTYPE>DEBIT<DTPOSTED>{d2:%Y%m%d}<TRNAMT>-210.00<FITID>OFX0002<NAME>MAILCHIMP<MEMO>Monthly plan
</BANKTRANLIST></STMTRS></STMTTRNRS></BANKMSGSRSV1></OFX>
"""
(OUT / "maybank-statement.ofx").write_text(ofx)

camt = f"""<?xml version="1.0" encoding="UTF-8"?>
<Document xmlns="urn:iso:std:iso:20022:tech:xsd:camt.053.001.08">
 <BkToCstmrStmt>
  <GrpHdr><MsgId>STMT-{t:%Y%m%d}</MsgId><CreDtTm>{t}T08:00:00</CreDtTm></GrpHdr>
  <Stmt>
   <Id>CIMB-{t:%Y%m%d}</Id>
   <Ntry><Amt Ccy="MYR">12.50</Amt><CdtDbtInd>DBIT</CdtDbtInd><BookgDt><Dt>{d1}</Dt></BookgDt><AcctSvcrRef>CAMT001</AcctSvcrRef>
    <NtryDtls><TxDtls><RltdPties><Cdtr><Nm>CIMB BANK</Nm></Cdtr></RltdPties><RmtInf><Ustrd>ACCOUNT MAINTENANCE FEE</Ustrd></RmtInf></TxDtls></NtryDtls></Ntry>
   <Ntry><Amt Ccy="MYR">143.27</Amt><CdtDbtInd>CRDT</CdtDbtInd><BookgDt><Dt>{d2}</Dt></BookgDt><AcctSvcrRef>CAMT002</AcctSvcrRef>
    <NtryDtls><TxDtls><RmtInf><Ustrd>PROFIT / INTEREST CREDIT</Ustrd></RmtInf></TxDtls></NtryDtls></Ntry>
  </Stmt>
 </BkToCstmrStmt>
</Document>
"""
(OUT / "cimb-statement-camt053.xml").write_text(camt)
print("samples written to", OUT)
