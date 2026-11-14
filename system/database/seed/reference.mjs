// Reference data for the seed: Malaysian SME chart of accounts and merchant vocabulary
// (merchant lists follow the categorisation benchmark in thesis_source/exp.py).

export const CHART = [
  { code: '1000', name: 'Assets', type: 'A', header: true },
  { code: '1100', name: 'Current assets', type: 'A', header: true, parent: '1000' },
  { code: '1110', name: 'Maybank – current account', type: 'A', subtype: 'bank', cf: 'cash', parent: '1100' },
  { code: '1120', name: 'CIMB – savings account', type: 'A', subtype: 'bank', cf: 'cash', parent: '1100' },
  { code: '1130', name: 'Petty cash', type: 'A', subtype: 'cash', cf: 'cash', parent: '1100' },
  { code: '1200', name: 'Trade receivables (AR control)', type: 'A', subtype: 'ar_control', parent: '1100' },
  { code: '1300', name: 'Prepayments and deposits', type: 'A', parent: '1100' },
  { code: '1500', name: 'Non-current assets', type: 'A', header: true, parent: '1000' },
  { code: '1510', name: 'Office equipment', type: 'A', subtype: 'fixed_asset', cf: 'investing', parent: '1500' },
  { code: '1530', name: 'Computer equipment', type: 'A', subtype: 'fixed_asset', cf: 'investing', parent: '1500' },
  { code: '1540', name: 'Accumulated depreciation', type: 'A', subtype: 'contra_asset', cf: 'investing', parent: '1500' },
  { code: '2000', name: 'Liabilities', type: 'L', header: true },
  { code: '2100', name: 'Trade payables (AP control)', type: 'L', subtype: 'ap_control', parent: '2000' },
  { code: '2200', name: 'Accruals', type: 'L', parent: '2000' },
  { code: '2210', name: 'Employee claims payable', type: 'L', subtype: 'claims_payable', parent: '2000' },
  { code: '2300', name: 'SST payable', type: 'L', subtype: 'tax_output', parent: '2000' },
  { code: '2400', name: 'EPF / SOCSO / EIS / PCB payable', type: 'L', subtype: 'statutory', parent: '2000' },
  { code: '2500', name: 'Income tax payable', type: 'L', parent: '2000' },
  { code: '2600', name: 'Term loan', type: 'L', subtype: 'loan', cf: 'financing', parent: '2000' },
  { code: '3000', name: 'Equity', type: 'E', header: true },
  { code: '3100', name: 'Share capital', type: 'E', cf: 'financing', parent: '3000' },
  { code: '3200', name: 'Retained earnings', type: 'E', subtype: 'retained_earnings', parent: '3000' },
  { code: '4000', name: 'Revenue', type: 'R', header: true },
  { code: '4100', name: 'Project revenue', type: 'R', parent: '4000' },
  { code: '4200', name: 'Retainer revenue', type: 'R', parent: '4000' },
  { code: '4300', name: 'Interest and other income', type: 'R', parent: '4000' },
  { code: '5000', name: 'Cost of sales', type: 'X', header: true },
  { code: '5100', name: 'Subcontractor costs', type: 'X', parent: '5000' },
  { code: '5200', name: 'Cloud hosting (direct)', type: 'X', parent: '5000' },
  { code: '6000', name: 'Operating expenses', type: 'X', header: true },
  { code: '6100', name: 'Salaries and wages', type: 'X', parent: '6000' },
  { code: '6110', name: 'EPF / SOCSO / EIS – employer', type: 'X', parent: '6000' },
  { code: '6200', name: 'Rent and property', type: 'X', parent: '6000' },
  { code: '6300', name: 'Utilities and telecommunications', type: 'X', parent: '6000' },
  { code: '6400', name: 'Software and SaaS', type: 'X', parent: '6000' },
  { code: '6500', name: 'Marketing and advertising', type: 'X', parent: '6000' },
  { code: '6600', name: 'Travel', type: 'X', parent: '6000' },
  { code: '6650', name: 'Transport and fuel', type: 'X', parent: '6000' },
  { code: '6700', name: 'Meals and entertainment', type: 'X', parent: '6000' },
  { code: '6750', name: 'Office supplies', type: 'X', parent: '6000' },
  { code: '6800', name: 'Insurance', type: 'X', parent: '6000' },
  { code: '6850', name: 'Professional and compliance fees', type: 'X', parent: '6000' },
  { code: '6900', name: 'Bank charges', type: 'X', subtype: 'bank_fees', parent: '6000' },
  { code: '6950', name: 'Depreciation', type: 'X', parent: '6000' },
  { code: '6980', name: 'Foreign exchange (gain) / loss', type: 'X', subtype: 'fx_gain_loss', parent: '6000' },
  { code: '6990', name: 'Non-recoverable service tax', type: 'X', parent: '6000' },
];

export const MERCHANTS = {
  'Utilities':        { account: '6300', range: [40, 400],  names: ['TNB', 'TENAGA NASIONAL', 'SYABAS', 'AIR SELANGOR', 'INDAH WATER', 'UNIFI', 'MAXIS', 'CELCOM DIGI'] },
  'Transport & Fuel': { account: '6650', range: [15, 180],  names: ['PETRONAS', 'SHELL', 'PETRON', 'GRAB', 'TOUCH N GO', 'RAPIDKL', 'BHPETROL', 'CALTEX'] },
  'Food & Beverage':  { account: '6700', range: [12, 260],  names: ['KFC', 'MCDONALDS', 'STARBUCKS', 'SECRET RECIPE', 'OLDTOWN', 'GRABFOOD', 'FOODPANDA', 'TEALIVE'] },
  'Office & Supplies':{ account: '6750', range: [25, 600],  names: ['POPULAR BOOKS', 'OFFICE DEPOT', 'MR DIY', 'SHOPEE BIZ', 'LAZADA', 'IKEA', 'KOMPUTER', 'PRINT ZONE'] },
  'Software & SaaS':  { account: '6400', range: [40, 520],  names: ['GOOGLE WORKSPACE', 'AWS', 'MICROSOFT 365', 'ZOOM', 'ADOBE', 'SLACK', 'GITHUB', 'NOTION'] },
  'Marketing':        { account: '6500', range: [50, 1500], names: ['FACEBOOK ADS', 'GOOGLE ADS', 'TIKTOK ADS', 'CANVA', 'MAILCHIMP', 'INFLUENCER', 'PRINTING FLYER', 'EVENT'] },
  'Tax & Compliance': { account: '6850', range: [30, 800],  names: ['LHDN', 'SST', 'SSM', 'CUSTOMS', 'AUDIT FEE', 'LICENSE', 'ZAKAT', 'COMPANY SEC'] },
  'Travel':           { account: '6600', range: [40, 900],  names: ['AIRASIA', 'MALAYSIA AIRLINES', 'AGODA', 'BOOKING.COM', 'GRAB RIDE', 'HOTEL', 'KLIA EKSPRES', 'TRAVELOKA'] },
  'Insurance':        { account: '6800', range: [80, 600],  names: ['ALLIANZ', 'AIA', 'ETIQA', 'GREAT EASTERN', 'TAKAFUL', 'PRUDENTIAL', 'ZURICH', 'INSURANCE'] },
};

// Same text, label depends on context: irreducible ambiguity for a text-only model (thesis §6.2).
export const AMBIGUOUS = {
  'SHOPEE': ['Office & Supplies', 'Marketing', 'Food & Beverage'],
  'GRAB': ['Transport & Fuel', 'Food & Beverage', 'Travel'],
  'LAZADA PAY': ['Office & Supplies', 'Software & SaaS'],
  '7-ELEVEN': ['Food & Beverage', 'Office & Supplies', 'Transport & Fuel'],
  'TESCO': ['Food & Beverage', 'Office & Supplies'],
  'PAYPAL': ['Software & SaaS', 'Marketing'],
};

export const PREFIXES = ['POS DEBIT', 'DUITNOW QR', 'IBG', 'FPX', 'CARD TXN', 'ONLINE TRF', 'DIRECT DEBIT', ''];
export const CITIES = ['KL', 'PJ', 'JB', 'PG', 'SA', ''];
