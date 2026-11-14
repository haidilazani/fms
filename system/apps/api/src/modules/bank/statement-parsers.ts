import { BadRequestException } from '@nestjs/common';
import { XMLParser } from 'fast-xml-parser';

export interface StatementLine { date: string; amount: number; description: string; reference: string | null }

function normDate(s: string): string | null {
  const t = s.trim();
  let m = t.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  m = t.match(/^(\d{4})(\d{2})(\d{2})/);                       // OFX 20260912120000
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  m = t.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/);         // Malaysian banks: dd/mm/yyyy
  if (m) return `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
  return null;
}

function num(s: string | undefined): number {
  if (s === undefined || s === null) return 0;
  const t = String(s).replace(/[^0-9.\-()]/g, '');
  const neg = t.startsWith('(') && t.endsWith(')');
  const v = Number(t.replace(/[()]/g, ''));
  return Number.isFinite(v) ? (neg ? -v : v) : NaN;
}

function splitCsv(line: string, sep: string): string[] {
  const out: string[] = []; let cur = '', q = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (c === '"') { if (q && line[i + 1] === '"') { cur += '"'; i++; } else q = !q; }
    else if (c === sep && !q) { out.push(cur); cur = ''; }
    else cur += c;
  }
  out.push(cur);
  return out.map((s) => s.trim());
}

/** Generic CSV: header row with date + description + (amount | debit/credit) columns, as exported by Malaysian internet banking. */
export function parseCsv(text: string): StatementLine[] {
  const lines = text.replace(/^﻿/, '').split(/\r?\n/).filter((l) => l.trim());
  if (lines.length < 2) throw new BadRequestException('CSV has no data rows');
  const sep = (lines[0].match(/;/g)?.length ?? 0) > (lines[0].match(/,/g)?.length ?? 0) ? ';' : ',';
  const head = splitCsv(lines[0], sep).map((h) => h.toLowerCase());
  const find = (...names: string[]) => head.findIndex((h) => names.some((n) => h.includes(n)));
  const iDate = find('date'), iDesc = find('description', 'details', 'narrative', 'transaction', 'particular');
  const iAmt = find('amount'), iDr = find('debit', 'withdrawal', 'money out'), iCr = find('credit', 'deposit', 'money in'), iRef = find('reference', 'ref');
  if (iDate < 0 || iDesc < 0 || (iAmt < 0 && (iDr < 0 || iCr < 0))) {
    throw new BadRequestException('CSV needs columns: Date, Description and either Amount or Debit + Credit');
  }
  const out: StatementLine[] = [];
  lines.slice(1).forEach((l, n) => {
    const c = splitCsv(l, sep);
    const date = normDate(c[iDate] ?? '');
    if (!date) throw new BadRequestException(`Row ${n + 2}: unrecognised date "${c[iDate]}"`);
    const amount = iAmt >= 0 && iDr < 0 ? num(c[iAmt]) : num(c[iCr]) - num(c[iDr]);
    if (!Number.isFinite(amount)) throw new BadRequestException(`Row ${n + 2}: invalid amount`);
    if (amount === 0) return;
    out.push({ date, amount: Math.round(amount * 100) / 100, description: (c[iDesc] ?? '').slice(0, 300), reference: iRef >= 0 && iRef !== iDesc ? c[iRef] || null : null });
  });
  return out;
}

/** OFX 1.x (SGML) / 2.x (XML): <STMTTRN> blocks. */
export function parseOfx(text: string): StatementLine[] {
  const out: StatementLine[] = [];
  const tag = (block: string, t: string) => block.match(new RegExp(`<${t}>([^<\\r\\n]*)`, 'i'))?.[1]?.trim();
  for (const m of text.matchAll(/<STMTTRN>([\s\S]*?)(?:<\/STMTTRN>|(?=<STMTTRN>)|<\/BANKTRANLIST>)/gi)) {
    const b = m[1];
    const date = normDate(tag(b, 'DTPOSTED') ?? '');
    const amount = num(tag(b, 'TRNAMT'));
    if (!date || !Number.isFinite(amount) || amount === 0) continue;
    const desc = [tag(b, 'NAME'), tag(b, 'MEMO')].filter(Boolean).join(' ').slice(0, 300) || 'OFX transaction';
    out.push({ date, amount, description: desc, reference: tag(b, 'FITID') ?? tag(b, 'CHECKNUM') ?? null });
  }
  if (!out.length) throw new BadRequestException('No <STMTTRN> transactions found in OFX file');
  return out;
}

/** ISO 20022 camt.053 bank-to-customer statement. */
export function parseCamt053(text: string): StatementLine[] {
  const xml = new XMLParser({ ignoreAttributes: false, removeNSPrefix: true, isArray: (n) => ['Stmt', 'Ntry', 'NtryDtls', 'TxDtls', 'Ustrd'].includes(n) }).parse(text);
  const stmts = xml?.Document?.BkToCstmrStmt?.Stmt;
  if (!stmts) throw new BadRequestException('Not a camt.053 document (BkToCstmrStmt/Stmt missing)');
  const out: StatementLine[] = [];
  for (const s of stmts) {
    for (const e of s.Ntry ?? []) {
      const amtNode = e.Amt;
      const amount = num(typeof amtNode === 'object' ? amtNode['#text'] : amtNode) * (e.CdtDbtInd === 'DBIT' ? -1 : 1);
      const date = normDate(e.BookgDt?.Dt ?? e.BookgDt?.DtTm ?? e.ValDt?.Dt ?? '');
      const tx = e.NtryDtls?.[0]?.TxDtls?.[0];
      const party = tx?.RltdPties?.Cdtr?.Nm ?? tx?.RltdPties?.Dbtr?.Nm ?? tx?.RltdPties?.Cdtr?.Pty?.Nm ?? tx?.RltdPties?.Dbtr?.Pty?.Nm;
      const desc = [e.AddtlNtryInf, party, ...(tx?.RmtInf?.Ustrd ?? [])].filter(Boolean).join(' ').slice(0, 300);
      if (!date || !Number.isFinite(amount) || amount === 0) continue;
      out.push({ date, amount, description: desc || 'camt.053 entry', reference: tx?.Refs?.EndToEndId ?? e.AcctSvcrRef ?? null });
    }
  }
  return out;
}

export function detectAndParse(filename: string, buf: Buffer): { format: 'csv' | 'ofx' | 'camt053'; lines: StatementLine[] } {
  const text = buf.toString('utf8');
  const head = text.slice(0, 2000);
  if (/BkToCstmrStmt/.test(head) || /camt\.053/.test(head)) return { format: 'camt053', lines: parseCamt053(text) };
  if (/OFXHEADER|<OFX>/i.test(head) || filename.toLowerCase().endsWith('.ofx')) return { format: 'ofx', lines: parseOfx(text) };
  return { format: 'csv', lines: parseCsv(text) };
}
