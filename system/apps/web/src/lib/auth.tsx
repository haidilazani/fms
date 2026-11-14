'use client';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { createContext, useContext, type ReactNode } from 'react';
import { get } from './api';

export interface Me {
  userId: number; email: string; fullName: string; mfaEnabled: boolean; mfaPending: boolean;
  org: { id: number; name: string; baseCurrency: string; timezone: string };
  roles: { id: number; name: string; displayName: string }[];
  permissions: string[];
  limits: Record<string, number | null>;
}

interface AuthCtx { me: Me | null; loading: boolean; can: (...perms: string[]) => boolean; refresh: () => void }
const Ctx = createContext<AuthCtx>({ me: null, loading: true, can: () => false, refresh: () => {} });

export function AuthProvider({ children }: { children: ReactNode }) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['me'], queryFn: () => get<Me>('/v1/auth/me'), retry: false, staleTime: 60_000 });
  const me = q.data ?? null;
  const set = new Set(me?.permissions ?? []);
  return (
    <Ctx.Provider value={{ me, loading: q.isLoading, can: (...p) => p.some((x) => set.has(x)), refresh: () => qc.invalidateQueries({ queryKey: ['me'] }) }}>
      {children}
    </Ctx.Provider>
  );
}

export const useAuth = () => useContext(Ctx);
