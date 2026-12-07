import AsyncStorage from '@react-native-async-storage/async-storage';
import type { Session } from '@supabase/supabase-js';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type PropsWithChildren,
} from 'react';
import { Platform } from 'react-native';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { PresenceProvider } from './presence';
import { callAdmin, supabase } from './supabase';
import { disableWebPush } from './web-push';
import { APP_NAME, APP_TAGLINE } from './supabase-config';
import { t } from '@/lib/i18n';

export type Role = 'super_admin' | 'group_admin' | 'user';

export interface CalendarGroup {
  id: string;
  name: string;
  color: string;
  sort_order: number;
  /** Set for a sub-group: the department it belongs to. Empty for a department. */
  parent_id?: string | null;
  /** The directorate (tree) the department belongs to; sub-groups follow their department. */
  directorate_id?: string | null;
}

/** A directorate: a separate tree of departments with its own super admin(s). */
export interface Directorate {
  id: string;
  name: string;
  sort_order: number;
}

export interface CalendarPerson {
  id: string;
  org_id: string;
  full_name: string;
  email: string;
  initials?: string | null;
  title?: string | null;
  role: Role;
  group_id: string | null;
  is_active: boolean;
  /** For a super admin: the directorate they are limited to (empty = the whole company). */
  directorate_id?: string | null;
}

export interface CalendarProfile extends CalendarPerson {
  must_change_password: boolean;
}

export interface CalendarEvent {
  id: string;
  title: string;
  date: string;
  /** Last day (inclusive) of an event that lasts several days; empty for one day. */
  end_date?: string | null;
  /** People (besides the creator and those engaged) an 'Only me' event is shown to. */
  viewer_ids?: string[];
  notes?: string | null;
  group_id: string;
  /** With team visibility: the one team the event is shared with (empty = its own team). */
  shared_group_id?: string | null;
  created_by: string;
  /** The first assignee (kept for older app versions); use `assignees`. */
  assigned_to?: string | null;
  /** Everyone the event is assigned to. */
  assignees?: string[] | null;
  /** With team visibility: the departments / sub-groups it is shared with (empty = its own team). */
  shared_group_ids?: string[] | null;
  location?: string | null;
  team?: string | null;
  topic?: string | null;
  visibility: 'private' | 'group' | 'company';
  status: 'pending' | 'approved' | 'rejected';
  rejection_note?: string | null;
  color?: string | null;
  time_start?: string | null;
  time_end?: string | null;
  created_at?: string | null;
}

export interface OrgSummary {
  id: string;
  name: string;
  logo_url: string | null;
  plan: 'free' | 'pro';
  pro_active: boolean;
  plan_expires_at: string | null;
  user_limit: number;
  active_users: number;
  is_platform_admin: boolean;
}

export interface EventDraft {
  title: string;
  date: string;
  /** Last day of a several-day event ('' = one day). */
  end_date: string;
  notes: string;
  group_id: string;
  visibility: 'private' | 'group' | 'company';
  /** With visibility 'group': the departments / sub-groups it is shared with; empty means its own team. */
  shared_group_ids: string[];
  color: string;
  time_start: string;
  time_end: string;
  /** Everyone the event is assigned to. */
  assignees: string[];
  location: string;
  team: string;
  topic: string;
  /** Form state only: "Specific departments or sub-groups" is chosen (even before any is picked). */
  share_specific?: boolean;
  /** People the event is shown to (visibility 'Specific people'). */
  viewer_ids: string[];
  /** Form only: 'Specific people' was chosen. */
  share_people?: boolean;
}

/** The last day of an event (its date for a one-day event). */
export function lastDayOf(event: Pick<CalendarEvent, 'date' | 'end_date'>): string {
  return event.end_date && event.end_date > event.date ? event.end_date : event.date;
}

/** Does the event take place on day `key` ('YYYY-MM-DD')? */
export function occursOn(event: Pick<CalendarEvent, 'date' | 'end_date'>, key: string): boolean {
  return key >= event.date && key <= lastDayOf(event);
}

/** Does the event touch the period from `from` to `to` (inclusive)? */
export function overlaps(event: Pick<CalendarEvent, 'date' | 'end_date'>, from: string, to: string): boolean {
  return event.date <= to && lastDayOf(event) >= from;
}

/** Everyone an event is assigned to (older events only have assigned_to). */
/** What an event is called: its topic (the name field was folded into it), else its old title. */
export function eventName(event: Pick<CalendarEvent, 'topic' | 'title'>): string {
  return event.topic?.trim() || event.title;
}

export function assigneesOf(event: Pick<CalendarEvent, 'assignees' | 'assigned_to'>): string[] {
  if (event.assignees && event.assignees.length) return event.assignees;
  return event.assigned_to ? [event.assigned_to] : [];
}

/** The departments / sub-groups a team-visible event reaches. */
export function audienceGroupsOf(event: Pick<CalendarEvent, 'shared_group_ids' | 'shared_group_id' | 'group_id'>): string[] {
  if (event.shared_group_ids && event.shared_group_ids.length) return event.shared_group_ids;
  return [event.shared_group_id || event.group_id];
}

export interface LogoUpload {
  base64: string;
  mime: string;
}

export interface RegisterInput {
  org_name: string;
  full_name: string;
  email: string;
  password: string;
  logo?: LogoUpload | null;
}

interface CalendarData {
  directorates: Directorate[];
  groups: CalendarGroup[];
  people: CalendarPerson[];
  events: CalendarEvent[];
}

interface CalendarContextValue {
  session: Session | null;
  userId: string | null;
  email: string | null;
  profile: CalendarProfile | null;
  org: OrgSummary | null;
  directorates: Directorate[];
  groups: CalendarGroup[];
  people: CalendarPerson[];
  events: CalendarEvent[];
  authLoading: boolean;
  profileLoading: boolean;
  dataLoading: boolean;
  profileError: Error | null;
  dataError: Error | null;
  approvalsOn: boolean;
  signIn: (email: string, password: string) => Promise<void>;
  registerOrg: (input: RegisterInput) => Promise<{ logoFailed: boolean }>;
  signOut: () => Promise<void>;
  refresh: () => Promise<void>;
  saveEvent: (id: string | null, draft: EventDraft) => Promise<'approved' | 'pending'>;
  deleteEvent: (id: string) => Promise<void>;
  reviewEvent: (id: string, approved: boolean, reason?: string) => Promise<void>;
  changePassword: (password: string) => Promise<void>;
}

const CalendarContext = createContext<CalendarContextValue | null>(null);

const dataKey = (userId: string) => ['calendar-data', userId] as const;
const profileKey = (userId: string) => ['calendar-profile', userId] as const;
const orgKey = (userId: string) => ['calendar-org', userId] as const;

export function isSuperAdmin(profile: CalendarProfile | null): boolean {
  return profile?.role === 'super_admin';
}

/** A super admin over the team's directorate, the team's manager, or the manager of the team's department. */
export function canManageGroup(profile: CalendarProfile | null, groupId: string, groups: CalendarGroup[] = []): boolean {
  if (isSuperAdmin(profile)) {
    if (!profile?.directorate_id) return true;
    return groups.find((group) => group.id === groupId)?.directorate_id === profile.directorate_id;
  }
  if (profile?.role !== 'group_admin' || !profile.group_id) return false;
  if (profile.group_id === groupId) return true;
  return groups.find((group) => group.id === groupId)?.parent_id === profile.group_id;
}

export function canEditEvent(
  profile: CalendarProfile | null,
  userId: string | null,
  event: CalendarEvent,
  groups: CalendarGroup[] = [],
): boolean {
  return event.created_by === userId || canManageGroup(profile, event.group_id, groups);
}

/**
 * "Department manager" / "Sub-group manager" when the person's team is known
 * (`group`), otherwise "Team manager".
 */
export function roleLabel(role: Role | undefined, group?: Pick<CalendarGroup, 'parent_id'> | null): string {
  if (role === 'super_admin') return t('Super admin');
  if (role === 'group_admin') {
    if (!group) return t('Team manager');
    return group.parent_id ? t('Sub-group manager') : t('Department manager');
  }
  return t('Member');
}

export function initialsFor(name?: string | null, fallback = '?'): string {
  return (
    name
      ?.trim()
      .split(/\s+/)
      .map((part) => part[0])
      .slice(0, 2)
      .join('')
      .toUpperCase() || fallback
  );
}

function friendlyError(error: { message?: string; code?: string } | null): Error {
  const message = error?.message ?? '';
  if (/violates row-level security|permission denied|42501/i.test(message + (error?.code ?? ''))) {
    return new Error(t('You do not have permission to do that.'));
  }
  if (/ASSIGNEES:/.test(message)) return new Error(t('Everyone assigned must belong to this organization.'));
  if (/END_DATE:/.test(message)) return new Error(t('An event can last at most one year.'));
  if (/VIEWERS:/.test(message)) return new Error(message.replace(/^.*VIEWERS:\s*/, ''));
  if (/viewer_ids/.test(message)) return new Error(t('Sharing with specific people is not switched on yet. Ask your calendar admin.'));
  if (/end_date/.test(message)) return new Error(t('Events lasting several days are not switched on yet. Ask your calendar admin.'));
  if (/SHARED_GROUPS:/.test(message)) return new Error(t('Choose departments or sub-groups from this organization.'));
  if (/foreign key/i.test(message)) {
    return new Error(t('That item is linked to something that no longer exists. Refresh and try again.'));
  }
  if (/fetch|network/i.test(message)) {
    return new Error(t('Could not reach the server. Check your connection and try again.'));
  }
  return new Error(message || t('Something went wrong. Try again.'));
}

export function CalendarProvider({ children }: PropsWithChildren) {
  const queryClient = useQueryClient();
  const [session, setSession] = useState<Session | null>(null);
  const [authLoading, setAuthLoading] = useState<boolean>(true);
  const userId = session?.user.id ?? null;

  useEffect(() => {
    let mounted = true;
    const { data } = supabase.auth.onAuthStateChange((_event, nextSession) => {
      if (!mounted) return;
      setSession(nextSession);
      setAuthLoading(false);
    });
    supabase.auth
      .getSession()
      .then(({ data: result }) => {
        if (!mounted) return;
        setSession(result.session);
        setAuthLoading(false);
      })
      .catch(() => {
        if (mounted) setAuthLoading(false);
      });
    return () => {
      mounted = false;
      data.subscription.unsubscribe();
    };
  }, []);

  const profileQuery = useQuery<CalendarProfile | null>({
    queryKey: userId ? profileKey(userId) : ['calendar-profile', 'signed-out'],
    enabled: !!userId,
    queryFn: async () => {
      const { data, error } = await supabase
        .from('user_profiles')
        .select('*')
        .eq('id', userId!)
        .maybeSingle();
      if (error) throw friendlyError(error);
      return (data as CalendarProfile | null) ?? null;
    },
    staleTime: 30_000,
  });
  const profile = profileQuery.data ?? null;
  const active = !!profile && profile.is_active;

  const orgQuery = useQuery<OrgSummary | null>({
    queryKey: userId ? orgKey(userId) : ['calendar-org', 'signed-out'],
    enabled: active,
    queryFn: async () => {
      const { data, error } = await supabase.rpc('my_org_summary');
      if (error) throw friendlyError(error);
      return (data as OrgSummary | null) ?? null;
    },
    staleTime: 60_000,
  });
  const org = orgQuery.data ?? null;

  const dataQuery = useQuery<CalendarData>({
    queryKey: userId ? dataKey(userId) : ['calendar-data', 'signed-out'],
    enabled: active,
    queryFn: async () => {
      const [directorates, groups, people, events] = await Promise.all([
        supabase.from('directorates').select('id,name,sort_order').order('sort_order').order('name'),
        supabase.from('groups').select('*').order('sort_order').order('name'),
        supabase.from('user_profiles').select('*').order('full_name'),
        supabase.from('assignments').select('*').order('date'),
      ]);
      if (groups.error) throw friendlyError(groups.error);
      if (people.error) throw friendlyError(people.error);
      if (events.error) throw friendlyError(events.error);
      return {
        // (a missing directorates table just means one tree)
        directorates: directorates.error ? [] : ((directorates.data ?? []) as Directorate[]),
        groups: (groups.data ?? []) as CalendarGroup[],
        people: (people.data ?? []) as CalendarPerson[],
        events: (events.data ?? []) as CalendarEvent[],
      };
    },
    staleTime: 30_000,
  });

  // Live updates. The database only sends rows this person may see, and
  // the org filter keeps the subscription to their own company.
  const orgId = profile?.org_id ?? null;
  useEffect(() => {
    if (!userId || !orgId || !active) return;
    const refreshData = () => void queryClient.invalidateQueries({ queryKey: dataKey(userId) });
    const channel = supabase
      .channel(`org-${orgId}-${userId}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'assignments', filter: `org_id=eq.${orgId}` }, refreshData)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'groups', filter: `org_id=eq.${orgId}` }, refreshData)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'user_profiles', filter: `org_id=eq.${orgId}` }, () => {
        refreshData();
        void queryClient.invalidateQueries({ queryKey: profileKey(userId) });
        void queryClient.invalidateQueries({ queryKey: orgKey(userId) });
      })
      .subscribe();
    return () => {
      void supabase.removeChannel(channel);
    };
  }, [active, orgId, queryClient, userId]);

  // Show the company's name in the browser tab.
  useEffect(() => {
    if (Platform.OS === 'web' && typeof document !== 'undefined') {
      document.title = org?.name ? `${org.name} · ${t('Calendar')}` : `${APP_NAME}: ${t(APP_TAGLINE)}`;
    }
  }, [org?.name]);

  const signIn = useCallback(async (email: string, password: string) => {
    const { error } = await supabase.auth.signInWithPassword({
      email: email.trim().toLowerCase(),
      password,
    });
    if (error) {
      if (/invalid login|invalid credentials/i.test(error.message)) {
        throw new Error(t('That email and password do not match.'));
      }
      if (/banned/i.test(error.message)) {
        throw new Error(t('This account has been deactivated. Contact your calendar admin.'));
      }
      throw friendlyError(error);
    }
  }, []);

  const registerOrg = useCallback(
    async (input: RegisterInput) => {
      const result = await callAdmin<{ ok: true; logo_failed?: boolean }>('register_org', {
        ...input,
        email: input.email.trim().toLowerCase(),
      });
      await signIn(input.email, input.password);
      return { logoFailed: !!result.logo_failed };
    },
    [signIn],
  );

  const signOut = useCallback(async () => {
    await disableWebPush();
    await supabase.auth.signOut();
    queryClient.clear();
  }, [queryClient]);

  const refresh = useCallback(async () => {
    if (!userId) return;
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: profileKey(userId) }),
      queryClient.invalidateQueries({ queryKey: orgKey(userId) }),
      queryClient.invalidateQueries({ queryKey: dataKey(userId) }),
    ]);
  }, [queryClient, userId]);

  // EIPICO: every event is published at once, with no admin approval.
  const approvalsOn = false;

  const saveEvent = useCallback(
    async (id: string | null, draft: EventDraft) => {
      if (!userId || !profile) throw new Error(t('Sign in again to continue.'));
      const payload = {
        title: draft.title.trim(),
        date: draft.date,
        notes: draft.notes.trim() || null,
        group_id: draft.group_id,
        visibility: draft.visibility,
        shared_group_ids: draft.visibility === 'group' ? draft.shared_group_ids : [],
        // only sent when used (or to clear an earlier list)
        ...(draft.visibility === 'private' && draft.viewer_ids.length
          ? { viewer_ids: draft.viewer_ids }
          : id && queryClient.getQueryData<CalendarData>(dataKey(userId))?.events.find((e) => e.id === id)?.viewer_ids?.length
            ? { viewer_ids: [] }
            : {}),
        color: draft.color,
        time_start: draft.time_start.trim() || null,
        time_end: draft.time_end.trim() || null,
        assignees: draft.assignees,
        location: draft.location.trim() || null,
        team: draft.team.trim() || null,
        topic: draft.topic.trim() || null,
        // only sent for several days, or to clear an earlier end date
        ...(draft.end_date && draft.end_date > draft.date
          ? { end_date: draft.end_date }
          : id && queryClient.getQueryData<CalendarData>(dataKey(userId))?.events.find((e) => e.id === id)?.end_date
            ? { end_date: null }
            : {}),
      };
      const result = id
        ? await supabase.from('assignments').update(payload).eq('id', id).select('status').single()
        : await supabase
            .from('assignments')
            .insert({ ...payload, created_by: userId })
            .select('status')
            .single();
      if (result.error) throw friendlyError(result.error);
      await queryClient.invalidateQueries({ queryKey: dataKey(userId) });
      return (result.data?.status === 'pending' ? 'pending' : 'approved') as 'approved' | 'pending';
    },
    [profile, queryClient, userId],
  );

  const deleteEvent = useCallback(
    async (id: string) => {
      if (!userId) throw new Error(t('Sign in again to continue.'));
      const { error } = await supabase.from('assignments').delete().eq('id', id);
      if (error) throw friendlyError(error);
      await queryClient.invalidateQueries({ queryKey: dataKey(userId) });
    },
    [queryClient, userId],
  );

  const reviewEvent = useCallback(
    async (id: string, approved: boolean, reason = '') => {
      if (!userId) throw new Error(t('Sign in again to continue.'));
      const patch = approved
        ? { status: 'approved', rejection_note: null }
        : { status: 'rejected', rejection_note: reason.trim() };
      const { error } = await supabase.from('assignments').update(patch).eq('id', id);
      if (error) throw friendlyError(error);
      await queryClient.invalidateQueries({ queryKey: dataKey(userId) });
    },
    [queryClient, userId],
  );

  const changePassword = useCallback(
    async (password: string) => {
      if (!userId) throw new Error(t('Sign in again to continue.'));
      const { error: authError } = await supabase.auth.updateUser({ password });
      if (authError) throw friendlyError(authError);
      const { error: profileError } = await supabase
        .from('user_profiles')
        .update({ must_change_password: false })
        .eq('id', userId);
      if (profileError) {
        throw new Error(t('Your password changed, but your account could not be updated. Try again.'));
      }
      await queryClient.invalidateQueries({ queryKey: profileKey(userId) });
    },
    [queryClient, userId],
  );

  const value = useMemo<CalendarContextValue>(
    () => ({
      session,
      userId,
      email: session?.user.email ?? null,
      profile,
      org,
      directorates: dataQuery.data?.directorates ?? [],
      groups: dataQuery.data?.groups ?? [],
      people: dataQuery.data?.people ?? [],
      events: dataQuery.data?.events ?? [],
      authLoading,
      profileLoading: !!userId && (profileQuery.isLoading || (active && orgQuery.isLoading)),
      dataLoading: active && dataQuery.isLoading,
      profileError: (profileQuery.error as Error | null) ?? (orgQuery.error as Error | null) ?? null,
      dataError: (dataQuery.error as Error | null) ?? null,
      approvalsOn,
      signIn,
      registerOrg,
      signOut,
      refresh,
      saveEvent,
      deleteEvent,
      reviewEvent,
      changePassword,
    }),
    [
      active,
      approvalsOn,
      authLoading,
      changePassword,
      dataQuery.data,
      dataQuery.error,
      dataQuery.isLoading,
      deleteEvent,
      org,
      orgQuery.error,
      orgQuery.isLoading,
      profile,
      profileQuery.error,
      profileQuery.isLoading,
      refresh,
      registerOrg,
      reviewEvent,
      saveEvent,
      session,
      signIn,
      signOut,
      userId,
    ],
  );

  return (
    <CalendarContext.Provider value={value}>
      <PresenceProvider userId={userId} active={active}>
        {children}
      </PresenceProvider>
    </CalendarContext.Provider>
  );
}

export function useCalendar(): CalendarContextValue {
  const context = useContext(CalendarContext);
  if (!context) throw new Error('useCalendar must be used inside CalendarProvider.');
  return context;
}

const REMEMBER_KEY = 'org-calendar.remembered-email';

export async function getRememberedEmail(): Promise<string> {
  return (await AsyncStorage.getItem(REMEMBER_KEY)) ?? '';
}

export async function rememberEmail(email: string | null): Promise<void> {
  if (email) await AsyncStorage.setItem(REMEMBER_KEY, email);
  else await AsyncStorage.removeItem(REMEMBER_KEY);
}
