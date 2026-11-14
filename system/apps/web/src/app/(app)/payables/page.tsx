'use client';
import { Suspense } from 'react';
import { DocList } from '@/components/documents';
import { Guard } from '@/components/shell';

export default function Page() {
  return <Guard perms={['ap.bill.read']}><Suspense><DocList dir="AP" /></Suspense></Guard>;
}
