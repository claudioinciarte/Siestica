'use client';

import type { RealtimeChannel, SupabaseClient } from '@supabase/supabase-js';
import type { ChildProfile, Forecast, SleepEvent, SyncCommand } from '@/domain/types';

export interface RemoteHousehold {
  id: string;
  name: string;
  timezone: string;
  role: 'owner' | 'caregiver';
}

export interface RemoteMember {
  householdId: string;
  userId: string;
  role: 'owner' | 'caregiver';
  revokedAt: string | null;
  createdAt: string;
}

export interface RemoteInviteResult {
  invitationId: string;
  code: string;
  expiresAt: string;
}

export interface RemoteChildRow {
  id: string;
  household_id: string;
  alias: string;
  birth_date: string | null;
  timezone: string;
  revision: number;
  version: number;
}

export interface RemoteApplyEventResult {
  status:
    | 'APPLIED'
    | 'ALREADY_ACTIVE'
    | 'VERSION_CONFLICT'
    | 'COMMAND_MISMATCH'
    | 'INVALID_INTERVAL';
  event_id?: string;
  event_version?: number;
  child_revision?: number;
  net_seconds?: number;
  started_at?: string;
  current_version?: number;
  current_ended_at?: string | null;
  proposed_ended_at?: string | null;
  idempotent_replay?: boolean;
  error?: string;
}

export async function fetchUserHouseholds(
  client: SupabaseClient
): Promise<RemoteHousehold[]> {
  const { data: auth, error: authErr } = await client.auth.getSession();
  if (authErr || !auth.session) throw new Error("AUTH_REQUIRED");
  const { data: memberships, error: memErr } = await client
    .from('memberships')
    .select('household_id, role, revoked_at')
    .eq('user_id', auth.session.user.id)
    .is('revoked_at', null);

  if (memErr) throw new Error(memErr.message);
  if (!memberships || memberships.length === 0) return [];

  const ids = memberships.map((m) => m.household_id);
  const { data: households, error: hErr } = await client
    .from('households')
    .select('id, name, timezone')
    .in('id', ids)
    .order('created_at', { ascending: true });

  if (hErr) throw new Error(hErr.message);

  const roleByHousehold = new Map<string, 'owner' | 'caregiver'>(
    memberships.map((m) => [m.household_id, m.role as 'owner' | 'caregiver'])
  );

  return (households ?? []).map((h) => ({
    id: h.id,
    name: h.name,
    timezone: h.timezone,
    role: roleByHousehold.get(h.id) ?? 'caregiver',
  }));
}

export async function fetchHouseholdMembers(
  client: SupabaseClient,
  householdId: string
): Promise<RemoteMember[]> {
  const { data, error } = await client
    .from('memberships')
    .select('household_id, user_id, role, revoked_at, created_at')
    .eq('household_id', householdId)
    .order('created_at', { ascending: true });

  if (error) throw new Error(error.message);
  return (data ?? []).map((row) => ({
    householdId: row.household_id,
    userId: row.user_id,
    role: row.role as 'owner' | 'caregiver',
    revokedAt: row.revoked_at,
    createdAt: row.created_at,
  }));
}

export async function fetchHouseholdChildren(
  client: SupabaseClient,
  householdId: string
): Promise<Array<ChildProfile & { version: number; revision: number }>> {
  const { data, error } = await client
    .from('children')
    .select('id, household_id, alias, birth_date, timezone, revision, version')
    .eq('household_id', householdId)
    .order('created_at', { ascending: true });

  if (error) throw new Error(error.message);
  return ((data ?? []) as RemoteChildRow[]).map((c) => ({
    id: c.id,
    alias: c.alias,
    birthDate: c.birth_date,
    timezone: c.timezone,
    hasEnoughHistory: false,
    version: c.version,
    revision: c.revision,
  }));
}

export async function createHouseholdRpc(
  client: SupabaseClient,
  name: string,
  timezone = 'Europe/Madrid'
): Promise<RemoteHousehold> {
  const { data, error } = await client.rpc('create_household', {
    p_name: name,
    p_timezone: timezone,
  });
  if (error) throw new Error(error.message);
  const res = data as { household_id: string; name: string; timezone: string; role: 'owner' };
  return {
    id: res.household_id,
    name: res.name,
    timezone: res.timezone,
    role: res.role,
  };
}

export async function issueInviteRpc(
  client: SupabaseClient,
  householdId: string,
  ttlHours = 24
): Promise<RemoteInviteResult> {
  const { data, error } = await client.rpc('issue_invite', {
    p_household_id: householdId,
    p_ttl_hours: ttlHours,
  });
  if (error) throw new Error(error.message);
  const res = data as { invitation_id: string; code: string; expires_at: string };
  return {
    invitationId: res.invitation_id,
    code: res.code,
    expiresAt: res.expires_at,
  };
}

export async function redeemInviteRpc(
  client: SupabaseClient,
  code: string
): Promise<{ householdId: string; householdName: string; role: 'caregiver' }> {
  const { data, error } = await client.rpc('redeem_invite', {
    p_code: code,
  });
  if (error) throw new Error(error.message);
  const res = data as { household_id: string; household_name: string; role: 'caregiver' };
  return {
    householdId: res.household_id,
    householdName: res.household_name,
    role: res.role,
  };
}

export async function revokeMemberRpc(
  client: SupabaseClient,
  householdId: string,
  targetUserId: string
): Promise<void> {
  const { error } = await client.rpc('revoke_member', {
    p_household_id: householdId,
    p_target_user_id: targetUserId,
  });
  if (error) throw new Error(error.message);
}

export async function saveChildRpc(
  client: SupabaseClient,
  params: {
    householdId: string;
    alias: string;
    birthDate: string | null;
    timezone?: string;
    childId?: string | null;
    expectedVersion?: number | null;
  }
): Promise<ChildProfile & { version: number; revision: number }> {
  const { data, error } = await client.rpc('save_child', {
    p_household_id: params.householdId,
    p_alias: params.alias,
    p_birth_date: params.birthDate,
    p_timezone: params.timezone ?? 'Europe/Madrid',
    p_child_id: params.childId ?? null,
    p_expected_version: params.expectedVersion ?? null,
  });
  if (error) throw new Error(error.message);
  const row = data as RemoteChildRow;
  return {
    id: row.id,
    alias: row.alias,
    birthDate: row.birth_date,
    timezone: row.timezone,
    hasEnoughHistory: false,
    version: row.version,
    revision: row.revision,
  };
}

export async function fetchChildEvents(
  client: SupabaseClient,
  childId: string
): Promise<SleepEvent[]> {
  const readAll = async (table: 'events' | 'pauses', fields: string) => {
    const rows: Record<string, unknown>[] = [];
    for (let from=0;;from+=500) {
      let q = client.from(table).select(fields).eq('child_id', childId);
      if (table === 'events') q = q.is('deleted_at', null);
      const { data, error } = await q.order('started_at').order('id').range(from, from+499);
      if (error) throw new Error(error.message);
      rows.push(...(data ?? []) as unknown as Record<string, unknown>[]);
      if (!data || data.length<500) break;
    }
    return rows;
  };
  const events = await readAll('events','id, child_id, kind, started_at, ended_at, local_date, timezone, source, source_key, imported_pause_sec, note, version, created_by, updated_by') as unknown as Array<{id:string;child_id:string;kind:SleepEvent['kind'];started_at:string;ended_at:string|null;local_date:string;timezone:string;source:SleepEvent['source'];source_key:string|null;imported_pause_sec:number;note:string|null;version:number;created_by:string|null;updated_by:string|null}>;
  if (!events.length) return [];
  const pauses = await readAll('pauses','id,event_id,started_at,ended_at') as unknown as Array<{id:string;event_id:string;started_at:string;ended_at:string|null}>;
  const pausesByEvent = new Map<string, SleepEvent['pauses']>();
  for (const p of pauses ?? []) {
    const list = pausesByEvent.get(p.event_id) ?? [];
    list.push({ id: p.id, startedAt: p.started_at, endedAt: p.ended_at });
    pausesByEvent.set(p.event_id, list);
  }

  return events.map((e) => ({
    id: e.id,
    childId: e.child_id,
    kind: e.kind,
    startedAt: e.started_at,
    endedAt: e.ended_at,
    localDate: e.local_date,
    timezone: e.timezone,
    source: e.source,
    sourceKey: e.source_key ?? undefined,
    importedPauseSec: e.imported_pause_sec ?? 0,
    note: e.note ?? undefined,
    version: e.version,
    createdBy: e.created_by ?? undefined,
    updatedBy: e.updated_by ?? undefined,
    pauses: pausesByEvent.get(e.id) ?? [],
  }));
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function isUuid(value: string | null | undefined): value is string {
  return typeof value === 'string' && UUID_RE.test(value);
}

/** Convierte un commandId local no-UUID en un UUID determinista para preservar idempotencia en Postgres. */
export function toStableUuid(raw: string): string {
  if (UUID_RE.test(raw)) return raw;
  let h1 = 0x811c9dc5;
  let h2 = 0x811c9dc5 ^ 0x9e3779b9;
  let h3 = 0x811c9dc5 ^ 0x85ebca6b;
  let h4 = 0x811c9dc5 ^ 0xc2b2ae35;
  for (let i = 0; i < raw.length; i += 1) {
    const c = raw.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193);
    h2 = Math.imul(h2 ^ (c + i), 0x01000193);
    h3 = Math.imul(h3 ^ (c ^ 0x5a), 0x01000193);
    h4 = Math.imul(h4 ^ ((c << 1) + i), 0x01000193);
  }
  const hex = [h1, h2, h3, h4]
    .map((n) => (n >>> 0).toString(16).padStart(8, '0'))
    .join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

export async function applySyncCommandRpc(
  client: SupabaseClient,
  cmd: SyncCommand,
  timezone = 'Europe/Madrid'
): Promise<RemoteApplyEventResult> {
  let action: string;
  let kind: string | null = null;
  const atIso = cmd.atIso ?? cmd.eventDraft?.startedAt ?? null;
  const endedAt = cmd.eventDraft?.endedAt ?? null;
  const localDate = cmd.localDate ?? cmd.eventDraft?.localDate ?? null;

  switch (cmd.action) {
    case 'start_nap':
      action = 'start';
      break;
    case 'pause_nap':
      action = 'pause';
      break;
    case 'resume_nap':
      action = 'resume';
      break;
    case 'finish_nap':
    case 'resolve_conflict':
      action = 'finish';
      break;
    case 'record_wake':
      action = 'instant';
      kind = 'WOKE_UP';
      break;
    case 'record_instant':
      action = 'instant';
      kind = cmd.instantKind ?? 'BED_TIME';
      break;
    case 'delete_event':
      action = 'delete';
      break;
    case 'upsert_event':
      action = 'upsert';
      kind = cmd.eventDraft?.kind ?? null;
      break;
    default:
      return {
        status: 'INVALID_INTERVAL',
        error: `Acción no soportada: ${cmd.action}`,
      };
  }

  const pausesPayload =
    cmd.action === 'upsert_event' && cmd.eventDraft?.pauses
      ? cmd.eventDraft.pauses.map((p) => ({
          started_at: p.startedAt,
          ended_at: p.endedAt,
        }))
      : null;

  const { data, error } = await client.rpc('apply_event', {
    p_command_id: toStableUuid(cmd.commandId),
    p_payload_hash: cmd.payloadHash,
    p_child_id: cmd.childId,
    p_action: action,
    p_at: atIso,
    p_local_date: localDate,
    p_timezone: timezone,
    p_offset_minutes: 60,
    p_kind: kind,
    p_event_id: isUuid(cmd.eventId ?? cmd.eventDraft?.id)
      ? (cmd.eventId ?? cmd.eventDraft?.id)!
      : null,
    p_expected_version: cmd.expectedVersion ?? null,
    p_ended_at: endedAt,
    p_note: cmd.eventDraft?.note ?? null,
    p_pauses: pausesPayload,
  });

  if (error) {
    throw new Error(error.message);
  }
  return data as RemoteApplyEventResult;
}

export async function commitImportRpc(
  client: SupabaseClient,
  params: {
    childId: string;
    fingerprint: string;
    events: SleepEvent[];
  }
): Promise<{ status: string; accepted: number; duplicates: number; rejected: number }> {
  const rows = params.events.map((e) => ({
    kind: e.kind,
    started_at: e.startedAt,
    ended_at: e.endedAt ?? e.startedAt,
    local_date: e.localDate,
    timezone: e.timezone,
    offset_minutes: 60,
    source_key: e.sourceKey ?? `manual:${e.kind}:${e.startedAt}`,
    imported_pause_sec: e.importedPauseSec ?? 0,
  }));

  const { data, error } = await client.rpc('commit_import', {
    p_child_id: params.childId,
    p_fingerprint: params.fingerprint,
    p_rows: rows,
  });
  if (error) throw new Error(error.message);
  return data as { status: string; accepted: number; duplicates: number; rejected: number };
}

export async function publishForecastRpc(
  client: SupabaseClient,
  params: {
    childId: string;
    revision: number;
    forecast: Forecast;
  }
): Promise<{ status: string; forecast_id?: string }> {
  // Initial age-based estimates must not schedule predictive push reminders.
  if (params.forecast.initialWindow) return { status: 'SKIPPED_INITIAL_WINDOW' };
  if (!params.forecast.anchorEventId) {
    return { status: 'SKIPPED_NO_ANCHOR' };
  }
  const { data, error } = await client.rpc('publish_forecast', {
    p_child_id: params.childId,
    p_anchor_id: params.forecast.anchorEventId,
    p_revision: params.revision,
    p_model_version: params.forecast.modelVersion ?? 'v0.2-fase5',
    p_predicted_kind: params.forecast.predictedKind,
    p_target_at: params.forecast.targetAt,
    p_gap_minutes: params.forecast.gapMinutes ?? null,
    p_neighbor_count: params.forecast.neighborCount ?? null,
    p_probability_bedtime: params.forecast.probabilityBedtime ?? null,
    p_uncertain: Boolean(params.forecast.alternativeKind),
    p_alternative_kind: params.forecast.alternativeKind ?? null,
    p_alternative_target_at: params.forecast.alternativeTargetAt ?? null,
    p_alternative_gap_minutes: params.forecast.alternativeGapMinutes ?? null,
    p_reason_code: 'similares',
  });
  if (error) throw new Error(error.message);
  return data as { status: string; forecast_id?: string };
}

export function subscribeHouseholdRealtime(
  client: SupabaseClient,
  householdId: string,
  onChange: () => void,
  onStatus?: (connected: boolean) => void
): () => void {
  const channel: RealtimeChannel = client
    .channel(`siestica-household-${householdId}`)
    .on(
      'postgres_changes',
      { event: '*', schema: 'public', table: 'children', filter: `household_id=eq.${householdId}` },
      () => onChange()
    )
    .on('postgres_changes', { event: '*', schema: 'public', table: 'events' }, () => onChange())
    .on('postgres_changes', { event: '*', schema: 'public', table: 'pauses' }, () => onChange())
    .on('postgres_changes', { event: '*', schema: 'public', table: 'forecasts' }, () => onChange())
    .subscribe(status => onStatus?.(status === "SUBSCRIBED"));

  return () => {
    void client.removeChannel(channel);
  };
}

export async function registerDeviceRpc(
  client: SupabaseClient,
  params: { endpoint: string; p256dh: string; authSecret: string }
): Promise<{ deviceId: string; enabled: boolean }> {
  const { data, error } = await client.rpc('register_device', {
    p_endpoint: params.endpoint,
    p_p256dh: params.p256dh,
    p_auth_secret: params.authSecret,
  });
  if (error) throw new Error(error.message);
  const res = data as { device_id: string; enabled: boolean };
  return { deviceId: res.device_id, enabled: res.enabled };
}

export async function unregisterDeviceRpc(
  client: SupabaseClient,
  endpoint: string
): Promise<void> {
  const { error } = await client.rpc('unregister_device', {
    p_endpoint: endpoint,
  });
  if (error) throw new Error(error.message);
}

export async function setRemindersRpc(
  client: SupabaseClient,
  params: {
    deviceId: string;
    childId: string;
    enabled: boolean;
    leadMin: number;
    lateMin: number;
    showName: boolean;
  }
): Promise<void> {
  const { error } = await client.rpc('set_reminders', {
    p_device_id: params.deviceId,
    p_child_id: params.childId,
    p_enabled: params.enabled,
    p_lead_min: params.leadMin,
    p_late_min: params.lateMin,
    p_show_name: params.showName,
  });
  if (error) throw new Error(error.message);
}
