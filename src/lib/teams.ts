// The organization's team list (EIPICO's sales teams), offered as a
// multi-select on the event form. Stored in public.org_teams
// (supabase/migrations/010_org_teams.sql) so it can change without an app update.
// An event keeps its teams as one text value: "Eagles 1, Falcons".

import { useQuery } from '@tanstack/react-query';
import { useCalendar } from './calendar-context';
import { supabase } from './supabase';

export interface OrgTeam {
  name: string;
  /** The department the team belongs to (e.g. Falcon 1 and Falcon 2 -> Falcons). */
  group_id: string | null;
}

export function useOrgTeams(): OrgTeam[] {
  const { userId, profile } = useCalendar();
  const query = useQuery<OrgTeam[]>({
    queryKey: ['org-teams', 2, profile?.org_id ?? 'none'],
    enabled: !!userId && !!profile?.is_active,
    queryFn: async () => {
      const { data, error } = await supabase
        .from('org_teams')
        .select('*')
        .eq('is_active', true)
        .order('sort_order', { ascending: true })
        .order('name', { ascending: true });
      if (error) return [];
      return (data ?? []).map((row: { name: string; group_id?: string | null }) => ({ name: row.name, group_id: row.group_id ?? null }));
    },
    staleTime: 5 * 60_000,
  });
  return query.data ?? [];
}

/** "Eagles 1, Falcons" -> ['Eagles 1', 'Falcons'] */
export function splitTeams(value: string | null | undefined): string[] {
  return (value ?? '')
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean);
}
