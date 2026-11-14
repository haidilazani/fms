'use client';
import { DocForm } from '@/components/documents';
import { Guard } from '@/components/shell';

export default function Page() {
  return <Guard perms={['ar.invoice.create']}><DocForm dir="AR" /></Guard>;
}
