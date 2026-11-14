'use client';
import { useParams } from 'next/navigation';
import { DocDetail } from '@/components/documents';
import { Guard } from '@/components/shell';

export default function Page() {
  const { id } = useParams<{ id: string }>();
  return <Guard perms={['ap.bill.read']}><DocDetail dir="AP" id={Number(id)} /></Guard>;
}
