'use client';
import { DocForm } from '@/components/documents';
import { Guard } from '@/components/shell';

export default function Page() {
  return <Guard perms={['ap.bill.create']}><DocForm dir="AP" /></Guard>;
}
