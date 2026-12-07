import { Feather } from '@expo/vector-icons';
import * as Haptics from 'expo-haptics';
import { useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Keyboard,
  Modal,
  Platform,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  useWindowDimensions,
  View,
} from 'react-native';
import { router, type Href } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { BrandMark } from '@/components/BrandMark';
import { DesktopCalendar } from '@/components/DesktopCalendar';
import { NotificationsBell } from '@/components/NotificationsBell';
import { KeyboardAwareScrollViewCompat } from '@/components/KeyboardAwareScrollViewCompat';
import { TimeField, TimePanel, oneHourLater } from '@/components/TimePicker';
import { TeamMemberList, memberCountLabel } from '@/components/TeamMembers';
import { departmentOf, departmentsOf, findGroup, groupPath, inTree, managedGroupIds, manages, membersOf, orderedGroups } from '@/lib/departments';
import { useColors } from '@/hooks/useColors';
import {
  canEditEvent,
  canManageGroup,
  initialsFor,
  isSuperAdmin,
  useCalendar,
  type CalendarEvent,
  type CalendarGroup,
  type CalendarPerson,
  type EventDraft,
  assigneesOf,
  audienceGroupsOf,
  eventName,
  lastDayOf,
  occursOn,
  overlaps,
} from '@/lib/calendar-context';
import { splitTeams, useOrgTeams, type OrgTeam } from '@/lib/teams';
import { addDaysKey, dateTitle, daysBetween, displayTime, localDateString, monthTitle, monthWeeks, parseLocalDate, shortDateTitle, shortRangeTitle, shortStampLabel, stampLabel, weekdayLabels } from '@/lib/calendar-date';
import { eventPalette } from '@/constants/colors';
import { arrowForward, backIcon, dateLocale, forwardIcon, t, tn } from '@/lib/i18n';

type CalendarView = 'month' | 'schedule';

const emptyDraft = (date: string, groupId: string, color: string): EventDraft => ({
  title: '',
  date,
  end_date: '',
  viewer_ids: [],
  notes: '',
  group_id: groupId,
  visibility: 'private',
  shared_group_ids: [],
  color,
  time_start: '',
  time_end: '',
  assignees: [],
  location: '',
  team: '',
  topic: '',
});

export default function CalendarScreen() {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const {
    userId,
    profile,
    org,
    approvalsOn,
    directorates,
    groups,
    people,
    events,
    dataLoading,
    dataError,
    refresh,
    saveEvent,
    deleteEvent,
    reviewEvent,
  } = useCalendar();
  const [cursor, setCursor] = useState<Date>(() => {
    const now = new Date();
    return new Date(now.getFullYear(), now.getMonth(), 1);
  });
  const [selectedDate, setSelectedDate] = useState<string>(() => localDateString());
  const [view, setView] = useState<CalendarView>('schedule'); // phones open on the schedule
  const [groupFilter, setGroupFilter] = useState<string | null>(null);
  const [eventVisible, setEventVisible] = useState<boolean>(false);
  const [targetEvent, setTargetEvent] = useState<CalendarEvent | null>(null);
  const [editMode, setEditMode] = useState<boolean>(false);
  const [assignFor, setAssignFor] = useState<CalendarPerson | null>(null);
  const [draft, setDraft] = useState<EventDraft>(() =>
    emptyDraft(localDateString(), profile?.group_id ?? '', eventPalette[0]),
  );
  const [busy, setBusy] = useState<boolean>(false);
  const [formError, setFormError] = useState<string>('');
  const [notice, setNotice] = useState<string>('');
  const [deleteConfirm, setDeleteConfirm] = useState<boolean>(false);
  const [rejectTarget, setRejectTarget] = useState<CalendarEvent | null>(null);
  const [rejectReason, setRejectReason] = useState<string>('');
  const [rejectBusy, setRejectBusy] = useState<boolean>(false);
  const [rejectError, setRejectError] = useState<string>('');

  const elevated = isSuperAdmin(profile);
  const dates = useMemo(() => monthWeeks(cursor), [cursor]);
  const today = localDateString();
  const visibleEvents = useMemo(
    () =>
      events
        // The database already returns only what this person may see.
        .filter((event) => !groupFilter || inTree(groups, event.group_id, groupFilter))
        .slice()
        .sort(
          (a, b) =>
            a.date.localeCompare(b.date) ||
            (a.time_start ?? '99:99').localeCompare(b.time_start ?? '99:99'),
        ),
    [events, groupFilter, groups],
  );
  const selectedEvents = visibleEvents.filter((event) => occursOn(event, selectedDate));
  const monthFrom = localDateString(new Date(cursor.getFullYear(), cursor.getMonth(), 1));
  const monthTo = localDateString(new Date(cursor.getFullYear(), cursor.getMonth() + 1, 0));
  const monthEvents = visibleEvents.filter((event) => overlaps(event, monthFrom, monthTo));
  const reviewQueue = events.filter(
    (event) =>
      event.status === 'pending' &&
      event.created_by !== userId &&
      canManageGroup(profile, event.group_id, groups),
  );
  // Teams this person can create events for and browse: everything for a super
  // admin, the whole department for a department manager, otherwise their own team.
  const managed = managedGroupIds(profile, groups);
  const isManager = elevated || managed.size > 0;
  const groupOptions = orderedGroups(
    managed.size ? groups.filter((group) => managed.has(group.id)) : groups.filter((group) => group.id === profile?.group_id),
  );
  const canAssign = (person: CalendarPerson) => person.id !== userId && (elevated || manages(profile, groups, person.group_id));

  const changeMonth = (delta: number) => {
    const next = new Date(cursor.getFullYear(), cursor.getMonth() + delta, 1);
    setCursor(next);
    const selected = parseLocalDate(selectedDate);
    if (!selected || selected.getMonth() !== next.getMonth() || selected.getFullYear() !== next.getFullYear()) {
      const firstDay = new Date(next.getFullYear(), next.getMonth(), 1);
      setSelectedDate(localDateString(firstDay));
    }
  };

  const goToToday = () => {
    const now = new Date();
    setCursor(new Date(now.getFullYear(), now.getMonth(), 1));
    setSelectedDate(localDateString(now));
  };

  const selectDay = (date: Date) => {
    void Haptics.selectionAsync();
    setSelectedDate(localDateString(date));
    if (date.getMonth() !== cursor.getMonth() || date.getFullYear() !== cursor.getFullYear()) {
      setCursor(new Date(date.getFullYear(), date.getMonth(), 1));
    }
  };

  const openNewEvent = (assignee?: CalendarPerson) => {
    if (!groupOptions.length) {
      setNotice(
        elevated
          ? t('Create your first department in Admin, then add events.')
          : t('You are not in a department yet. Ask your calendar admin to add you to one.'),
      );
      return;
    }
    const preferred = assignee?.group_id ?? (isManager ? groupFilter : profile?.group_id) ?? profile?.group_id;
    const groupId =
      (preferred && groupOptions.some((group) => group.id === preferred) ? preferred : null) ??
      groupOptions[0]?.id ??
      '';
    setTargetEvent(null);
    setAssignFor(assignee ?? null);
    setDraft({
      ...emptyDraft(selectedDate, groupId, groupColor(groupId)),
      assignees: assignee ? [assignee.id] : [],
    });
    setEditMode(true);
    setFormError('');
    setDeleteConfirm(false);
    setEventVisible(true);
  };

  const openEvent = (event: CalendarEvent) => {
    setTargetEvent(event);
    setDraft({
      title: event.title,
      date: event.date,
      end_date: event.end_date && event.end_date > event.date ? event.end_date : '',
      viewer_ids: event.visibility === 'private' ? event.viewer_ids ?? [] : [],
      share_people: event.visibility === 'private' && !!event.viewer_ids?.length,
      notes: event.notes ?? '',
      group_id: event.group_id,
      visibility: event.visibility ?? 'private',
      shared_group_ids: event.shared_group_ids?.length
        ? event.shared_group_ids
        : event.shared_group_id
          ? [event.shared_group_id]
          : [],
      color: event.color ?? groupColor(event.group_id),
      time_start: event.time_start?.slice(0, 5) ?? '',
      time_end: event.time_end?.slice(0, 5) ?? '',
      assignees: assigneesOf(event),
      location: event.location ?? '',
      team: event.team ?? '',
      topic: eventName(event),
    });
    setEditMode(false);
    setFormError('');
    setDeleteConfirm(false);
    setEventVisible(true);
  };

  const setDraftField = <K extends keyof EventDraft>(key: K, value: EventDraft[K]) => {
    setDraft((current) => ({ ...current, [key]: value }));
  };

  const submitEvent = async () => {
    // The topic is the event's name now (stored as the title too, for older apps).
    const title = draft.topic.trim();
    if (!title) {
      setFormError(t('Add the topic.'));
      return;
    }
    if (!draft.team.trim()) {
      setFormError(t('Add the team.'));
      return;
    }
    if (!draft.location.trim()) {
      setFormError(t('Add the location.'));
      return;
    }
    if (!draft.group_id) {
      setFormError(t('Choose a department or sub-group for this event.'));
      return;
    }
    if (draft.visibility === 'private' && draft.share_people && draft.viewer_ids.length === 0) {
      setFormError(t('Choose at least one person to share with.'));
      return;
    }
    if (draft.visibility === 'group' && draft.share_specific && draft.shared_group_ids.length === 0) {
      setFormError(t('Choose at least one department or sub-group to share with.'));
      return;
    }
    if (!parseLocalDate(draft.date)) {
      setFormError(t('Enter a valid date in YYYY-MM-DD format.'));
      return;
    }
    if (draft.end_date && (!parseLocalDate(draft.end_date) || draft.end_date < draft.date)) {
      setFormError(t('The end date must be on or after the start date.'));
      return;
    }
    const timePattern = /^([01]\d|2[0-3]):[0-5]\d$/;
    if (
      (draft.time_start && !timePattern.test(draft.time_start)) ||
      (draft.time_end && !timePattern.test(draft.time_end))
    ) {
      setFormError(t('Enter times as HH:MM using a 24-hour clock.'));
      return;
    }
    if (draft.time_start && draft.time_end && draft.time_end <= draft.time_start) {
      setFormError(t('The end time has to be after the start time.'));
      return;
    }
    setBusy(true);
    setFormError('');
    try {
      const outcome = await saveEvent(targetEvent?.id ?? null, { ...draft, title });
      setEventVisible(false);
      setTargetEvent(null);
      setNotice(
        outcome === 'pending'
          ? t('Saved. Your team manager will review it before it is published.')
          : targetEvent
            ? t('Event updated.')
            : t('Event added to the calendar.'),
      );
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    } catch (cause) {
      setFormError(cause instanceof Error ? cause.message : t('The event could not be saved.'));
    } finally {
      setBusy(false);
    }
  };

  const confirmDelete = async () => {
    if (!targetEvent) return;
    setBusy(true);
    setFormError('');
    try {
      await deleteEvent(targetEvent.id);
      setEventVisible(false);
      setTargetEvent(null);
      setDeleteConfirm(false);
      setNotice(t('Event deleted.'));
    } catch (cause) {
      setFormError(cause instanceof Error ? cause.message : t('The event could not be deleted.'));
    } finally {
      setBusy(false);
    }
  };

  const approve = async (event: CalendarEvent) => {
    setBusy(true);
    setFormError('');
    try {
      await reviewEvent(event.id, true);
      setNotice(t('Event approved.'));
      if (targetEvent?.id === event.id) setEventVisible(false);
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    } catch (cause) {
      setNotice(cause instanceof Error ? cause.message : t('The event could not be approved.'));
    } finally {
      setBusy(false);
    }
  };

  const openReject = (event: CalendarEvent) => {
    setRejectTarget(event);
    setRejectReason('');
    setRejectError('');
    setEventVisible(false);
  };

  const sendBack = async () => {
    if (!rejectTarget) return;
    if (!rejectReason.trim()) {
      setRejectError(t('Add a short reason before sending this back.'));
      return;
    }
    setRejectBusy(true);
    setRejectError('');
    try {
      await reviewEvent(rejectTarget.id, false, rejectReason);
      setRejectTarget(null);
      setNotice(t('Event sent back to its creator.'));
    } catch (cause) {
      setRejectError(cause instanceof Error ? cause.message : t('The event could not be sent back.'));
    } finally {
      setRejectBusy(false);
    }
  };

  // Teams already used on events, for suggestions in the form
  const orgTeams = useOrgTeams();
  const usedTeams = useMemo(() => {
    const seen = new Map<string, string>();
    for (const event of events) {
      const team = event.team?.trim();
      if (team && !seen.has(team.toLowerCase())) seen.set(team.toLowerCase(), team);
    }
    return [...seen.values()].sort((a, b) => a.localeCompare(b));
  }, [events]);
  // The organization's team list; until one is set up, the teams already used on events.
  const teamSuggestions: OrgTeam[] = orgTeams.length
    ? orgTeams
    : [...new Set(usedTeams.flatMap((team) => splitTeams(team)))].map((name) => ({ name, group_id: null }));
  const eventColor = (event: CalendarEvent) => event.color || groupColor(event.group_id);
  const groupColor = (id: string) =>
    groups.find((group) => group.id === id)?.color || eventPalette[0];
  const groupName = (id: string) => groupPath(groups, id, t('Department'));
  const audienceLabel = (event: CalendarEvent) => {
    if (event.visibility === 'company') return t('Everyone');
    if (event.visibility !== 'group') {
      const viewers = (event.viewer_ids ?? [])
        .map((id) => people.find((person) => person.id === id)?.full_name)
        .filter((name): name is string => !!name);
      return viewers.length ? viewers.join(', ') : t('Only me');
    }
    const targets = audienceGroupsOf(event);
    if (targets.length > 1) return targets.map((id) => groupName(id)).join(', ');
    const target = targets[0];
    const kind = findGroup(groups, target)?.parent_id ? t('Sub-group') : t('Department');
    return `${kind}: ${groupName(target)}`;
  };
  /** Who the event is for: its assignees (all of them), else whoever added it. */
  const personName = (event: CalendarEvent) => {
    const names = assigneesOf(event)
      .map((id) => people.find((person) => person.id === id)?.full_name)
      .filter((name): name is string => !!name);
    if (names.length) return names.join(', ');
    return people.find((person) => person.id === event.created_by)?.full_name || t('Unassigned');
  };
  const creatorName = (event: CalendarEvent) =>
    people.find((person) => person.id === event.created_by)?.full_name || t('Someone');
  const canReview = (event: CalendarEvent) =>
    event.status === 'pending' &&
    event.created_by !== userId &&
    canManageGroup(profile, event.group_id, groups);

  const topInset = Platform.OS === 'web' ? 16 : insets.top;
  const { width: windowWidth } = useWindowDimensions();
  // Computer screens get the full-width layout; phones and tablets keep the stacked one.
  const wide = Platform.OS === 'web' && windowWidth >= 1100;
  const desktopBanner = (
    <>
      {notice ? (
        <Pressable onPress={() => setNotice('')} style={[styles.notice, { backgroundColor: colors.successSurface, borderColor: colors.success }]} accessibilityRole="alert">
          <Feather name="check-circle" size={16} color={colors.success} />
          <Text style={[styles.noticeText, { color: colors.success }]}>{notice}</Text>
          <Feather name="x" size={15} color={colors.success} />
        </Pressable>
      ) : null}
      {dataError ? (
        <View style={[styles.errorBanner, { backgroundColor: colors.warningSurface }]}>
          <Text style={[styles.noticeText, { color: colors.warning }]}>{t('Calendar data could not be loaded.')}</Text>
          <Pressable onPress={() => void refresh()} accessibilityRole="button">
            <Text style={[styles.retryText, { color: colors.primary }]}>{t('Retry')}</Text>
          </Pressable>
        </View>
      ) : null}
      {!dataLoading && !dataError && elevated && groups.length === 0 ? (
        <View style={[styles.errorBanner, { backgroundColor: colors.accent }]}>
          <Feather name="flag" size={15} color={colors.primary} />
          <Text style={[styles.noticeText, { color: colors.foreground }]}>{t('Start by creating your departments, then add the people who work in them.')}</Text>
          <Pressable onPress={() => router.push('/admin' as Href)} accessibilityRole="button">
            <Text style={[styles.retryText, { color: colors.primary }]}>{t('Set up departments')}</Text>
          </Pressable>
        </View>
      ) : null}
      {!dataLoading && !elevated && !profile?.group_id ? (
        <View style={[styles.errorBanner, { backgroundColor: colors.warningSurface }]}>
          <Feather name="info" size={15} color={colors.warning} />
          <Text style={[styles.noticeText, { color: colors.warning }]}>{t('You are not in a department yet, so you can see events but not add them. Ask your calendar admin to add you to one.')}</Text>
        </View>
      ) : null}
    </>
  );

  return (
    <View style={[styles.page, { backgroundColor: colors.background }]}>
      {wide ? (
        <DesktopCalendar
          org={org}
          profile={profile}
          showAdmin={elevated || !!org?.is_platform_admin}
          directorates={directorates}
          groups={groupOptions}
          people={people}
          onAssign={(person) => openNewEvent(person)}
          canAssign={canAssign}
          events={visibleEvents}
          allEvents={events}
          groupFilter={groupFilter}
          setGroupFilter={setGroupFilter}
          cursor={cursor}
          setCursor={setCursor}
          selectedDate={selectedDate}
          setSelectedDate={setSelectedDate}
          reviewQueue={reviewQueue}
          approvalsOn={approvalsOn}
          busy={busy}
          banner={desktopBanner}
          onNewEvent={() => openNewEvent()}
          onOpenEvent={openEvent}
          onApprove={(event) => void approve(event)}
          onSendBack={openReject}
          onBellOpen={(eventId, date) => {
            const event = events.find((e) => e.id === eventId);
            const day = parseLocalDate(event?.date ?? date ?? '');
            if (day) {
              setCursor(new Date(day.getFullYear(), day.getMonth(), 1));
              setSelectedDate(localDateString(day));
            }
            if (event) openEvent(event);
          }}
          eventColor={eventColor}
          groupName={groupName}
          personName={personName}
        />
      ) : (
      <ScrollView
        style={styles.page}
        contentContainerStyle={[
          styles.scrollContent,
          { paddingTop: topInset + 10, paddingBottom: 100 },
        ]}
        refreshControl={
          <RefreshControl
            refreshing={dataLoading}
            onRefresh={() => void refresh()}
            tintColor={colors.primary}
          />
        }
        keyboardShouldPersistTaps="handled"
      >
        <View style={styles.topbar}>
          <View style={styles.brand}>
            <BrandMark name={org?.name} logoUrl={org?.logo_url} size={38} />
            <View style={styles.brandText}>
              <Text numberOfLines={1} style={[styles.brandName, { color: colors.foreground }]}>
                {org?.name ?? t('Calendar')}
              </Text>
              <Text style={[styles.brandCaption, { color: colors.mutedForeground }]}>{t('Calendar').toUpperCase()}</Text>
            </View>
          </View>
          <View style={styles.topActions}>
            <NotificationsBell
              onOpenEvent={(eventId, date) => {
                const event = events.find((e) => e.id === eventId);
                const day = parseLocalDate(event?.date ?? date ?? '');
                if (day) {
                  setCursor(new Date(day.getFullYear(), day.getMonth(), 1));
                  setSelectedDate(localDateString(day));
                }
                if (event) openEvent(event);
              }}
            />
            <Pressable
              testID="new-event"
              onPress={() => openNewEvent()}
              style={({ pressed }) => [
                styles.addButton,
                { backgroundColor: colors.cta, opacity: pressed ? 0.84 : 1 },
              ]}
              accessibilityRole="button"
              accessibilityLabel={t('Add event')}
            >
              <Feather name="plus" size={21} color={colors.ctaForeground} />
            </Pressable>
            <Pressable
              onPress={() => router.push('/(tabs)/profile')}
              style={[styles.profileButton, { backgroundColor: colors.highlight }]}
              accessibilityRole="button"
              accessibilityLabel={t('Open profile')}
            >
              <Text style={[styles.profileInitial, { color: colors.highlightForeground }]}>
                {profile?.initials || initialsFor(profile?.full_name)}
              </Text>
            </Pressable>
          </View>
        </View>

        {notice ? (
          <Pressable
            onPress={() => setNotice('')}
            style={[
              styles.notice,
              { backgroundColor: colors.successSurface, borderColor: colors.success },
            ]}
            accessibilityRole="alert"
          >
            <Feather name="check-circle" size={16} color={colors.success} />
            <Text style={[styles.noticeText, { color: colors.success }]}>{notice}</Text>
            <Feather name="x" size={15} color={colors.success} />
          </Pressable>
        ) : null}

        {dataError ? (
          <View style={[styles.errorBanner, { backgroundColor: colors.warningSurface }]}>
            <Text style={[styles.noticeText, { color: colors.warning }]}>
              {t('Calendar data could not be loaded.')}
            </Text>
            <Pressable onPress={() => void refresh()} accessibilityRole="button">
              <Text style={[styles.retryText, { color: colors.primary }]}>{t('Retry')}</Text>
            </Pressable>
          </View>
        ) : null}

        {reviewQueue.length > 0 ? (
          <View
            style={[
              styles.reviewPanel,
              { backgroundColor: colors.card, borderColor: colors.border },
            ]}
          >
            <View style={styles.reviewHeading}>
              <View style={[styles.reviewIcon, { backgroundColor: colors.warningSurface }]}>
                <Feather name="clock" size={16} color={colors.warning} />
              </View>
              <View style={{ flex: 1 }}>
                <Text style={[styles.sectionTitle, { color: colors.foreground }]}>
                  {t('Needs your review')}
                </Text>
                <Text style={[styles.sectionMeta, { color: colors.mutedForeground }]}>
                  {tn(reviewQueue.length, '{n} event awaiting approval', '{n} events awaiting approval')}
                </Text>
              </View>
              <View style={[styles.countBadge, { backgroundColor: colors.warningSurface }]}>
                <Text style={[styles.countText, { color: colors.warning }]}>
                  {reviewQueue.length}
                </Text>
              </View>
            </View>
            {reviewQueue.slice(0, 3).map((event) => (
              <View
                key={event.id}
                style={[styles.reviewRow, { borderTopColor: colors.border }]}
              >
                <Pressable
                  style={styles.reviewEvent}
                  onPress={() => openEvent(event)}
                  accessibilityRole="button"
                >
                  <View style={[styles.eventDot, { backgroundColor: eventColor(event) }]} />
                  <View style={{ flex: 1 }}>
                    <Text
                      numberOfLines={1}
                      style={[styles.eventTitle, { color: colors.foreground }]}
                    >
                      {eventName(event)}
                    </Text>
                    <Text style={[styles.eventMeta, { color: colors.mutedForeground }]}>
                      {shortDateTitle(event.date)} · {groupName(event.group_id)}
                    </Text>
                  </View>
                </Pressable>
                <View style={styles.reviewActions}>
                  <Pressable
                    onPress={() => void approve(event)}
                    disabled={busy}
                    style={[styles.approveButton, { backgroundColor: colors.primary }]}
                    accessibilityRole="button"
                    accessibilityLabel={t('Approve {title}', { title: event.title })}
                  >
                    <Feather name="check" size={16} color={colors.primaryForeground} />
                  </Pressable>
                  {approvalsOn ? (
                    <Pressable
                      onPress={() => openReject(event)}
                      style={[styles.returnButton, { borderColor: colors.border }]}
                      accessibilityRole="button"
                      accessibilityLabel={t('Send back {title}', { title: event.title })}
                    >
                      <Feather name="corner-up-left" size={15} color={colors.secondaryForeground} />
                    </Pressable>
                  ) : null}
                </View>
              </View>
            ))}
            {reviewQueue.length > 3 ? (
              <Text style={[styles.moreReviews, { color: colors.mutedForeground }]}>
                {t('And {n} more waiting', { n: reviewQueue.length - 3 })}
              </Text>
            ) : null}
          </View>
        ) : null}

        {!dataLoading && !dataError && elevated && groups.length === 0 ? (
          <View style={[styles.setupCard, { backgroundColor: colors.card, borderColor: colors.border }]}>
            <View style={[styles.reviewIcon, { backgroundColor: colors.accent }]}>
              <Feather name="flag" size={16} color={colors.primary} />
            </View>
            <View style={{ flex: 1 }}>
              <Text style={[styles.sectionTitle, { color: colors.foreground }]}>
                {t('Welcome to {name}', { name: org?.name ?? '' })}
              </Text>
              <Text style={[styles.sectionMeta, { color: colors.mutedForeground }]}>
                {t('Start by creating your departments, then add the people who work in them.')}
              </Text>
              <Pressable
                testID="open-admin-setup"
                onPress={() => router.push('/admin' as Href)}
                style={[styles.setupButton, { backgroundColor: colors.primary }]}
                accessibilityRole="button"
              >
                <Text style={[styles.primaryButtonText, { color: colors.primaryForeground }]}>{t('Set up departments')}</Text>
                <Feather name={arrowForward()} size={15} color={colors.primaryForeground} />
              </Pressable>
            </View>
          </View>
        ) : null}

        {!dataLoading && !elevated && !profile?.group_id ? (
          <View style={[styles.errorBanner, { backgroundColor: colors.warningSurface }]}>
            <Feather name="info" size={15} color={colors.warning} />
            <Text style={[styles.noticeText, { color: colors.warning }]}>
              {t('You are not in a department yet, so you can see events but not add them. Ask your calendar admin to add you to one.')}
            </Text>
          </View>
        ) : null}

        <View style={styles.monthHeader}>
          <View style={{ flex: 1 }}>
            <Text style={[styles.monthTitle, { color: colors.foreground }]}>
              {monthTitle(cursor)}
            </Text>
            <Text style={[styles.monthSub, { color: colors.mutedForeground }]}>
              {tn(visibleEvents.length, '{n} event in view', '{n} events in view')}
            </Text>
          </View>
          <Pressable
            onPress={goToToday}
            style={[styles.todayButton, { borderColor: colors.border }]}
            accessibilityRole="button"
          >
            <Text style={[styles.todayText, { color: colors.primary }]}>{t('Today')}</Text>
          </Pressable>
          <Pressable
            onPress={() => changeMonth(-1)}
            style={[styles.arrowButton, { backgroundColor: colors.card, borderColor: colors.border }]}
            accessibilityRole="button"
            accessibilityLabel={t('Previous month')}
          >
            <Feather name={backIcon()} size={19} color={colors.secondaryForeground} />
          </Pressable>
          <Pressable
            onPress={() => changeMonth(1)}
            style={[styles.arrowButton, { backgroundColor: colors.card, borderColor: colors.border }]}
            accessibilityRole="button"
            accessibilityLabel={t('Next month')}
          >
            <Feather name={forwardIcon()} size={19} color={colors.secondaryForeground} />
          </Pressable>
        </View>

        <View
          style={[
            styles.viewSwitcher,
            { backgroundColor: colors.segment, borderColor: colors.segment },
          ]}
        >
          {(['month', 'schedule'] as const).map((mode) => (
            <Pressable
              key={mode}
              testID={`view-${mode}`}
              onPress={() => setView(mode)}
              style={[
                styles.viewOption,
                view === mode && [
                  styles.viewOptionActive,
                  { backgroundColor: colors.segmentActive },
                ],
              ]}
              accessibilityRole="button"
              accessibilityState={{ selected: view === mode }}
            >
              <Feather
                name={mode === 'month' ? 'calendar' : 'list'}
                size={15}
                color={view === mode ? colors.segmentActiveForeground : colors.mutedForeground}
              />
              <Text
                style={[
                  styles.viewOptionText,
                  { color: view === mode ? colors.segmentActiveForeground : colors.secondaryForeground },
                ]}
              >
                {mode === 'month' ? t('Month') : t('Schedule')}
              </Text>
            </Pressable>
          ))}
        </View>

        {isManager ? (
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={styles.groupFilters}
          >
            <FilterChip
              label={t('All departments')}
              selected={groupFilter === null}
              onPress={() => setGroupFilter(null)}
            />
            {groupOptions.map((group) => (
              <FilterChip
                key={group.id}
                label={`${groupName(group.id)} · ${membersOf(people, groups, group.id, true).length}`}
                color={group.color ?? undefined}
                selected={groupFilter === group.id}
                onPress={() => setGroupFilter(groupFilter === group.id ? null : group.id)}
              />
            ))}
          </ScrollView>
        ) : profile?.group_id ? (
          <View style={styles.groupLabel}>
            <View style={[styles.eventDot, { backgroundColor: groupColor(profile.group_id) }]} />
            <Text style={[styles.groupLabelText, { color: colors.secondaryForeground }]}>
              {groupName(profile.group_id)}
            </Text>
          </View>
        ) : null}

        {isManager && groupFilter ? (
          <View style={[styles.membersCard, { backgroundColor: colors.card, borderColor: colors.border }]}>
            <View style={styles.membersHeader}>
              <View style={[styles.eventDot, { backgroundColor: groupColor(groupFilter) }]} />
              <Text numberOfLines={1} style={[styles.membersTitle, { color: colors.foreground }]}>
                {groupName(groupFilter)}
              </Text>
              <Text style={[styles.membersCount, { color: colors.mutedForeground }]}>
                {memberCountLabel(membersOf(people, groups, groupFilter, true).length)}
              </Text>
            </View>
            <TeamMemberList
              members={membersOf(people, groups, groupFilter, true)}
              groups={groups}
              color={groupColor(groupFilter)}
              colors={colors}
              onAssign={(person) => openNewEvent(person)}
              canAssign={canAssign}
            />
          </View>
        ) : null}

        {view === 'month' ? (
          <View
            style={[
              styles.calendarCard,
              { backgroundColor: colors.card, borderColor: colors.border },
            ]}
          >
            <View style={styles.weekdayRow}>
              {weekdayLabels().map((day, index) => (
                <Text
                  key={`${day}-${index}`}
                  style={[styles.weekday, { color: colors.mutedForeground }]}
                >
                  {day}
                </Text>
              ))}
            </View>
            <View style={styles.dayGrid}>
              {dates.map((date) => {
                const dateKey = localDateString(date);
                const inMonth = date.getMonth() === cursor.getMonth();
                const dayEvents = visibleEvents.filter((event) => occursOn(event, dateKey));
                const selected = dateKey === selectedDate;
                const isToday = dateKey === today;
                return (
                  <Pressable
                    key={dateKey}
                    testID={`calendar-day-${dateKey}`}
                    onPress={() => selectDay(date)}
                    style={styles.daySlot}
                    accessibilityRole="button"
                    accessibilityLabel={`${dateTitle(dateKey)}${dayEvents.length ? `, ${tn(dayEvents.length, '{n} event', '{n} events')}` : ''}`}
                    accessibilityState={{ selected }}
                  >
                    <View
                      style={[
                        styles.dayCell,
                        {
                          borderColor: inMonth ? colors.tileBorder : 'transparent',
                          backgroundColor: inMonth ? colors.tile : 'transparent',
                        },
                        selected && !isToday && { borderColor: colors.highlight, backgroundColor: colors.accent, borderWidth: 1.5 },
                        isToday && { borderColor: colors.today, backgroundColor: colors.todaySurface, borderWidth: 1.5 },
                      ]}
                    >
                      <View style={[styles.dayNumber, isToday && { backgroundColor: colors.today }]}>
                        <Text
                          style={[
                            styles.dayNumberText,
                            {
                              color: isToday
                                ? '#FFFFFF'
                                : !inMonth
                                  ? colors.faint
                                  : selected
                                    ? colors.accentForeground
                                    : colors.foreground,
                            },
                          ]}
                        >
                          {date.getDate()}
                        </Text>
                      </View>
                      <View style={styles.dayDots}>
                        {dayEvents.slice(0, 3).map((event) => (
                          <View
                            key={event.id}
                            style={[styles.dayDot, { backgroundColor: eventColor(event) }]}
                          />
                        ))}
                        {dayEvents.length > 3 ? (
                          <Text style={[styles.dayMore, { color: colors.mutedForeground }]}>
                            +{dayEvents.length - 3}
                          </Text>
                        ) : null}
                      </View>
                    </View>
                  </Pressable>
                );
              })}
            </View>
          </View>
        ) : null}

        <View style={styles.agendaHeader}>
          <View>
            {view === 'month' ? (
              <Text style={[styles.dayKicker, { color: colors.todayText }]}>
                {new Intl.DateTimeFormat(dateLocale(), { weekday: 'long' }).format(parseLocalDate(selectedDate) ?? new Date()).toUpperCase()}
              </Text>
            ) : null}
            <Text style={[styles.sectionTitle, { color: colors.foreground }]}>
              {view === 'month' ? dateTitle(selectedDate) : t('This month')}
            </Text>
            <Text style={[styles.sectionMeta, { color: colors.mutedForeground }]}>
              {view === 'month'
                ? tn(selectedEvents.length, '{n} event', '{n} events')
                : tn(monthEvents.length, '{n} event', '{n} events')}
            </Text>
          </View>
          {view === 'month' ? (
            <Pressable
              onPress={() => {
                setView('schedule');
                void Haptics.selectionAsync();
              }}
              style={styles.seeSchedule}
              accessibilityRole="button"
            >
              <Text style={[styles.seeScheduleText, { color: colors.primary }]}>
                {t('Full schedule')}
              </Text>
              <Feather name={arrowForward()} size={15} color={colors.primary} />
            </Pressable>
          ) : null}
        </View>

        {dataLoading && visibleEvents.length === 0 ? (
          <View style={[styles.loadingCard, { backgroundColor: colors.card, borderColor: colors.border }]}>
            <ActivityIndicator color={colors.primary} />
            <Text style={[styles.emptyText, { color: colors.mutedForeground }]}>
              {t('Loading your team calendar…')}
            </Text>
          </View>
        ) : view === 'month' ? (
          selectedEvents.length ? (
            <View style={styles.eventList}>
              {selectedEvents.map((event) => (
                <EventCard
                  key={event.id}
                  event={event}
                  groupName={groupName(event.group_id)}
                  assignedName={personName(event)}
                  groupColor={groupColor(event.group_id)}
                  onPress={() => openEvent(event)}
                />
              ))}
            </View>
          ) : (
            <EmptyDay selectedDate={selectedDate} onAdd={() => openNewEvent()} />
          )
        ) : monthEvents.length ? (
          <View style={styles.eventList}>
            {monthEvents.map((event, index) => {
              const previous = monthEvents[index - 1];
              const showDay = !previous || previous.date !== event.date;
              return (
                <View key={event.id}>
                  {showDay ? (
                    <Text style={[styles.scheduleDate, { color: colors.mutedForeground }]}>
                      {dateTitle(event.date)}
                    </Text>
                  ) : null}
                  <EventCard
                    event={event}
                    groupName={groupName(event.group_id)}
                    assignedName={personName(event)}
                    groupColor={groupColor(event.group_id)}
                    onPress={() => openEvent(event)}
                  />
                </View>
              );
            })}
          </View>
        ) : (
          <EmptyDay selectedDate={selectedDate} onAdd={() => openNewEvent()} />
        )}
      </ScrollView>
      )}

      <Modal
        visible={eventVisible}
        transparent
        animationType="slide"
        onRequestClose={() => setEventVisible(false)}
      >
        <View style={styles.modalRoot}>
          <Pressable
            style={[StyleSheet.absoluteFill, { backgroundColor: 'rgba(4, 14, 24, 0.48)' }]}
            onPress={() => setEventVisible(false)}
            accessibilityLabel={t('Close event')}
          />
          <View
            style={[
              styles.sheet,
              {
                backgroundColor: colors.card,
                borderColor: colors.border,
                paddingBottom: Math.max(insets.bottom, 18),
              },
            ]}
          >
            <KeyboardAwareScrollViewCompat
              style={styles.sheetScroll}
              contentContainerStyle={styles.sheetContent}
              bottomOffset={72}
              keyboardShouldPersistTaps="handled"
            >
              <View style={styles.sheetHandle} />
              <View style={styles.sheetHeader}>
                <View style={{ flex: 1 }}>
                  <Text style={[styles.sheetTitle, { color: colors.foreground }]}>
                    {editMode
                      ? targetEvent
                        ? t('Edit event')
                        : assignFor && draft.assignees.includes(assignFor.id)
                          ? t('Assign a task to {name}', { name: assignFor.full_name })
                          : t('New event')
                      : targetEvent ? eventName(targetEvent) : ''}
                  </Text>
                  {!editMode && targetEvent ? (
                    <Text style={[styles.sheetSubtitle, { color: colors.mutedForeground }]}>
                      {dateTitle(targetEvent.date)}
                    </Text>
                  ) : null}
                </View>
                <Pressable
                  onPress={() => setEventVisible(false)}
                  style={styles.closeButton}
                  accessibilityRole="button"
                  accessibilityLabel={t('Close')}
                >
                  <Feather name="x" size={21} color={colors.secondaryForeground} />
                </Pressable>
              </View>

              {formError ? (
                <View style={[styles.formError, { backgroundColor: colors.warningSurface }]}>
                  <Text style={[styles.formErrorText, { color: colors.warning }]}>{formError}</Text>
                </View>
              ) : null}

              {editMode ? (
                <EventForm
                  draft={draft}
                  setField={setDraftField}
                  groups={groupOptions}
                  shareGroups={groups}
                  // anyone in the company can be assigned (one company across departments and trees)
                  people={people.filter((person) => person.is_active)}
                  teamSuggestions={teamSuggestions}
                  colors={colors}
                  testIDPrefix="event-form"
                />
              ) : targetEvent ? (
                <EventDetails
                  event={targetEvent}
                  groupName={groupName(targetEvent.group_id)}
                  audience={audienceLabel(targetEvent)}
                  groupColor={groupColor(targetEvent.group_id)}
                  assignedName={personName(targetEvent)}
                  addedBy={creatorName(targetEvent)}
                  colors={colors}
                />
              ) : null}

              {deleteConfirm ? (
                <View style={[styles.confirmBox, { backgroundColor: colors.warningSurface }]}>
                  <Text style={[styles.confirmTitle, { color: colors.foreground }]}>
                    {t('Delete this event?')}
                  </Text>
                  <Text style={[styles.confirmCopy, { color: colors.secondaryForeground }]}>
                    {t('This cannot be undone.')}
                  </Text>
                  <View style={styles.modalActions}>
                    <Pressable
                      onPress={() => setDeleteConfirm(false)}
                      style={[styles.secondaryButton, { borderColor: colors.border }]}
                    >
                      <Text style={[styles.secondaryButtonText, { color: colors.secondaryForeground }]}>
                        {t('Keep event')}
                      </Text>
                    </Pressable>
                    <Pressable
                      onPress={() => void confirmDelete()}
                      disabled={busy}
                      style={[styles.dangerButton, { backgroundColor: colors.destructive }]}
                    >
                      {busy ? (
                        <ActivityIndicator color={colors.destructiveForeground} />
                      ) : (
                        <Text style={[styles.primaryButtonText, { color: colors.destructiveForeground }]}>
                          {t('Delete')}
                        </Text>
                      )}
                    </Pressable>
                  </View>
                </View>
              ) : editMode ? (
                <View style={styles.modalActions}>
                  {targetEvent ? (
                    <Pressable
                      onPress={() => setDeleteConfirm(true)}
                      style={[styles.iconDangerButton, { borderColor: colors.border }]}
                      accessibilityRole="button"
                      accessibilityLabel={t('Delete event')}
                    >
                      <Feather name="trash-2" size={18} color={colors.destructive} />
                    </Pressable>
                  ) : null}
                  <Pressable
                    onPress={() => {
                      Keyboard.dismiss();
                      setEventVisible(false);
                    }}
                    style={[styles.secondaryButton, { borderColor: colors.border }]}
                  >
                    <Text style={[styles.secondaryButtonText, { color: colors.secondaryForeground }]}>
                      {t('Cancel')}
                    </Text>
                  </Pressable>
                  <Pressable
                    testID="save-event"
                    onPress={() => void submitEvent()}
                    disabled={busy}
                    style={[styles.primaryAction, { backgroundColor: colors.primary }]}
                  >
                    {busy ? (
                      <ActivityIndicator color={colors.primaryForeground} />
                    ) : (
                      <Text style={[styles.primaryButtonText, { color: colors.primaryForeground }]}>
                        {t('Save event')}
                      </Text>
                    )}
                  </Pressable>
                </View>
              ) : targetEvent ? (
                <View style={styles.modalActions}>
                  {canReview(targetEvent) ? (
                    <>
                      {approvalsOn ? (
                        <Pressable
                          onPress={() => openReject(targetEvent)}
                          style={[styles.secondaryButton, { borderColor: colors.border }]}
                        >
                          <Text style={[styles.secondaryButtonText, { color: colors.secondaryForeground }]}>
                            {t('Send back')}
                          </Text>
                        </Pressable>
                      ) : null}
                      <Pressable
                        onPress={() => void approve(targetEvent)}
                        disabled={busy}
                        style={[styles.primaryAction, { backgroundColor: colors.primary }]}
                      >
                        <Text style={[styles.primaryButtonText, { color: colors.primaryForeground }]}>
                          {t('Approve')}
                        </Text>
                      </Pressable>
                    </>
                  ) : canEditEvent(profile, userId, targetEvent, groups) ? (
                    <>
                      <Pressable
                        onPress={() => setDeleteConfirm(true)}
                        style={[styles.iconDangerButton, { borderColor: colors.border }]}
                        accessibilityRole="button"
                        accessibilityLabel={t('Delete event')}
                      >
                        <Feather name="trash-2" size={18} color={colors.destructive} />
                      </Pressable>
                      <Pressable
                        onPress={() => setEditMode(true)}
                        style={[styles.primaryAction, { backgroundColor: colors.primary }]}
                      >
                        <Text style={[styles.primaryButtonText, { color: colors.primaryForeground }]}>
                          {t('Edit event')}
                        </Text>
                      </Pressable>
                    </>
                  ) : null}
                </View>
              ) : null}
            </KeyboardAwareScrollViewCompat>
          </View>
        </View>
      </Modal>

      <Modal
        visible={!!rejectTarget}
        transparent
        animationType="fade"
        onRequestClose={() => setRejectTarget(null)}
      >
        <View style={styles.rejectRoot}>
          <Pressable
            style={[StyleSheet.absoluteFill, { backgroundColor: 'rgba(4, 14, 24, 0.5)' }]}
            onPress={() => setRejectTarget(null)}
            accessibilityLabel={t('Close send back dialog')}
          />
          <KeyboardAwareScrollViewCompat
            style={styles.rejectScroll}
            contentContainerStyle={styles.rejectScrollContent}
            bottomOffset={20}
            keyboardShouldPersistTaps="handled"
          >
            <View style={[styles.rejectCard, { backgroundColor: colors.card, borderColor: colors.border }]}>
              <Text style={[styles.sheetTitle, { color: colors.foreground }]}>{t('Send event back')}</Text>
              <Text style={[styles.sheetSubtitle, { color: colors.secondaryForeground }]}>
                {t('Add a short reason for {title}.', { title: rejectTarget?.title ?? '' })}
              </Text>
              {rejectError ? (
                <Text style={[styles.formErrorText, { color: colors.destructive }]}>{rejectError}</Text>
              ) : null}
              <TextInput
                testID="send-back-reason"
                value={rejectReason}
                onChangeText={setRejectReason}
                placeholder={t('What needs to change?')}
                placeholderTextColor={colors.mutedForeground}
                multiline
                textAlignVertical="top"
                style={[
                  styles.notesInput,
                  { color: colors.foreground, backgroundColor: colors.card, borderColor: colors.border },
                ]}
              />
              <View style={styles.modalActions}>
                <Pressable
                  onPress={() => setRejectTarget(null)}
                  style={[styles.secondaryButton, { borderColor: colors.border }]}
                >
                  <Text style={[styles.secondaryButtonText, { color: colors.secondaryForeground }]}>
                    {t('Cancel')}
                  </Text>
                </Pressable>
                <Pressable
                  onPress={() => void sendBack()}
                  disabled={rejectBusy}
                  style={[styles.primaryAction, { backgroundColor: colors.primary }]}
                >
                  {rejectBusy ? (
                    <ActivityIndicator color={colors.primaryForeground} />
                  ) : (
                    <Text style={[styles.primaryButtonText, { color: colors.primaryForeground }]}>
                      {t('Send back')}
                    </Text>
                  )}
                </Pressable>
              </View>
            </View>
          </KeyboardAwareScrollViewCompat>
        </View>
      </Modal>
    </View>
  );
}

function FilterChip({
  label,
  selected,
  color,
  onPress,
}: {
  label: string;
  selected: boolean;
  color?: string;
  onPress: () => void;
}) {
  const colors = useColors();
  return (
    <Pressable
      onPress={onPress}
      style={[
        styles.filterChip,
        {
          borderColor: selected ? colors.primary : colors.border,
          backgroundColor: selected ? colors.accent : colors.card,
        },
      ]}
      accessibilityRole="button"
      accessibilityState={{ selected }}
    >
      {color ? <View style={[styles.eventDot, { backgroundColor: color }]} /> : null}
      <Text
        numberOfLines={1}
        style={[
          styles.filterText,
          { color: selected ? colors.primary : colors.secondaryForeground },
        ]}
      >
        {label}
      </Text>
    </Pressable>
  );
}

function EventCard({
  event,
  groupName,
  assignedName,
  groupColor,
  onPress,
}: {
  event: CalendarEvent;
  groupName: string;
  assignedName: string;
  groupColor: string;
  onPress: () => void;
}) {
  const colors = useColors();
  return (
    <Pressable
      onPress={onPress}
      style={({ pressed }) => [
        styles.eventCard,
        {
          backgroundColor: colors.card,
          borderColor: colors.border,
          opacity: pressed ? 0.86 : 1,
        },
      ]}
      accessibilityRole="button"
      accessibilityLabel={`${eventName(event)}, ${displayTime(event.time_start)}, ${groupName}`}
    >
      <View
        style={[
          styles.eventStripe,
          { backgroundColor: event.color || groupColor },
        ]}
      />
      <View style={styles.eventInfo}>
        <View style={styles.eventNameLine}>
          <Text numberOfLines={1} style={[styles.eventTitle, { color: colors.foreground }]}>
            {eventName(event)}
          </Text>
          {event.status === 'pending' ? (
            <StatusPill label={t('Waiting')} kind="warning" />
          ) : event.status === 'rejected' ? (
            <StatusPill label={t('Sent back')} kind="danger" />
          ) : null}
        </View>
        <Text numberOfLines={1} style={[styles.eventMeta, { color: colors.mutedForeground }]}>
          {lastDayOf(event) !== event.date ? `${shortRangeTitle(event.date, event.end_date)} · ` : ''}
          {displayTime(event.time_start)}
          {event.time_end ? ` – ${displayTime(event.time_end)}` : ''} · {groupName}
        </Text>
        {event.team || event.location ? (
          <Text numberOfLines={2} style={[styles.eventMeta, { color: colors.secondaryForeground }]}>
            {event.team ?? ''}
            {event.team && event.location ? ' · ' : ''}
            {event.location ? <Text style={styles.eventPlace}>{event.location}</Text> : null}
          </Text>
        ) : null}
        <Text numberOfLines={2} style={[styles.eventMeta, { color: colors.mutedForeground }]}>
          {assignedName}
        </Text>
        {event.created_at ? (
          <Text numberOfLines={1} style={[styles.eventAdded, { color: colors.mutedForeground }]}>
            {t('Added {when}', { when: shortStampLabel(event.created_at) })}
          </Text>
        ) : null}
      </View>
      <Feather name={forwardIcon()} size={17} color={colors.mutedForeground} />
    </Pressable>
  );
}

function StatusPill({
  label,
  kind,
}: {
  label: string;
  kind: 'warning' | 'danger' | 'success';
}) {
  const colors = useColors();
  const foreground =
    kind === 'warning' ? colors.warning : kind === 'danger' ? colors.destructive : colors.success;
  const background =
    kind === 'warning'
      ? colors.warningSurface
      : kind === 'danger'
        ? colors.accent
        : colors.successSurface;
  return (
    <View style={[styles.statusPill, { backgroundColor: background }]}>
      <Text style={[styles.statusText, { color: foreground }]}>{label}</Text>
    </View>
  );
}

function EmptyDay({
  selectedDate,
  onAdd,
}: {
  selectedDate: string;
  onAdd: () => void;
}) {
  const colors = useColors();
  return (
    <View style={[styles.emptyCard, { backgroundColor: colors.card, borderColor: colors.border }]}>
      <View style={[styles.emptyIcon, { backgroundColor: colors.accent }]}>
        <Feather name="calendar" size={21} color={colors.primary} />
      </View>
      <Text style={[styles.emptyTitle, { color: colors.foreground }]}>{t('Nothing scheduled')}</Text>
      <Text style={[styles.emptyText, { color: colors.mutedForeground }]}>
        {t('Add an event for {date} and it will appear here.', { date: shortDateTitle(selectedDate) })}
      </Text>
      <Pressable onPress={onAdd} style={[styles.emptyAction, { backgroundColor: colors.accent }]}>
        <Feather name="plus" size={16} color={colors.primary} />
        <Text style={[styles.emptyActionText, { color: colors.primary }]}>{t('Add an event')}</Text>
      </Pressable>
    </View>
  );
}

function EventForm({
  draft,
  setField,
  groups,
  shareGroups,
  people,
  teamSuggestions,
  colors,
  testIDPrefix,
}: {
  draft: EventDraft;
  setField: <K extends keyof EventDraft>(key: K, value: EventDraft[K]) => void;
  groups: CalendarGroup[];
  /** Every department and sub-group: any of them can be chosen for "Specific departments or sub-groups". */
  shareGroups: CalendarGroup[];
  people: CalendarPerson[];
  teamSuggestions: OrgTeam[];
  colors: ReturnType<typeof useColors>;
  testIDPrefix: string;
}) {
  const [openTime, setOpenTime] = useState<'start' | 'end' | null>(null);
  const [customEnd, setCustomEnd] = useState(false);
  // Department: filled in (the creator's own); "Change" opens the full list
  const [pickDept, setPickDept] = useState(false);
  const { profile: me } = useCalendar();
  const ownGroupId = me?.group_id ?? null;
  const currentGroup = groups.find((group) => group.id === draft.group_id) ?? null;
  // number of days the event lasts (1 when there is no valid end date)
  const span =
    draft.end_date && parseLocalDate(draft.end_date) && parseLocalDate(draft.date) && draft.end_date > draft.date
      ? daysBetween(draft.date, draft.end_date) + 1
      : 1;
  // Visibility is stored as 'private' | 'group' | 'company'. Team visibility reaches the
  // departments / sub-groups in shared_group_ids, or the event's own team when that is empty:
  //   My sub-group  -> own sub-group (empty list)
  //   My department -> own department (its parent for a sub-group; empty list for a department)
  //   Specific      -> one or more chosen departments / sub-groups
  const owner = findGroup(shareGroups, draft.group_id);
  const ownerIsSub = !!owner?.parent_id;
  const ownDept = departmentOf(shareGroups, draft.group_id);
  type Choice = 'private' | 'sub' | 'dept' | 'specific' | 'people' | 'company';
  const ids = draft.shared_group_ids;
  const visibilityChoice: Choice =
    draft.visibility === 'group'
      ? draft.share_specific
        ? 'specific'
        : ids.length === 0
          ? ownerIsSub ? 'sub' : 'dept'
          : ownerIsSub && ids.length === 1 && ids[0] === ownDept?.id
            ? 'dept'
            : 'specific'
      : draft.visibility === 'company'
        ? 'company'
        : draft.share_people || draft.viewer_ids.length
          ? 'people'
          : 'private';
  const shareChoices = orderedGroups(shareGroups);
  const chooseVisibility = (value: Choice) => {
    setField('share_specific', value === 'specific');
    setField('share_people', value === 'people');
    if (value !== 'people') setField('viewer_ids', []);
    if (value === 'private' || value === 'company' || value === 'people') {
      setField('visibility', value === 'company' ? 'company' : 'private');
      setField('shared_group_ids', []);
      return;
    }
    setField('visibility', 'group');
    if (value === 'sub') setField('shared_group_ids', []);
    else if (value === 'dept') setField('shared_group_ids', ownerIsSub && ownDept ? [ownDept.id] : []);
    else setField('shared_group_ids', visibilityChoice === 'specific' ? ids : []);
  };
  const toggleShare = (id: string) =>
    setField('shared_group_ids', ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id]);
  const requiredInput = (key: 'topic' | 'team' | 'location', label: string, placeholder: string) => (
    <>
      <Text style={[styles.fieldLabel, key !== 'topic' && styles.fieldGap, { color: colors.secondaryForeground }]}>
        {label} <Text style={{ color: colors.destructive }}>*</Text>
      </Text>
      <TextInput
        testID={`${testIDPrefix}-${key}`}
        value={draft[key]}
        onChangeText={(value) => setField(key, value)}
        placeholder={placeholder}
        placeholderTextColor={colors.mutedForeground}
        maxLength={key === 'team' ? 100 : 200}
        autoCapitalize="sentences"
        style={[styles.fieldInput, { color: colors.foreground, backgroundColor: colors.card, borderColor: colors.border }]}
      />
    </>
  );
  return (
    <View>
      {requiredInput('topic', t('Topic'), t('e.g. Cycle planning, product training'))}
      <TeamPicker
        value={draft.team}
        onChange={(value) => setField('team', value)}
        options={teamSuggestions}
        groups={shareGroups}
        eventGroupId={draft.group_id}
        colors={colors}
        testIDPrefix={testIDPrefix}
      />
      {requiredInput('location', t('Location'), t('e.g. Banha office, online'))}

      <Text style={[styles.fieldLabel, styles.fieldGap, { color: colors.secondaryForeground }]}>
        {t('Date')}
      </Text>
      <TextInput
        testID={`${testIDPrefix}-date`}
        value={draft.date}
        onChangeText={(value) => {
          // moving the start keeps the same number of days
          if (draft.end_date && parseLocalDate(value) && parseLocalDate(draft.date)) {
            setField('end_date', addDaysKey(value, daysBetween(draft.date, draft.end_date)));
          }
          setField('date', value);
        }}
        placeholder={t('YYYY-MM-DD')}
        placeholderTextColor={colors.mutedForeground}
        autoCapitalize="none"
        keyboardType="numbers-and-punctuation"
        style={[styles.fieldInput, { color: colors.foreground, backgroundColor: colors.card, borderColor: colors.border }]}
      />

      <Text style={[styles.fieldLabel, styles.fieldGap, { color: colors.secondaryForeground }]}>{t('How many days?')}</Text>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.choiceScroll}>
        {[1, 2, 3, 4, 5, 7].map((n) => (
          <ChoiceChip
            key={n}
            label={n === 1 ? t('One day') : t('{n} days', { n })}
            selected={!customEnd && span === n}
            onPress={() => {
              setCustomEnd(false);
              setField('end_date', n === 1 || !parseLocalDate(draft.date) ? '' : addDaysKey(draft.date, n - 1));
            }}
          />
        ))}
        <ChoiceChip
          label={t('Other end date')}
          selected={customEnd || span > 7 || span === 6}
          onPress={() => {
            setCustomEnd(true);
            if (!draft.end_date && parseLocalDate(draft.date)) setField('end_date', addDaysKey(draft.date, 1));
          }}
        />
      </ScrollView>
      {customEnd || span === 6 || span > 7 ? (
        <>
          <Text style={[styles.fieldLabel, styles.fieldGap, { color: colors.secondaryForeground }]}>{t('Last day')}</Text>
          <TextInput
            testID={`${testIDPrefix}-end-date`}
            value={draft.end_date}
            onChangeText={(value) => setField('end_date', value)}
            placeholder={t('YYYY-MM-DD')}
            placeholderTextColor={colors.mutedForeground}
            autoCapitalize="none"
            keyboardType="numbers-and-punctuation"
            style={[styles.fieldInput, { color: colors.foreground, backgroundColor: colors.card, borderColor: colors.border }]}
          />
        </>
      ) : null}
      {span > 1 ? (
        <Text testID={`${testIDPrefix}-range`} style={[styles.rangeNote, { color: colors.primary }]}>
          {t('{start} to {end} ({n} days)', { start: dateTitle(draft.date), end: dateTitle(draft.end_date), n: span })}
        </Text>
      ) : null}

      <View style={styles.twoFields}>
        <TimeField
          label={t('Start time')}
          value={draft.time_start}
          open={openTime === 'start'}
          onPress={() => setOpenTime(openTime === 'start' ? null : 'start')}
          colors={colors}
          testID={`${testIDPrefix}-start`}
        />
        <TimeField
          label={t('End time')}
          value={draft.time_end}
          open={openTime === 'end'}
          onPress={() => setOpenTime(openTime === 'end' ? null : 'end')}
          colors={colors}
          testID={`${testIDPrefix}-end`}
        />
      </View>
      {openTime ? (
        <TimePanel
          key={openTime}
          value={openTime === 'start' ? draft.time_start : draft.time_end}
          onChange={(value) => {
            if (openTime === 'start') {
              setField('time_start', value);
              // keep the end after the start: default to one hour later
              if (!value) setField('time_end', '');
              else if (!draft.time_end || draft.time_end <= value) setField('time_end', oneHourLater(value));
            } else {
              setField('time_end', value);
            }
          }}
          onClose={() => setOpenTime(null)}
          colors={colors}
          testID={`${testIDPrefix}-${openTime}-panel`}
        />
      ) : (
        <Text style={[styles.fieldHint, { color: colors.mutedForeground }]}>
          {t('Leave the times empty for an all-day event.')}
        </Text>
      )}

      {groups.length && currentGroup && !pickDept ? (
        <>
          <Text style={[styles.fieldLabel, styles.fieldGap, { color: colors.secondaryForeground }]}>{t('Department')}</Text>
          <View
            testID={`${testIDPrefix}-dept`}
            style={[styles.deptFixed, { borderColor: colors.border, backgroundColor: colors.card }]}
          >
            <View style={[styles.eventDot, { backgroundColor: currentGroup.color || colors.primary }]} />
            <Text numberOfLines={1} style={[styles.deptFixedText, { color: colors.foreground }]}>
              {groupPath(shareGroups, currentGroup.id, currentGroup.name)}
            </Text>
            {groups.length > 1 ? (
              <Pressable
                testID={`${testIDPrefix}-dept-change`}
                onPress={() => setPickDept(true)}
                hitSlop={8}
                accessibilityRole="button"
              >
                <Text style={[styles.deptChange, { color: colors.primary }]}>{t('Change')}</Text>
              </Pressable>
            ) : null}
          </View>
          {currentGroup.id === ownGroupId ? (
            <Text style={[styles.fieldHint, { color: colors.mutedForeground }]}>{t('Your department, filled in automatically')}</Text>
          ) : null}
        </>
      ) : groups.length ? (
        <>
          <Text style={[styles.fieldLabel, styles.fieldGap, { color: colors.secondaryForeground }]}>
            {t('Department / sub-group')}
          </Text>
          <View style={styles.choiceWrap}>
            {groups.map((group) => {
              const selected = draft.group_id === group.id;
              return (
                <Pressable
                  key={group.id}
                  onPress={() => {
                    // keep "My sub-group / My department" meaning the same after a team change
                    if (visibilityChoice === 'sub') setField('shared_group_ids', []);
                    if (visibilityChoice === 'dept') setField('shared_group_ids', group.parent_id ? [group.parent_id] : []);
                    setField('group_id', group.id);
                    setPickDept(false);
                  }}
                  style={[
                    styles.choiceChip,
                    {
                      backgroundColor: selected ? colors.accent : colors.card,
                      borderColor: selected ? colors.primary : colors.border,
                    },
                  ]}
                  accessibilityRole="button"
                  accessibilityState={{ selected }}
                >
                  <View
                    style={[
                      styles.eventDot,
                      { backgroundColor: group.color || colors.primary },
                    ]}
                  />
                  <Text
                    numberOfLines={1}
                    style={[
                      styles.choiceText,
                      { color: selected ? colors.primary : colors.secondaryForeground },
                    ]}
                  >
                    {groupPath(shareGroups, group.id, group.name)}
                  </Text>
                </Pressable>
              );
            })}
          </View>
        </>
      ) : null}

      <Text style={[styles.fieldLabel, styles.fieldGap, { color: colors.secondaryForeground }]}>
        {t('Engage with')}
      </Text>
      <AssigneePicker
        value={draft.assignees}
        onChange={(next) => setField('assignees', next)}
        people={people}
        groups={shareGroups}
        colors={colors}
        testID={`${testIDPrefix}-assign`}
      />

      <Text style={[styles.fieldLabel, styles.fieldGap, { color: colors.secondaryForeground }]}>
        {t('Visibility')}
      </Text>
      <View style={styles.choiceWrap}>
        {(
          [
            ['private', t('Only me')],
            ...(ownerIsSub ? [['sub', t('My sub-group')] as const] : []),
            ['dept', t('My department')],
            // "Specific departments" is replaced by "Specific people" (with "Everyone in <department>");
            // it only still shows for an older event that uses it
            ...(visibilityChoice === 'specific' ? [['specific', t('Specific departments or sub-groups')] as const] : []),
            ['people', t('Specific people')],
            ['company', t('Everyone')],
          ] as const
        ).map(([value, label]) => (
          <ChoiceChip
            key={value}
            label={label}
            selected={visibilityChoice === value}
            onPress={() => chooseVisibility(value)}
          />
        ))}
      </View>

      {visibilityChoice === 'specific' ? (
        <>
          <Text style={[styles.fieldLabel, styles.fieldGap, { color: colors.secondaryForeground }]}>
            {t('Share with')} <Text style={{ color: colors.mutedForeground, fontFamily: 'Inter_400Regular' }}>· {t('choose one or more')}</Text>
          </Text>
          <View style={styles.choiceWrap}>
            {shareChoices.map((group) => {
              const selected = ids.includes(group.id);
              return (
                <Pressable
                  key={group.id}
                  testID={`${testIDPrefix}-share-${group.id}`}
                  onPress={() => toggleShare(group.id)}
                  style={[
                    styles.choiceChip,
                    {
                      backgroundColor: selected ? colors.accent : colors.card,
                      borderColor: selected ? colors.primary : colors.border,
                    },
                  ]}
                  accessibilityRole="checkbox"
                  accessibilityState={{ checked: selected }}
                >
                  <Feather name={selected ? 'check-square' : 'square'} size={14} color={selected ? colors.primary : colors.mutedForeground} />
                  <View style={[styles.eventDot, { backgroundColor: group.color || colors.primary }]} />
                  <Text
                    numberOfLines={1}
                    style={[styles.choiceText, { color: selected ? colors.primary : colors.secondaryForeground }]}
                  >
                    {groupPath(shareGroups, group.id, group.name)}
                  </Text>
                </Pressable>
              );
            })}
          </View>
        </>
      ) : null}

      {visibilityChoice === 'people' ? (
        <ViewerPicker
          value={draft.viewer_ids}
          onChange={(list) => setField('viewer_ids', list)}
          people={people.filter((person) => person.id !== me?.id)}
          groups={shareGroups}
          colors={colors}
          testIDPrefix={testIDPrefix}
        />
      ) : null}

      <Text style={[styles.fieldLabel, styles.fieldGap, { color: colors.secondaryForeground }]}>
        {t('Calendar color')}
      </Text>
      <View style={styles.colorChoices}>
        {eventPalette.map((color) => (
          <Pressable
            key={color}
            onPress={() => setField('color', color)}
            style={[
              styles.colorChoice,
              { backgroundColor: color },
              draft.color === color && { borderColor: colors.foreground, borderWidth: 2 },
            ]}
            accessibilityRole="button"
            accessibilityLabel={t('Choose event color')}
            accessibilityState={{ selected: draft.color === color }}
          >
            {draft.color === color ? <Feather name="check" size={14} color="#FFFFFF" /> : null}
          </Pressable>
        ))}
      </View>

      <Text style={[styles.fieldLabel, styles.fieldGap, { color: colors.secondaryForeground }]}>
        {t('Notes')}
      </Text>
      <TextInput
        testID={`${testIDPrefix}-notes`}
        value={draft.notes}
        onChangeText={(value) => setField('notes', value)}
        placeholder={t('Add context or details')}
        placeholderTextColor={colors.mutedForeground}
        multiline
        textAlignVertical="top"
        style={[
          styles.notesInput,
          { color: colors.foreground, backgroundColor: colors.card, borderColor: colors.border },
        ]}
      />
    </View>
  );
}

/**
 * Assign to several people: chosen people as removable chips, and a search box that
 * suggests names (and whole departments) as you type.
 */
function AssigneePicker({
  value,
  onChange,
  people,
  groups,
  colors,
  testID,
}: {
  value: string[];
  onChange: (next: string[]) => void;
  people: CalendarPerson[];
  groups: CalendarGroup[];
  colors: ReturnType<typeof useColors>;
  testID: string;
}) {
  const [query, setQuery] = useState('');
  const q = query.trim().toLowerCase();
  const chosen = value
    .map((id) => people.find((person) => person.id === id) ?? { id, full_name: t('Someone'), group_id: null } as CalendarPerson)
    .filter(Boolean);
  const words = (name: string) => name.toLowerCase().split(/\s+/);
  const personHits = q
    ? people
        .filter((person) => !value.includes(person.id))
        .filter((person) => person.full_name.toLowerCase().includes(q) || (person.email ?? '').toLowerCase().includes(q))
        .sort((a, b) => {
          // names that start with what was typed come first
          const sa = words(a.full_name).some((w) => w.startsWith(q)) ? 0 : 1;
          const sb = words(b.full_name).some((w) => w.startsWith(q)) ? 0 : 1;
          return sa - sb || a.full_name.localeCompare(b.full_name);
        })
        .slice(0, 8)
    : [];
  const groupHits = q.length >= 2
    ? groups
        .filter((group) => group.name.toLowerCase().includes(q))
        .map((group) => ({
          group,
          members: people.filter((person) => inTree(groups, person.group_id, group.id) && !value.includes(person.id)),
        }))
        .filter((hit) => hit.members.length > 0)
        .slice(0, 3)
    : [];
  const add = (ids: string[]) => {
    onChange([...value, ...ids.filter((id) => !value.includes(id))]);
    setQuery('');
  };
  return (
    <View>
      {chosen.length ? (
        <View style={[styles.choiceWrap, { marginBottom: 8 }]}>
          {chosen.map((person) => (
            <Pressable
              key={person.id}
              testID={`${testID}-chosen-${person.id}`}
              onPress={() => onChange(value.filter((id) => id !== person.id))}
              style={[styles.choiceChip, { backgroundColor: colors.accent, borderColor: colors.primary }]}
              accessibilityRole="button"
              accessibilityLabel={t('Remove {name}', { name: person.full_name })}
            >
              <Text numberOfLines={1} style={[styles.choiceText, { color: colors.primary }]}>{person.full_name}</Text>
              <Feather name="x" size={13} color={colors.primary} />
            </Pressable>
          ))}
          {chosen.length > 1 ? (
            <Pressable onPress={() => onChange([])} style={[styles.choiceChip, { borderColor: colors.border, backgroundColor: colors.card }]} accessibilityRole="button">
              <Text style={[styles.choiceText, { color: colors.mutedForeground }]}>{t('Clear all')}</Text>
            </Pressable>
          ) : null}
        </View>
      ) : null}
      <View style={[styles.searchField, { backgroundColor: colors.card, borderColor: colors.border }]}>
        <Feather name="user-plus" size={16} color={colors.mutedForeground} />
        <TextInput
          testID={`${testID}-search`}
          value={query}
          onChangeText={setQuery}
          placeholder={chosen.length ? t('Add another person…') : t('Type a name to engage…')}
          placeholderTextColor={colors.mutedForeground}
          autoCorrect={false}
          autoCapitalize="none"
          style={[styles.searchFieldInput, { color: colors.foreground }, { outlineStyle: 'none' } as object]}
        />
      </View>
      {personHits.length || groupHits.length ? (
        <View style={[styles.suggestBox, { backgroundColor: colors.card, borderColor: colors.border }]}>
          {personHits.map((person) => {
            const group = groups.find((g) => g.id === person.group_id);
            return (
              <Pressable
                key={person.id}
                testID={`${testID}-suggest-${person.id}`}
                onPress={() => add([person.id])}
                style={({ pressed }) => [styles.suggestRow, pressed && { backgroundColor: colors.accent }]}
                accessibilityRole="button"
              >
                <View style={[styles.suggestAvatar, { backgroundColor: group?.color || colors.highlight }]}>
                  <Text style={styles.suggestAvatarText}>{person.initials || initialsFor(person.full_name)}</Text>
                </View>
                <View style={{ flex: 1, minWidth: 0 }}>
                  <Text numberOfLines={1} style={[styles.suggestName, { color: colors.foreground }]}>{person.full_name}</Text>
                  <Text numberOfLines={1} style={[styles.suggestMeta, { color: colors.mutedForeground }]}>
                    {group ? groupPath(groups, group.id, group.name) : t('No department')}
                  </Text>
                </View>
                <Feather name="plus" size={16} color={colors.primary} />
              </Pressable>
            );
          })}
          {groupHits.map(({ group, members }) => (
            <Pressable
              key={group.id}
              onPress={() => add(members.map((person) => person.id))}
              style={({ pressed }) => [styles.suggestRow, pressed && { backgroundColor: colors.accent }]}
              accessibilityRole="button"
            >
              <View style={[styles.suggestAvatar, { backgroundColor: group.color || colors.highlight }]}>
                <Feather name="users" size={13} color="#FFFFFF" />
              </View>
              <View style={{ flex: 1, minWidth: 0 }}>
                <Text numberOfLines={1} style={[styles.suggestName, { color: colors.foreground }]}>
                  {t('Everyone in {name}', { name: groupPath(groups, group.id, group.name) })}
                </Text>
                <Text style={[styles.suggestMeta, { color: colors.mutedForeground }]}>{tn(members.length, '{n} person', '{n} people')}</Text>
              </View>
              <Feather name="plus" size={16} color={colors.primary} />
            </Pressable>
          ))}
        </View>
      ) : q ? (
        <Text style={[styles.fieldHint, { color: colors.mutedForeground }]}>{t('No one matches “{q}”.', { q: query.trim() })}</Text>
      ) : (
        <Text style={[styles.fieldHint, { color: colors.mutedForeground }]}>
          {chosen.length ? tn(chosen.length, '{n} person engaged', '{n} people engaged') : t('Nobody engaged yet.')}
        </Text>
      )}
    </View>
  );
}

/** Visibility "Specific people": pick a department, then tick people in it (several departments can be mixed). */
function ViewerPicker({
  value,
  onChange,
  people,
  groups,
  colors,
  testIDPrefix,
}: {
  value: string[];
  onChange: (list: string[]) => void;
  people: CalendarPerson[];
  groups: CalendarGroup[];
  colors: ReturnType<typeof useColors>;
  testIDPrefix: string;
}) {
  const departments = departmentsOf(groups);
  const [dept, setDept] = useState<string>(departments[0]?.id ?? '');
  const members = people
    .filter((person) => person.group_id && inTree(groups, person.group_id, dept))
    .sort((a, b) => a.full_name.localeCompare(b.full_name));
  const allOn = members.length > 0 && members.every((person) => value.includes(person.id));
  const toggle = (id: string) => onChange(value.includes(id) ? value.filter((x) => x !== id) : [...value, id]);
  const chosen = value
    .map((id) => people.find((person) => person.id === id))
    .filter((person): person is CalendarPerson => !!person);
  return (
    <>
      <Text style={[styles.fieldLabel, styles.fieldGap, { color: colors.secondaryForeground }]}>
        {t('Share with')} <Text style={{ color: colors.mutedForeground, fontFamily: 'Inter_400Regular' }}>· {t('pick a department, then tick people')}</Text>
      </Text>
      {chosen.length ? (
        <View style={[styles.choiceWrap, { marginBottom: 8 }]}>
          {chosen.map((person) => (
            <Pressable
              key={person.id}
              onPress={() => toggle(person.id)}
              style={[styles.choiceChip, { backgroundColor: colors.accent, borderColor: colors.primary }]}
              accessibilityRole="button"
              accessibilityLabel={t('Remove {name}', { name: person.full_name })}
            >
              <Text style={[styles.choiceText, { color: colors.primary }]}>{person.full_name}</Text>
              <Feather name="x" size={13} color={colors.primary} />
            </Pressable>
          ))}
        </View>
      ) : null}
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.choiceScroll}>
        {departments.map((group) => {
          const count = people.filter((person) => person.group_id && inTree(groups, person.group_id, group.id) && value.includes(person.id)).length;
          return (
            <ChoiceChip
              key={group.id}
              label={count ? `${group.name} (${count})` : group.name}
              selected={dept === group.id}
              onPress={() => setDept(group.id)}
            />
          );
        })}
      </ScrollView>
      <View style={[styles.teamList, { backgroundColor: colors.card, borderColor: colors.border }]}>
        {members.length ? (
          <Pressable
            testID={`${testIDPrefix}-viewers-all`}
            onPress={() =>
              onChange(
                allOn
                  ? value.filter((id) => !members.some((person) => person.id === id))
                  : [...new Set([...value, ...members.map((person) => person.id)])],
              )
            }
            style={[styles.teamRow, { borderTopColor: colors.border, backgroundColor: colors.background }]}
            accessibilityRole="checkbox"
            accessibilityState={{ checked: allOn }}
          >
            <View style={[styles.teamCheck, { borderColor: allOn ? colors.primary : colors.border, backgroundColor: allOn ? colors.primary : 'transparent' }]}>
              {allOn ? <Feather name="check" size={12} color={colors.primaryForeground} /> : null}
            </View>
            <Text style={[styles.teamRowText, styles.teamHeadText, { color: colors.foreground }]}>{t('Everyone in {group}', { group: findGroup(groups, dept)?.name ?? '' })}</Text>
          </Pressable>
        ) : (
          <Text style={[styles.fieldHint, { color: colors.mutedForeground, padding: 14 }]}>{t('Nobody in this department yet.')}</Text>
        )}
        {members.map((person) => {
          const on = value.includes(person.id);
          return (
            <Pressable
              key={person.id}
              testID={`${testIDPrefix}-viewer-${person.id}`}
              onPress={() => toggle(person.id)}
              style={[styles.teamRow, { borderTopColor: colors.border }]}
              accessibilityRole="checkbox"
              accessibilityState={{ checked: on }}
            >
              <View style={[styles.teamCheck, { borderColor: on ? colors.primary : colors.border, backgroundColor: on ? colors.primary : 'transparent' }]}>
                {on ? <Feather name="check" size={12} color={colors.primaryForeground} /> : null}
              </View>
              <Text style={[styles.teamRowText, { color: colors.foreground }]}>{person.full_name}</Text>
              {person.group_id && person.group_id !== dept ? (
                <Text style={[styles.fieldHint, { color: colors.mutedForeground, marginTop: 0 }]}>{findGroup(groups, person.group_id)?.name}</Text>
              ) : null}
            </Pressable>
          );
        })}
      </View>
    </>
  );
}

/** Team: a dropdown of the organization's teams (several can be ticked) plus "Others" with a typed name. */
function TeamPicker({
  value,
  onChange,
  options: teams,
  groups,
  eventGroupId,
  colors,
  testIDPrefix,
}: {
  value: string;
  onChange: (value: string) => void;
  options: OrgTeam[];
  groups: CalendarGroup[];
  /** The event's department: its own teams are listed first. */
  eventGroupId: string;
  colors: ReturnType<typeof useColors>;
  testIDPrefix: string;
}) {
  // Teams grouped by their department (Falcons: Falcon 1, Falcon 2); the event's department first.
  const ownDept = departmentOf(groups, eventGroupId)?.id;
  const sections = useMemo(() => {
    const list: { key: string; title: string; names: string[] }[] = [];
    for (const team of teams) {
      const key = team.group_id ?? '';
      let sec = list.find((x) => x.key === key);
      if (!sec) {
        sec = { key, title: key ? findGroup(groups, key)?.name ?? '' : '', names: [] };
        list.push(sec);
      }
      sec.names.push(team.name);
    }
    return list.sort((a, b) => Number(b.key === ownDept && !!ownDept) - Number(a.key === ownDept && !!ownDept));
  }, [teams, groups, ownDept]);
  const options = sections.flatMap((sec) => sec.names);
  const parts = splitTeams(value);
  const known = new Map(options.map((name) => [name.toLowerCase(), name]));
  const chosen = options.filter((name) => parts.some((part) => part.toLowerCase() === name.toLowerCase()));
  const otherParts = parts.filter((part) => !known.has(part.toLowerCase()));
  const [open, setOpen] = useState(false);
  const [othersOn, setOthersOn] = useState(otherParts.length > 0);
  const [otherText, setOtherText] = useState(otherParts.join(', '));
  const othersActive = othersOn || otherParts.length > 0;

  const compose = (names: string[], others: boolean, text: string) =>
    onChange([...options.filter((name) => names.includes(name)), ...(others ? splitTeams(text) : [])].join(', '));
  const toggle = (name: string) =>
    compose(chosen.includes(name) ? chosen.filter((x) => x !== name) : [...chosen, name], othersActive, otherText);
  const toggleOthers = () => {
    const next = !othersActive;
    setOthersOn(next);
    if (!next) setOtherText('');
    compose(chosen, next, next ? otherText : '');
  };
  const summary = parts.length ? parts.join(', ') : '';

  const row = (key: string, label: string, selected: boolean, onPress: () => void, heading = false, indent = false) => (
    <Pressable
      key={key}
      testID={`${testIDPrefix}-team-option-${key}`}
      onPress={onPress}
      style={({ pressed }) => [
        styles.teamRow,
        { borderTopColor: colors.border },
        heading && { backgroundColor: colors.background },
        indent && { paddingStart: 40 },
        pressed && { opacity: 0.7 },
      ]}
      accessibilityRole="checkbox"
      accessibilityState={{ checked: selected }}
    >
      <View
        style={[
          styles.teamCheck,
          { borderColor: selected ? colors.primary : colors.border, backgroundColor: selected ? colors.primary : 'transparent' },
        ]}
      >
        {selected ? <Feather name="check" size={12} color={colors.primaryForeground} /> : null}
      </View>
      <Text style={[styles.teamRowText, heading && styles.teamHeadText, { color: colors.foreground }]}>
        {heading ? t('{name} (all teams)', { name: label }) : label}
      </Text>
    </Pressable>
  );

  return (
    <>
      <Text style={[styles.fieldLabel, styles.fieldGap, { color: colors.secondaryForeground }]}>
        {t('Team')} <Text style={{ color: colors.destructive }}>*</Text>
      </Text>
      <Pressable
        testID={`${testIDPrefix}-team`}
        onPress={() => setOpen((v) => !v)}
        style={[styles.fieldInput, styles.teamField, { backgroundColor: colors.card, borderColor: open ? colors.primary : colors.border }]}
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
      >
        <Text
          numberOfLines={2}
          style={[styles.teamFieldText, { color: summary ? colors.foreground : colors.mutedForeground }]}
        >
          {summary || t('Choose one or more teams')}
        </Text>
        <Feather name={open ? 'chevron-up' : 'chevron-down'} size={17} color={colors.mutedForeground} />
      </Pressable>
      {open ? (
        <View style={[styles.teamList, { backgroundColor: colors.card, borderColor: colors.border }]}>
          {sections.map((sec) => {
            const all = sec.names.every((name) => chosen.includes(name));
            return (
              <View key={sec.key || 'teams'}>
                {sec.title && sec.names.length > 1
                  ? row(
                      `dept-${sec.title}`,
                      sec.title,
                      all,
                      () => compose(all ? chosen.filter((x) => !sec.names.includes(x)) : [...new Set([...chosen, ...sec.names])], othersActive, otherText),
                      true,
                    )
                  : null}
                {sec.names.map((name) =>
                  row(String(options.indexOf(name) + 1), name, chosen.includes(name), () => toggle(name), false, !!sec.title && sec.names.length > 1),
                )}
              </View>
            );
          })}
          {row('others', t('Others'), othersActive, toggleOthers)}
          {othersActive ? (
            <TextInput
              testID={`${testIDPrefix}-team-other`}
              value={otherText}
              onChangeText={(text) => {
                setOtherText(text);
                compose(chosen, true, text);
              }}
              placeholder={t('Type the team name')}
              placeholderTextColor={colors.mutedForeground}
              maxLength={100}
              autoFocus={!otherText}
              style={[styles.fieldInput, styles.teamOther, { color: colors.foreground, backgroundColor: colors.background, borderColor: colors.border }]}
            />
          ) : null}
          <Pressable
            testID={`${testIDPrefix}-team-done`}
            onPress={() => setOpen(false)}
            style={[styles.teamDone, { borderTopColor: colors.border }]}
            accessibilityRole="button"
          >
            <Text style={[styles.teamDoneText, { color: colors.primary }]}>{t('Done')}</Text>
          </Pressable>
        </View>
      ) : null}
    </>
  );
}

function ChoiceChip({
  label,
  selected,
  onPress,
}: {
  label: string;
  selected: boolean;
  onPress: () => void;
}) {
  const colors = useColors();
  return (
    <Pressable
      onPress={onPress}
      style={[
        styles.choiceChip,
        {
          backgroundColor: selected ? colors.accent : colors.card,
          borderColor: selected ? colors.primary : colors.border,
        },
      ]}
      accessibilityRole="button"
      accessibilityState={{ selected }}
    >
      <Text
        numberOfLines={1}
        style={[
          styles.choiceText,
          { color: selected ? colors.primary : colors.secondaryForeground },
        ]}
      >
        {label}
      </Text>
    </Pressable>
  );
}

function EventDetails({
  event,
  groupName,
  audience,
  groupColor,
  assignedName,
  addedBy,
  colors,
}: {
  event: CalendarEvent;
  addedBy: string;
  groupName: string;
  /** Who can see the event: "Only me", "Everyone", "Department: …" or "Sub-group: …". */
  audience: string;
  groupColor: string;
  assignedName: string;
  colors: ReturnType<typeof useColors>;
}) {
  return (
    <View>
      <View style={[styles.detailStatus, event.status === 'approved' && { display: 'none' }]}>
        <StatusPill
          label={
            event.status === 'pending'
              ? t('Waiting for approval')
              : event.status === 'rejected'
                ? t('Sent back')
                : t('Approved')
          }
          kind={
            event.status === 'pending'
              ? 'warning'
              : event.status === 'rejected'
                ? 'danger'
                : 'success'
          }
        />
      </View>
      <InfoRow
        icon="clock"
        label={t('When')}
        multiline
        value={`${
          lastDayOf(event) !== event.date
            ? `${t('{start} to {end}', { start: dateTitle(event.date), end: dateTitle(lastDayOf(event)) })} (${t('{n} days', { n: daysBetween(event.date, lastDayOf(event)) + 1 })})`
            : dateTitle(event.date)
        } · ${displayTime(event.time_start)}${event.time_end ? ` – ${displayTime(event.time_end)}` : ''}`}
      />
      {event.team ? <InfoRow icon="flag" label={t('Team')} value={event.team} /> : null}
      {event.location ? <InfoRow icon="map-pin" label={t('Location')} value={event.location} strong /> : null}
      <InfoRow icon="users" label={t('Department')} value={groupName} detailColor={groupColor} />
      <InfoRow icon="user" label={t('Engaged')} value={assignedName} multiline />
      <InfoRow icon="eye" label={t('Visibility')} value={audience} />
      {event.notes ? <InfoRow icon="file-text" label={t('Notes')} value={event.notes} multiline /> : null}
      {event.created_at ? (
        <InfoRow
          icon="edit-3"
          label={t('Added')}
          value={t('{name} · {when}', { name: addedBy, when: stampLabel(event.created_at) })}
        />
      ) : null}
      {event.rejection_note ? (
        <View style={[styles.rejectionBox, { backgroundColor: colors.accent }]}>
          <Text style={[styles.fieldLabel, { color: colors.destructive }]}>{t('Manager’s note')}</Text>
          <Text style={[styles.detailValue, { color: colors.secondaryForeground }]}>
            {event.rejection_note}
          </Text>
        </View>
      ) : null}
    </View>
  );
}

function InfoRow({
  icon,
  label,
  value,
  detailColor,
  multiline = false,
  strong = false,
}: {
  icon: React.ComponentProps<typeof Feather>['name'];
  label: string;
  value: string;
  detailColor?: string;
  multiline?: boolean;
  strong?: boolean;
}) {
  const colors = useColors();
  return (
    <View style={[styles.infoRow, { borderTopColor: colors.border }]}>
      <Feather name={icon} size={17} color={colors.mutedForeground} />
      <View style={{ flex: 1 }}>
        <Text style={[styles.infoLabel, { color: colors.mutedForeground }]}>{label}</Text>
        <Text
          style={[
            styles.detailValue,
            { color: colors.foreground },
            multiline && styles.multilineValue,
            strong && styles.strongValue,
          ]}
        >
          {value}
        </Text>
      </View>
      {detailColor ? <View style={[styles.eventDot, { backgroundColor: detailColor }]} /> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1 },
  scrollContent: {
    width: '100%',
    maxWidth: 620,
    alignSelf: 'center',
    paddingHorizontal: 16,
    gap: 16,
  },
  topbar: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  brand: { flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: 10, marginEnd: 10 },
  brandText: { flex: 1, minWidth: 0 },
  brandMark: { width: 36, height: 36, borderRadius: 11, alignItems: 'center', justifyContent: 'center' },
  brandName: { fontSize: 15, fontFamily: 'Inter_700Bold', letterSpacing: -0.2, textAlign: 'auto', writingDirection: 'auto' },
  brandCaption: { fontSize: 9, fontFamily: 'Inter_600SemiBold', letterSpacing: 1.2, marginTop: 2 },
  topActions: { flexDirection: 'row', alignItems: 'center', gap: 9 },
  addButton: { width: 40, height: 40, borderRadius: 13, alignItems: 'center', justifyContent: 'center' },
  profileButton: { width: 40, height: 40, borderRadius: 20, alignItems: 'center', justifyContent: 'center' },
  profileInitial: { fontSize: 13, fontFamily: 'Inter_700Bold' },
  notice: { borderWidth: 1, borderRadius: 11, minHeight: 42, paddingHorizontal: 12, flexDirection: 'row', alignItems: 'center', gap: 9 },
  noticeText: { flex: 1, fontSize: 12, lineHeight: 17, fontFamily: 'Inter_500Medium' },
  errorBanner: { borderRadius: 11, padding: 12, flexDirection: 'row', alignItems: 'center', gap: 10 },
  retryText: { fontSize: 12, fontFamily: 'Inter_700Bold' },
  setupCard: { borderWidth: 1, borderRadius: 16, padding: 14, flexDirection: 'row', gap: 11, alignItems: 'flex-start' },
  setupButton: { alignSelf: 'flex-start', minHeight: 38, borderRadius: 10, paddingHorizontal: 14, flexDirection: 'row', alignItems: 'center', gap: 7, marginTop: 11 },
  reviewPanel: { borderWidth: 1, borderRadius: 16, paddingHorizontal: 14, paddingTop: 14, paddingBottom: 4 },
  reviewHeading: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingBottom: 12 },
  reviewIcon: { width: 34, height: 34, borderRadius: 10, alignItems: 'center', justifyContent: 'center' },
  sectionTitle: { fontSize: 15, fontFamily: 'Inter_700Bold' },
  sectionMeta: { fontSize: 11, marginTop: 3, lineHeight: 16 },
  countBadge: { minWidth: 25, height: 25, paddingHorizontal: 7, borderRadius: 9, alignItems: 'center', justifyContent: 'center' },
  countText: { fontSize: 12, fontFamily: 'Inter_700Bold' },
  reviewRow: { minHeight: 60, borderTopWidth: 1, flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 9 },
  reviewEvent: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 9 },
  reviewActions: { flexDirection: 'row', gap: 7 },
  approveButton: { width: 31, height: 31, borderRadius: 9, alignItems: 'center', justifyContent: 'center' },
  returnButton: { width: 31, height: 31, borderRadius: 9, borderWidth: 1, alignItems: 'center', justifyContent: 'center' },
  moreReviews: { fontSize: 11, paddingVertical: 8, textAlign: 'center' },
  monthHeader: { flexDirection: 'row', alignItems: 'center', gap: 7, marginTop: 2 },
  monthTitle: { fontSize: 25, letterSpacing: -0.8, fontFamily: 'Inter_700Bold' },
  monthSub: { fontSize: 12, marginTop: 2 },
  todayButton: { height: 34, borderWidth: 1, borderRadius: 9, paddingHorizontal: 11, alignItems: 'center', justifyContent: 'center' },
  todayText: { fontSize: 12, fontFamily: 'Inter_600SemiBold' },
  arrowButton: { width: 34, height: 34, borderRadius: 10, borderWidth: 1, alignItems: 'center', justifyContent: 'center' },
  viewSwitcher: { flexDirection: 'row', borderRadius: 11, borderWidth: 1, padding: 3, gap: 3, alignSelf: 'flex-start' },
  viewOption: { height: 32, borderRadius: 8, paddingHorizontal: 12, flexDirection: 'row', alignItems: 'center', gap: 7 },
  viewOptionActive: { shadowColor: '#000000', shadowOffset: { width: 0, height: 1 }, shadowOpacity: 0.08, shadowRadius: 3, elevation: 1 },
  viewOptionText: { fontSize: 12, fontFamily: 'Inter_600SemiBold' },
  membersCard: { borderWidth: 1, borderRadius: 14, padding: 14, marginBottom: 12, gap: 10 },
  membersHeader: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  membersTitle: { flex: 1, fontSize: 15, fontFamily: 'Inter_700Bold' },
  membersCount: { fontSize: 12, fontFamily: 'Inter_500Medium' },
  groupFilters: { gap: 8, paddingRight: 8, alignItems: 'center' },
  filterChip: { maxWidth: 190, minHeight: 32, borderRadius: 17, borderWidth: 1, paddingHorizontal: 11, flexDirection: 'row', alignItems: 'center', gap: 6 },
  filterText: { fontSize: 11, fontFamily: 'Inter_600SemiBold' },
  groupLabel: { flexDirection: 'row', alignItems: 'center', gap: 7, marginTop: -5 },
  groupLabelText: { fontSize: 12, fontFamily: 'Inter_600SemiBold' },
  eventDot: { width: 8, height: 8, borderRadius: 4, flexShrink: 0 },
  calendarCard: { borderRadius: 20, borderWidth: 1, overflow: 'hidden', paddingHorizontal: 6, paddingBottom: 6 },
  weekdayRow: { flexDirection: 'row', paddingTop: 10, paddingBottom: 6 },
  weekday: { width: '14.2857%', textAlign: 'center', fontSize: 11, fontFamily: 'Inter_700Bold' },
  dayGrid: { flexDirection: 'row', flexWrap: 'wrap' },
  daySlot: { width: '14.2857%', padding: 2.5 },
  dayCell: { height: 52, borderRadius: 12, borderWidth: 1, alignItems: 'center', paddingTop: 4 },
  dayNumber: { minWidth: 24, height: 24, paddingHorizontal: 4, borderRadius: 12, alignItems: 'center', justifyContent: 'center' },
  dayNumberText: { fontSize: 12, fontFamily: 'Inter_700Bold' },
  dayDots: { height: 12, marginTop: 3, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 3 },
  dayDot: { width: 5, height: 5, borderRadius: 3 },
  dayKicker: { fontSize: 11, fontFamily: 'Inter_700Bold', letterSpacing: 1.2, marginBottom: 2 },
  dayMore: { fontSize: 7, fontFamily: 'Inter_600SemiBold' },
  agendaHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: 3 },
  seeSchedule: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  seeScheduleText: { fontSize: 12, fontFamily: 'Inter_600SemiBold' },
  eventList: { gap: 8 },
  eventCard: { minHeight: 68, borderRadius: 13, borderWidth: 1, flexDirection: 'row', alignItems: 'center', paddingVertical: 10, paddingRight: 11, gap: 10 },
  eventStripe: { width: 4, alignSelf: 'stretch', borderRadius: 4, marginVertical: 1 },
  eventInfo: { flex: 1, minWidth: 0, gap: 3 },
  eventNameLine: { flexDirection: 'row', alignItems: 'center', gap: 7 },
  eventTitle: { flexShrink: 1, fontSize: 13, fontFamily: 'Inter_600SemiBold' },
  eventMeta: { fontSize: 10, lineHeight: 14 },
  eventAdded: { fontSize: 11, fontFamily: 'Inter_400Regular', marginTop: 2, opacity: 0.85 },
  statusPill: { paddingHorizontal: 6, paddingVertical: 3, borderRadius: 5 },
  statusText: { fontSize: 9, fontFamily: 'Inter_600SemiBold' },
  scheduleDate: { fontSize: 11, fontFamily: 'Inter_600SemiBold', marginBottom: 7, marginTop: 5 },
  emptyCard: { borderRadius: 15, borderWidth: 1, padding: 19, alignItems: 'center' },
  emptyIcon: { width: 42, height: 42, borderRadius: 14, alignItems: 'center', justifyContent: 'center', marginBottom: 11 },
  emptyTitle: { fontSize: 14, fontFamily: 'Inter_700Bold' },
  emptyText: { fontSize: 11, lineHeight: 17, textAlign: 'center', marginTop: 5 },
  emptyAction: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 12, paddingVertical: 8, borderRadius: 9, marginTop: 14 },
  emptyActionText: { fontSize: 11, fontFamily: 'Inter_600SemiBold' },
  loadingCard: { minHeight: 92, borderRadius: 14, borderWidth: 1, alignItems: 'center', justifyContent: 'center', gap: 9 },
  modalRoot: { flex: 1, justifyContent: 'flex-end' },
  sheet: { width: '100%', maxWidth: 620, maxHeight: '93%', alignSelf: 'center', borderTopLeftRadius: 22, borderTopRightRadius: 22, borderWidth: 1, overflow: 'hidden' },
  sheetScroll: { flexGrow: 0 },
  sheetContent: { paddingHorizontal: 20, paddingBottom: 16 },
  sheetHandle: { width: 36, height: 4, borderRadius: 2, backgroundColor: '#8298AE', opacity: 0.45, alignSelf: 'center', marginTop: 9, marginBottom: 17 },
  sheetHeader: { flexDirection: 'row', alignItems: 'flex-start', gap: 12, marginBottom: 18 },
  sheetTitle: { fontSize: 20, fontFamily: 'Inter_700Bold', letterSpacing: -0.4 },
  sheetSubtitle: { fontSize: 12, marginTop: 4, lineHeight: 18 },
  eventPlace: { fontFamily: 'Inter_700Bold' },
  deptFixed: { flexDirection: 'row', alignItems: 'center', gap: 10, borderWidth: 1, borderStyle: 'dashed', borderRadius: 12, paddingHorizontal: 14, paddingVertical: 12 },
  deptFixedText: { flex: 1, fontSize: 15, fontFamily: 'Inter_600SemiBold' },
  deptChange: { fontSize: 14, fontFamily: 'Inter_700Bold' },
  rangeNote: { marginTop: 8, fontSize: 13, fontFamily: 'Inter_600SemiBold' },
  teamField: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  teamFieldText: { flex: 1, fontSize: 15, fontFamily: 'Inter_500Medium' },
  teamList: { marginTop: 6, borderWidth: 1, borderRadius: 12, overflow: 'hidden' },
  teamRow: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 14, paddingVertical: 11, borderTopWidth: StyleSheet.hairlineWidth },
  teamCheck: { width: 20, height: 20, borderRadius: 6, borderWidth: 1.5, alignItems: 'center', justifyContent: 'center' },
  teamRowText: { flex: 1, fontSize: 14, fontFamily: 'Inter_500Medium' },
  teamHeadText: { fontFamily: 'Inter_700Bold' },
  teamOther: { marginHorizontal: 12, marginBottom: 10 },
  teamDone: { alignItems: 'center', paddingVertical: 11, borderTopWidth: StyleSheet.hairlineWidth },
  teamDoneText: { fontSize: 14, fontFamily: 'Inter_700Bold' },
  strongValue: { fontFamily: 'Inter_700Bold' },
  closeButton: { padding: 3 },
  formError: { borderRadius: 9, padding: 10, marginBottom: 13 },
  formErrorText: { fontSize: 12, lineHeight: 17 },
  fieldLabel: { fontSize: 12, fontFamily: 'Inter_600SemiBold', marginBottom: 7 },
  fieldGap: { marginTop: 16 },
  fieldInput: { minHeight: 46, borderWidth: 1, borderRadius: 10, paddingHorizontal: 12, fontSize: 14, fontFamily: 'Inter_400Regular' },
  twoFields: { flexDirection: 'row', gap: 10 },
  fieldHint: { fontSize: 10, marginTop: 5, lineHeight: 15 },
  choiceWrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 7 },
  choiceScroll: { flexDirection: 'row', gap: 7, paddingRight: 10 },
  searchField: { minHeight: 46, borderWidth: 1, borderRadius: 10, paddingHorizontal: 12, flexDirection: 'row', alignItems: 'center', gap: 8 },
  searchFieldInput: { flex: 1, minWidth: 0, minHeight: 44, fontSize: 14, fontFamily: 'Inter_500Medium' },
  suggestBox: { borderWidth: 1, borderRadius: 12, marginTop: 6, paddingVertical: 4, overflow: 'hidden' },
  suggestRow: { minHeight: 46, flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 10 },
  suggestAvatar: { width: 28, height: 28, borderRadius: 14, alignItems: 'center', justifyContent: 'center' },
  suggestAvatarText: { color: '#FFFFFF', fontSize: 10, fontFamily: 'Inter_700Bold' },
  suggestName: { fontSize: 13.5, fontFamily: 'Inter_600SemiBold' },
  suggestMeta: { fontSize: 11.5, fontFamily: 'Inter_400Regular', marginTop: 1 },
  choiceChip: { minHeight: 33, maxWidth: 200, borderWidth: 1, borderRadius: 17, paddingHorizontal: 11, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6 },
  choiceText: { fontSize: 11, fontFamily: 'Inter_600SemiBold' },
  colorChoices: { flexDirection: 'row', flexWrap: 'wrap', gap: 11 },
  colorChoice: { width: 25, height: 25, borderRadius: 13, alignItems: 'center', justifyContent: 'center', borderColor: 'transparent' },
  notesInput: { minHeight: 88, borderWidth: 1, borderRadius: 10, paddingHorizontal: 12, paddingVertical: 10, fontSize: 13, lineHeight: 19 },
  modalActions: { flexDirection: 'row', alignItems: 'center', justifyContent: 'flex-end', gap: 9, marginTop: 19 },
  primaryAction: { minHeight: 44, flex: 1, borderRadius: 10, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 15 },
  primaryButtonText: { fontSize: 13, fontFamily: 'Inter_600SemiBold' },
  secondaryButton: { minHeight: 44, borderRadius: 10, borderWidth: 1, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 14 },
  secondaryButtonText: { fontSize: 12, fontFamily: 'Inter_600SemiBold' },
  iconDangerButton: { width: 44, height: 44, borderRadius: 10, borderWidth: 1, alignItems: 'center', justifyContent: 'center' },
  dangerButton: { minHeight: 44, flex: 1, borderRadius: 10, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 15 },
  confirmBox: { borderRadius: 12, padding: 14, marginTop: 12 },
  confirmTitle: { fontSize: 14, fontFamily: 'Inter_700Bold' },
  confirmCopy: { fontSize: 12, marginTop: 4 },
  detailStatus: { marginBottom: 8, alignItems: 'flex-start' },
  infoRow: { minHeight: 53, borderTopWidth: 1, flexDirection: 'row', alignItems: 'center', gap: 11, paddingVertical: 10 },
  infoLabel: { fontSize: 10, marginBottom: 3 },
  detailValue: { fontSize: 13, fontFamily: 'Inter_500Medium', lineHeight: 19 },
  multilineValue: { lineHeight: 20 },
  rejectionBox: { padding: 12, borderRadius: 10, marginTop: 9 },
  rejectRoot: { flex: 1, justifyContent: 'center', paddingHorizontal: 20 },
  rejectScroll: { flexGrow: 0, maxHeight: '88%' },
  rejectScrollContent: { justifyContent: 'center' },
  rejectCard: { maxWidth: 500, width: '100%', alignSelf: 'center', borderWidth: 1, borderRadius: 18, padding: 19 },
});
