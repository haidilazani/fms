'use client';
import { useParams } from 'next/navigation';
import { DocDetail } from '@/components/documents';
import { Guard } from '@/components/shell';

export default function Page() {
  const { id } = useParams<{ id: string }>();
  return <Guard perms={['ar.invoice.read']}><DocDetail dir="AR" id={Number(id)} /></Guard>;
}
