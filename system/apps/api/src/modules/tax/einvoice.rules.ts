/**
 * MyInvois (LHDN) e-invoice payload builder and validation rule engine (FR-09, thesis §2.6 / Table 2.4).
 * Rules are data (id, severity, check) grouped in a versioned rule set so jurisdictions and
 * schema versions can change without touching the invoicing module (gap G5).
 * The payload follows the structure of the MyInvois UBL 2.1 JSON document in simplified form.
 */
export const RULE_SET_VERSION = 'MY-MyInvois-1.1 (2024)';

export interface EInvoiceContext {
  org: any; invoice: any; contact: any; lines: any[]; original?: any;
}
export interface RuleResult { id: string; severity: 'error' | 'warning'; message: string }

const TIN = /^(C|IG|D|E|F|FA|PT|TA|TC|TN|TR|TP|J|LE)\d{8,12}$/;
const TAX_TYPES = new Set(['01', '02', '03', '04', '05', '06', 'E']);
const near = (a: number, b: number) => Math.abs(a - b) < 0.011;

interface Rule { id: string; severity: 'error' | 'warning'; check: (c: EInvoiceContext) => string | null }

export const RULES: Rule[] = [
  { id: 'MY-01', severity: 'error', check: (c) => (c.org.tax_id && TIN.test(c.org.tax_id) ? null : 'Supplier TIN missing or malformed (e.g. C2584563201)') },
  { id: 'MY-02', severity: 'error', check: (c) => (c.org.brn ? null : 'Supplier business registration number (BRN) is required') },
  { id: 'MY-03', severity: 'error', check: (c) => (c.org.msic_code && /^\d{5}$/.test(c.org.msic_code) ? null : 'Supplier MSIC code (5 digits) is required') },
  { id: 'MY-04', severity: 'warning', check: (c) => (c.org.sst_no ? null : 'Supplier SST registration number not set; "NA" will be sent') },
  { id: 'MY-05', severity: 'error', check: (c) => (c.contact.name ? null : 'Buyer name is required') },
  { id: 'MY-06', severity: 'warning', check: (c) => (c.contact.tax_id && TIN.test(c.contact.tax_id) ? null : 'Buyer TIN missing or malformed; the general public TIN EI00000000010 will be used') },
  { id: 'MY-07', severity: 'warning', check: (c) => (c.contact.address?.city || c.contact.address?.line1 ? null : 'Buyer address is incomplete') },
  { id: 'MY-08', severity: 'error', check: (c) => (/^[A-Z]{3}$/.test(c.invoice.currency) ? null : 'Document currency must be an ISO 4217 code') },
  { id: 'MY-09', severity: 'error', check: (c) => (c.invoice.currency === 'MYR' || Number(c.invoice.fx_rate) > 0 ? null : 'Exchange rate to MYR is required for foreign-currency documents') },
  { id: 'MY-10', severity: 'error', check: (c) => (c.lines.length ? null : 'At least one invoice line is required') },
  { id: 'MY-11', severity: 'error', check: (c) => c.lines.map((l) => (/^\d{3}$/.test(l.classification_code ?? '') ? null : `Line ${l.line_no}: classification code (3 digits) required`)).find(Boolean) ?? null },
  { id: 'MY-12', severity: 'error', check: (c) => c.lines.map((l) => (TAX_TYPES.has(l.einvoice_tax_type ?? '06') ? null : `Line ${l.line_no}: invalid tax type`)).find(Boolean) ?? null },
  { id: 'MY-13', severity: 'error', check: (c) => {
    const sum = c.lines.reduce((s, l) => s + Number(l.amount), 0);
    return near(sum, Number(c.invoice.subtotal)) ? null : `Sum of line amounts ${sum.toFixed(2)} ≠ subtotal ${Number(c.invoice.subtotal).toFixed(2)}`;
  } },
  { id: 'MY-14', severity: 'error', check: (c) => (near(Number(c.invoice.subtotal) + Number(c.invoice.tax_total), Number(c.invoice.total)) ? null : 'Subtotal + tax ≠ total payable') },
  { id: 'MY-15', severity: 'error', check: (c) => (c.invoice.issue_date <= new Date().toISOString().slice(0, 10) ? null : 'Issue date cannot be in the future') },
  { id: 'MY-16', severity: 'warning', check: (c) => {
    const ageH = (Date.now() - Date.parse(`${c.invoice.issue_date}T00:00:00+08:00`)) / 3.6e6;
    return ageH <= 72 ? null : `Document is dated ${Math.floor(ageH / 24)} days ago; LHDN rejects documents issued more than 72 hours before submission (the sandbox simulator accepts it)`;
  } },
  { id: 'MY-17', severity: 'error', check: (c) => (c.invoice.kind !== 'credit_note' || c.original?.einvoice_uuid ? null : 'A credit note must reference the validated e-invoice (UUID) of the original invoice') },
  { id: 'MY-18', severity: 'error', check: (c) => c.lines.map((l) => (Number(l.tax_amount) === 0 || l.einvoice_tax_type !== 'E' ? null : `Line ${l.line_no}: exempt lines cannot carry tax`)).find(Boolean) ?? null },
];

export function validate(c: EInvoiceContext) {
  const results: RuleResult[] = [];
  for (const r of RULES) {
    const msg = r.check(c);
    if (msg) results.push({ id: r.id, severity: r.severity, message: msg });
  }
  return { errors: results.filter((r) => r.severity === 'error'), warnings: results.filter((r) => r.severity === 'warning'), ruleSet: RULE_SET_VERSION, rulesChecked: RULES.length };
}

export function buildPayload(c: EInvoiceContext) {
  const i = c.invoice, o = c.org, b = c.contact;
  const party = (name: string, tin: string, brn: string | null, sst: string | null, addr: any, extra: object = {}) => ({
    PartyLegalEntity: { RegistrationName: name },
    PartyIdentification: [{ ID: tin, schemeID: 'TIN' }, { ID: brn ?? 'NA', schemeID: 'BRN' }, { ID: sst ?? 'NA', schemeID: 'SST' }],
    PostalAddress: { AddressLine: [addr?.line1, addr?.line2].filter(Boolean), CityName: addr?.city ?? '', PostalZone: addr?.postcode ?? '', CountrySubentityCode: addr?.state ?? '', Country: addr?.country ?? 'MY' },
    ...extra,
  });
  return {
    _D: 'urn:oasis:names:specification:ubl:schema:xsd:Invoice-2',
    Invoice: {
      ID: i.number,
      IssueDate: i.issue_date, IssueTime: '00:00:00Z',
      InvoiceTypeCode: { value: i.kind === 'credit_note' ? '02' : '01', listVersionID: '1.0' },
      DocumentCurrencyCode: i.currency, TaxCurrencyCode: 'MYR',
      ...(i.currency !== 'MYR' ? { TaxExchangeRate: { SourceCurrencyCode: i.currency, TargetCurrencyCode: 'MYR', CalculationRate: Number(i.fx_rate) } } : {}),
      ...(c.original ? { BillingReference: { InvoiceDocumentReference: { ID: c.original.number, UUID: c.original.einvoice_uuid } } } : {}),
      AccountingSupplierParty: { Party: party(o.legal_name ?? o.name, o.tax_id, o.brn, o.sst_no, o.address, { IndustryClassificationCode: o.msic_code }) },
      AccountingCustomerParty: { Party: party(b.name, b.tax_id && TIN.test(b.tax_id) ? b.tax_id : 'EI00000000010', b.brn, b.sst_no, b.address) },
      InvoiceLine: c.lines.map((l) => ({
        ID: String(l.line_no),
        InvoicedQuantity: { value: Number(l.qty), unitCode: 'C62' },
        LineExtensionAmount: { value: Number(l.amount), currencyID: i.currency },
        TaxTotal: { TaxAmount: Number(l.tax_amount), TaxSubtotal: [{ TaxableAmount: Number(l.amount), TaxAmount: Number(l.tax_amount), Percent: Number(l.tax_rate ?? 0), TaxCategory: { ID: l.einvoice_tax_type ?? '06' } }] },
        Item: { Description: l.description, CommodityClassification: [{ ItemClassificationCode: l.classification_code ?? '022', listID: 'CLASS' }] },
        Price: { PriceAmount: Number(l.unit_price) },
      })),
      TaxTotal: { TaxAmount: Number(i.tax_total) },
      LegalMonetaryTotal: { LineExtensionAmount: Number(i.subtotal), TaxExclusiveAmount: Number(i.subtotal), TaxInclusiveAmount: Number(i.total), PayableAmount: Number(i.total) },
    },
  };
}
