'use client';

import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from 'react';
import type { Session, User } from '@supabase/supabase-js';
import type { ChildProfile } from '@/domain/types';
import { getSupabaseClient, isSupabaseConfigured } from './supabaseClient';
import {
  RemoteHousehold,
  RemoteInviteResult,
  RemoteMember,
  createHouseholdRpc,
  fetchHouseholdChildren,
  fetchHouseholdMembers,
  fetchUserHouseholds,
  issueInviteRpc,
  redeemInviteRpc,
  revokeMemberRpc,
  saveChildRpc,
  subscribeHouseholdRealtime,
  unregisterDeviceRpc,
} from './supabaseRemote';
import { unsubscribeBrowserWebPush } from './webPush';

interface SupabaseAuthContextValue {
  configured: boolean;
  loading: boolean;
  session: Session | null;
  user: User | null;
  households: RemoteHousehold[];
  activeHousehold: RemoteHousehold | null;
  remoteChildren: Array<ChildProfile & { version: number; revision: number }>;
  members: RemoteMember[];
  realtimeStatus: 'idle' | 'connected';
  realtimeTick: number;
  setActiveHouseholdId: (id: string) => void;
  refreshHouseholdData: () => Promise<void>;
  signIn: (email: string, password: string) => Promise<{ ok: boolean; error?: string }>;
  signOut: () => Promise<void>;
  requestPasswordReset: (email: string) => Promise<{ ok: boolean; error?: string }>;
  updatePassword: (newPassword: string) => Promise<{ ok: boolean; error?: string }>;
  createHousehold: (name: string, timezone?: string) => Promise<{ ok: boolean; error?: string }>;
  issueInvite: (ttlHours?: number) => Promise<{ ok: boolean; invite?: RemoteInviteResult; error?: string }>;
  redeemInvite: (code: string) => Promise<{ ok: boolean; householdName?: string; error?: string }>;
  revokeMember: (targetUserId: string) => Promise<{ ok: boolean; error?: string }>;
  saveRemoteChild: (params: {
    alias: string;
    birthDate: string | null;
    timezone?: string;
    childId?: string | null;
    expectedVersion?: number | null;
  }) => Promise<{ ok: boolean; error?: string }>;
}

const SupabaseAuthContext = createContext<SupabaseAuthContextValue | null>(null);

function translateSupabaseError(message: string): string {
  if (message.includes('Invalid login credentials')) {
    return 'Correo o contraseña incorrectos.';
  }
  if (message.includes('INVITE_INVALID')) return 'El código de invitación no es válido.';
  if (message.includes('INVITE_EXPIRED')) return 'El código de invitación ha caducado.';
  if (message.includes('INVITE_ALREADY_USED')) return 'Este código ya fue utilizado.';
  if (message.includes('INVITE_REVOKED')) return 'Esta invitación fue revocada.';
  if (message.includes('LAST_OWNER_REQUIRED')) {
    return 'El hogar debe conservar al menos un responsable activo.';
  }
  if (message.includes('ACCESS_DENIED')) {
    return 'No tienes permisos suficientes para esta operación.';
  }
  return message;
}

export function SupabaseAuthProvider({ children }: { children: React.ReactNode }) {
  const configured = isSupabaseConfigured();
  const [loading, setLoading] = useState<boolean>(configured);
  const [session, setSession] = useState<Session | null>(null);
  const [households, setHouseholds] = useState<RemoteHousehold[]>([]);
  const [activeHouseholdId, setActiveHouseholdId] = useState<string | null>(null);
  const [remoteChildren, setRemoteChildren] = useState<
    Array<ChildProfile & { version: number; revision: number }>
  >([]);
  const [members, setMembers] = useState<RemoteMember[]>([]);
  const [realtimeStatus, setRealtimeStatus] = useState<'idle' | 'connected'>('idle');
  const [realtimeTick, setRealtimeTick] = useState<number>(0);

  const activeHousehold = useMemo(
    () => households.find((h) => h.id === activeHouseholdId) ?? households[0] ?? null,
    [households, activeHouseholdId]
  );

  const loadHouseholdsAndDetails = useCallback(async (preferredHouseholdId?: string | null) => {
    const client = getSupabaseClient();
    if (!client) return;
    try {
      const list = await fetchUserHouseholds(client);
      setHouseholds(list);
      const chosen =
        list.find((h) => h.id === preferredHouseholdId) ?? list[0] ?? null;
      setActiveHouseholdId(chosen?.id ?? null);
      if (chosen) {
        const [kids, mems] = await Promise.all([
          fetchHouseholdChildren(client, chosen.id),
          fetchHouseholdMembers(client, chosen.id),
        ]);
        setRemoteChildren(kids);
        setMembers(mems);
      } else {
        setRemoteChildren([]);
        setMembers([]);
      }
    } catch {
      // Mantener el estado previo si hay corte puntual de red
    }
  }, []);

  useEffect(() => {
    const client = getSupabaseClient();
    if (!client) {
      return;
    }

    let mounted = true;
    void client.auth.getSession().then(async ({ data }) => {
      if (!mounted) return;
      setSession(data.session ?? null);
      if (data.session) {
        await loadHouseholdsAndDetails();
      }
      if (mounted) setLoading(false);
    });

    const { data: sub } = client.auth.onAuthStateChange((_event, nextSession) => {
      if (!mounted) return;
      setSession(nextSession ?? null);
      if (nextSession) {
        void loadHouseholdsAndDetails();
      } else {
        setHouseholds([]);
        setActiveHouseholdId(null);
        setRemoteChildren([]);
        setMembers([]);
        setRealtimeStatus('idle');
      }
    });

    return () => {
      mounted = false;
      sub.subscription.unsubscribe();
    };
  }, [loadHouseholdsAndDetails]);

  useEffect(() => {
    const client = getSupabaseClient();
    if (!client || !session || !activeHousehold) {
      return;
    }
    const unsub = subscribeHouseholdRealtime(client, activeHousehold.id, () => {
      setRealtimeTick((n) => n + 1);
      void loadHouseholdsAndDetails(activeHousehold.id);
    });
    const timer = window.setTimeout(() => setRealtimeStatus('connected'), 0);
    return () => {
      window.clearTimeout(timer);
      unsub();
      setRealtimeStatus('idle');
    };
  }, [session, activeHousehold, loadHouseholdsAndDetails]);

  const refreshHouseholdData = useCallback(async () => {
    await loadHouseholdsAndDetails(activeHousehold?.id ?? null);
  }, [loadHouseholdsAndDetails, activeHousehold?.id]);

  const signIn = useCallback(
    async (email: string, password: string): Promise<{ ok: boolean; error?: string }> => {
      const client = getSupabaseClient();
      if (!client) return { ok: false, error: 'El servicio de cuentas no está disponible en este entorno.' };
      const { error } = await client.auth.signInWithPassword({
        email: email.trim(),
        password,
      });
      if (error) {
        return { ok: false, error: translateSupabaseError(error.message) };
      }
      await loadHouseholdsAndDetails();
      return { ok: true };
    },
    [loadHouseholdsAndDetails]
  );

  const signOut = useCallback(async () => {
    const client = getSupabaseClient();
    const endpoint = await unsubscribeBrowserWebPush();
    if (client && endpoint) {
      await unregisterDeviceRpc(client, endpoint).catch(() => undefined);
    }
    if (!client) return;
    await client.auth.signOut();
  }, []);

  const requestPasswordReset = useCallback(
    async (email: string): Promise<{ ok: boolean; error?: string }> => {
      const client = getSupabaseClient();
      if (!client) return { ok: false, error: 'El servicio de cuentas no está disponible en este entorno.' };
      const redirectTo =
        typeof window !== 'undefined' ? `${window.location.origin}/recuperar` : undefined;
      const { error } = await client.auth.resetPasswordForEmail(email.trim(), {
        redirectTo,
      });
      if (error) {
        // Mensaje neutro para no revelar si el correo existe
        return { ok: true };
      }
      return { ok: true };
    },
    []
  );

  const updatePassword = useCallback(
    async (newPassword: string): Promise<{ ok: boolean; error?: string }> => {
      const client = getSupabaseClient();
      if (!client) return { ok: false, error: 'El servicio de cuentas no está disponible en este entorno.' };
      const { error } = await client.auth.updateUser({ password: newPassword });
      if (error) return { ok: false, error: translateSupabaseError(error.message) };
      return { ok: true };
    },
    []
  );

  const createHousehold = useCallback(
    async (name: string, timezone = 'Europe/Madrid') => {
      const client = getSupabaseClient();
      if (!client) return { ok: false, error: 'El servicio de cuentas no está disponible en este entorno.' };
      try {
        const created = await createHouseholdRpc(client, name, timezone);
        await loadHouseholdsAndDetails(created.id);
        return { ok: true };
      } catch (err) {
        return {
          ok: false,
          error: translateSupabaseError(err instanceof Error ? err.message : 'Error al crear el hogar.'),
        };
      }
    },
    [loadHouseholdsAndDetails]
  );

  const issueInvite = useCallback(
    async (ttlHours = 24) => {
      const client = getSupabaseClient();
      if (!client || !activeHousehold) {
        return { ok: false, error: 'Selecciona un hogar primero.' };
      }
      try {
        const invite = await issueInviteRpc(client, activeHousehold.id, ttlHours);
        return { ok: true, invite };
      } catch (err) {
        return {
          ok: false,
          error: translateSupabaseError(err instanceof Error ? err.message : 'No se pudo generar el código.'),
        };
      }
    },
    [activeHousehold]
  );

  const redeemInvite = useCallback(
    async (code: string) => {
      const client = getSupabaseClient();
      if (!client) return { ok: false, error: 'El servicio de cuentas no está disponible en este entorno.' };
      try {
        const joined = await redeemInviteRpc(client, code);
        await loadHouseholdsAndDetails(joined.householdId);
        return { ok: true, householdName: joined.householdName };
      } catch (err) {
        return {
          ok: false,
          error: translateSupabaseError(err instanceof Error ? err.message : 'Código no válido.'),
        };
      }
    },
    [loadHouseholdsAndDetails]
  );

  const revokeMember = useCallback(
    async (targetUserId: string) => {
      const client = getSupabaseClient();
      if (!client || !activeHousehold) {
        return { ok: false, error: 'Selecciona un hogar primero.' };
      }
      try {
        await revokeMemberRpc(client, activeHousehold.id, targetUserId);
        await loadHouseholdsAndDetails(activeHousehold.id);
        return { ok: true };
      } catch (err) {
        return {
          ok: false,
          error: translateSupabaseError(err instanceof Error ? err.message : 'No se pudo revocar el acceso.'),
        };
      }
    },
    [activeHousehold, loadHouseholdsAndDetails]
  );

  const saveRemoteChild = useCallback(
    async (params: {
      alias: string;
      birthDate: string | null;
      timezone?: string;
      childId?: string | null;
      expectedVersion?: number | null;
    }) => {
      const client = getSupabaseClient();
      if (!client || !activeHousehold) {
        return { ok: false, error: 'Crea o selecciona un hogar antes de añadir un niño.' };
      }
      try {
        await saveChildRpc(client, {
          householdId: activeHousehold.id,
          alias: params.alias,
          birthDate: params.birthDate,
          timezone: params.timezone ?? activeHousehold.timezone,
          childId: params.childId ?? null,
          expectedVersion: params.expectedVersion ?? null,
        });
        await loadHouseholdsAndDetails(activeHousehold.id);
        return { ok: true };
      } catch (err) {
        return {
          ok: false,
          error: translateSupabaseError(err instanceof Error ? err.message : 'No se pudo guardar el perfil.'),
        };
      }
    },
    [activeHousehold, loadHouseholdsAndDetails]
  );

  const value = useMemo<SupabaseAuthContextValue>(
    () => ({
      configured,
      loading,
      session,
      user: session?.user ?? null,
      households,
      activeHousehold,
      remoteChildren,
      members,
      realtimeStatus,
      realtimeTick,
      setActiveHouseholdId,
      refreshHouseholdData,
      signIn,
      signOut,
      requestPasswordReset,
      updatePassword,
      createHousehold,
      issueInvite,
      redeemInvite,
      revokeMember,
      saveRemoteChild,
    }),
    [
      configured,
      loading,
      session,
      households,
      activeHousehold,
      remoteChildren,
      members,
      realtimeStatus,
      realtimeTick,
      refreshHouseholdData,
      signIn,
      signOut,
      requestPasswordReset,
      updatePassword,
      createHousehold,
      issueInvite,
      redeemInvite,
      revokeMember,
      saveRemoteChild,
    ]
  );

  return (
    <SupabaseAuthContext.Provider value={value}>
      {children}
    </SupabaseAuthContext.Provider>
  );
}

export function useSupabaseAuth(): SupabaseAuthContextValue {
  const ctx = useContext(SupabaseAuthContext);
  if (!ctx) {
    throw new Error('useSupabaseAuth debe usarse dentro de SupabaseAuthProvider');
  }
  return ctx;
}
