'use client';
import { useParams } from 'next/navigation';
import { DocForm } from '@/components/documents';
import { Guard } from '@/components/shell';

export default function Page() {
  const { id } = useParams<{ id: string }>();
  return <Guard perms={['ar.invoice.create']}><DocForm dir="AR" id={Number(id)} /></Guard>;
}
