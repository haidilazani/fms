'use client';
import { useQuery } from '@tanstack/react-query';
import { get } from '@/lib/api';

export function useAccounts() {
  return useQuery({ queryKey: ['accounts'], queryFn: () => get<any[]>('/v1/accounts'), staleTime: 60_000 });
}
export function useTaxCodes() {
  return useQuery({ queryKey: ['tax-codes'], queryFn: () => get<any[]>('/v1/tax-codes'), staleTime: 60_000 });
}
export function useContacts(type?: string) {
  return useQuery({ queryKey: ['contacts', type], queryFn: () => get<any[]>(`/v1/contacts${type ? `?type=${type}` : ''}`), staleTime: 30_000 });
}
export function useBankAccounts() {
  return useQuery({ queryKey: ['bank-accounts'], queryFn: () => get<any[]>('/v1/bank-accounts') });
}

const TYPE_LABEL: Record<string, string> = { A: 'Assets', L: 'Liabilities', E: 'Equity', R: 'Revenue', X: 'Expenses' };

export function AccountSelect({ value, onChange, types, className, placeholder = 'Select account…', disabled }:
  { value: number | null | undefined; onChange: (v: number | null) => void; types?: string[]; className?: string; placeholder?: string; disabled?: boolean }) {
  const { data = [] } = useAccounts();
  const list = data.filter((a) => a.is_postable && a.is_active && (!types || types.includes(a.type)));
  const groups = [...new Set(list.map((a) => a.type))];
  return (
    <select className={className ?? 'input'} value={value ?? ''} disabled={disabled} onChange={(e) => onChange(e.target.value ? Number(e.target.value) : null)}>
      <option value="">{placeholder}</option>
      {groups.map((g) => (
        <optgroup key={g} label={TYPE_LABEL[g]}>
          {list.filter((a) => a.type === g).map((a) => <option key={a.account_id} value={a.account_id}>{a.code} · {a.name}</option>)}
        </optgroup>
      ))}
    </select>
  );
}

export function TaxSelect({ value, onChange, appliesTo, className }: { value: number | null | undefined; onChange: (v: number | null) => void; appliesTo: 'sales' | 'purchases'; className?: string }) {
  const { data = [] } = useTaxCodes();
  return (
    <select className={className ?? 'input'} value={value ?? ''} onChange={(e) => onChange(e.target.value ? Number(e.target.value) : null)}>
      <option value="">No tax</option>
      {data.filter((t) => t.is_active && (t.applies_to === 'both' || t.applies_to === appliesTo)).map((t) => <option key={t.tax_code_id} value={t.tax_code_id}>{t.code} ({Number(t.rate)}%)</option>)}
    </select>
  );
}
