/** My Schedule: upcoming calendar events by day, loaded two weeks at a time up to a year ahead. */
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, ChevronRight, ExternalLink, ShieldAlert } from 'lucide-react';
import ExtensionActionFooter from './components/ExtensionActionFooter';
import { useActionPanel } from './components/ActionPanel';
import type { CalendarAccessStatus, CalendarAgendaEvent, CalendarEventsResult } from '../types/electron';

const PAGE_DAYS = 14;
const HORIZON_DAYS = 365;
const PRIVACY_URL = 'x-apple.systempreferences:com.apple.preference.security?Privacy_Calendars';
const DENIED: CalendarAccessStatus[] = ['not-determined', 'denied', 'restricted', 'write-only'];

const midnight = (date: Date, days = 0) => new Date(date.getFullYear(), date.getMonth(), date.getDate() + days);
const parse = (value: string) => { const d = new Date(value); return Number.isNaN(d.getTime()) ? new Date() : d; };
const keyOf = (e: CalendarAgendaEvent) => `${e.id}:${e.start}:${e.end}`;
const sameDay = (a: Date, b: Date) => a.toDateString() === b.toDateString();
const fmt = (date: Date, options: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat(undefined, options).format(date);
const merge = (a: CalendarAgendaEvent[], b: CalendarAgendaEvent[]) =>
  [...new Map([...a, ...b].map((e) => [keyOf(e), e])).values()].sort((x, y) => parse(x.start).getTime() - parse(y.start).getTime());

function eventTime(e: CalendarAgendaEvent): string {
  if (e.isAllDay) return 'All day';
  const time = { hour: 'numeric', minute: '2-digit' } as const;
  return `${fmt(parse(e.start), time)} - ${fmt(parse(e.end), time)}`;
}

function untilStart(e: CalendarAgendaEvent): string {
  const minutes = Math.round((parse(e.start).getTime() - Date.now()) / 60000);
  if (minutes <= 0) return 'Now';
  if (minutes < 60) return `In ${minutes} min`;
  const [h, m] = [Math.floor(minutes / 60), minutes % 60];
  if (h < 24) return m > 0 ? `In ${h}h ${m}m` : `In ${h}h`;
  return h % 24 > 0 ? `In ${Math.floor(h / 24)}d ${h % 24}h` : `In ${Math.floor(h / 24)}d`;
}

const ScheduleExtension: React.FC<{ onClose: () => void }> = ({ onClose }) => {
  const today = useMemo(() => midnight(new Date()), []);
  const horizon = useMemo(() => midnight(today, HORIZON_DAYS), [today]);
  const [events, setEvents] = useState<CalendarAgendaEvent[]>([]);
  const [query, setQuery] = useState('');
  const [loadedUntil, setLoadedUntil] = useState(() => midnight(today, PAGE_DAYS));
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [access, setAccess] = useState<CalendarAccessStatus>('unknown');
  const [loading, setLoading] = useState({ initial: true, more: false });
  const listRef = useRef<HTMLDivElement>(null);

  const accept = (result: Pick<CalendarEventsResult, 'accessStatus' | 'error'>) => {
    setAccess(result.accessStatus);
    if (result.error) console.warn('[Schedule]', result.error);
  };
  const fetchRange = (start: Date, end: Date) => window.electron.getCalendarEvents({ start: start.toISOString(), end: end.toISOString() });

  useEffect(() => {
    void (async () => {
      try {
        const permission = await window.electron.ensureCalendarAccess({ prompt: true });
        accept(permission);
        if (!permission.granted) return;
        const result = await fetchRange(today, midnight(today, PAGE_DAYS));
        accept(result);
        setEvents(result.granted ? merge([], result.events) : []);
      } catch (error) {
        console.error('Failed to load calendar events:', error);
      } finally {
        setLoading((l) => ({ ...l, initial: false }));
      }
    })();
  }, []);

  const loadMore = async () => {
    if (loading.initial || loading.more || loadedUntil >= horizon) return;
    setLoading((l) => ({ ...l, more: true }));
    try {
      const next = midnight(loadedUntil, PAGE_DAYS);
      const result = await fetchRange(loadedUntil, next);
      accept(result);
      if (result.granted) { setEvents((current) => merge(current, result.events)); setLoadedUntil(next); }
    } catch (error) {
      console.error('Failed to load more events:', error);
    } finally {
      setLoading((l) => ({ ...l, more: false }));
    }
  };

  const denied = DENIED.includes(access);
  const rows = useMemo(() => {
    const tokens = query.toLowerCase().split(/\s+/).filter(Boolean);
    return events.filter((e) => { const text = [e.title, e.calendarName, e.location, e.notes].join(' ').toLowerCase(); return tokens.every((t) => text.includes(t)); });
  }, [events, query]);
  const groups = useMemo(() => {
    const out: Array<{ key: string; date: Date; items: CalendarAgendaEvent[] }> = [];
    for (const e of rows) {
      const date = parse(e.start);
      const last = out[out.length - 1];
      if (last && sameDay(last.date, date)) last.items.push(e); else out.push({ key: date.toDateString(), date, items: [e] });
    }
    return out;
  }, [rows]);

  useEffect(() => setSelectedIndex((i) => Math.min(i, Math.max(0, rows.length - 1))), [rows.length]);
  useEffect(() => {
    const el = listRef.current?.querySelector<HTMLElement>(`[data-index="${selectedIndex}"]`);
    const box = listRef.current?.getBoundingClientRect();
    const rect = el?.getBoundingClientRect();
    if (!el || !box || !rect) return;
    if (rect.top < box.top) el.scrollIntoView({ block: 'start', behavior: 'smooth' });
    else if (rect.bottom > box.bottom) el.scrollIntoView({ block: 'end', behavior: 'smooth' });
  }, [selectedIndex]);
  // Keep paging until something shows or the list fills the view (events may start weeks out).
  useEffect(() => {
    if (loading.initial || loading.more || denied || loadedUntil >= horizon) return;
    const list = listRef.current;
    if (!groups.length || (list && list.scrollHeight <= list.clientHeight + 48)) void loadMore();
  }, [groups.length, loading, denied, loadedUntil]);

  const openCalendar = () => window.electron.runAppleScript('tell application "Calendar" to activate');
  const panel = useActionPanel(denied
    ? [{ title: 'Open Calendar Privacy Settings', icon: <ShieldAlert className="w-4 h-4" />, execute: () => window.electron.openUrl(PRIVACY_URL) }]
    : [{ title: 'Open in Calendar', icon: <ExternalLink className="w-4 h-4" />, shortcut: ['↩'], execute: openCalendar }]);

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (panel.handleKey(e) || panel.open) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); setSelectedIndex((i) => Math.min(Math.max(i + (e.key === 'ArrowDown' ? 1 : -1), 0), Math.max(0, rows.length - 1))); }
    else if (e.key === 'Enter') { e.preventDefault(); if (!denied && rows[selectedIndex]) void openCalendar(); }
    else if (e.key === 'Escape' || (e.key === 'Backspace' && !query)) { e.preventDefault(); onClose(); }
  };

  const todays = events.filter((e) => sameDay(parse(e.start), today));
  const next = events.find((e) => parse(e.end).getTime() >= Date.now());
  const center = (content: React.ReactNode, className = '') => <div className={`flex items-center justify-center h-full text-[var(--text-muted)] ${className}`}>{content}</div>;
  const summary = (title: string, text: string, className = '') => (
    <div className={`px-5 py-2.5 min-w-0 ${className}`}>
      <div className="text-[10px] uppercase tracking-wide text-[var(--text-muted)] font-semibold">{title}</div>
      <div className="mt-1 text-[13px] leading-5 text-[var(--text-secondary)] whitespace-normal break-words">{text}</div>
    </div>
  );
  let index = 0;

  return (
    <div className="w-full h-full flex flex-col relative" onKeyDown={onKeyDown} tabIndex={-1}>
      <div className="drag-region flex items-center gap-3 px-5 py-3.5 border-b border-[var(--ui-divider)]">
        <button onClick={onClose} tabIndex={-1} title="Back" className="text-[var(--text-subtle)] hover:text-[var(--text-muted)] transition-colors flex-shrink-0 focus:outline-none focus-visible:outline-none focus:ring-0 focus-visible:ring-0"><ArrowLeft className="w-4 h-4" /></button>
        <input type="text" placeholder="Filter by title..." value={query} onChange={(e) => setQuery(e.target.value)} autoFocus
          className="flex-1 bg-transparent border-none outline-none text-[var(--text-primary)] placeholder:text-[color:var(--text-muted)] text-[15px] font-medium tracking-[0.005em]" />
      </div>
      <div className="grid grid-cols-2 gap-0 border-b border-[var(--ui-divider)]">
        {summary('Today', todays.length ? `${todays[0].title}${todays.length > 1 ? ` +${todays.length - 1} more` : ''}` : 'There is nothing today.', 'border-r border-[var(--ui-divider)]')}
        {summary('Upcoming', next ? `${next.title} · ${untilStart(next)}` : 'Nothing upcoming right now.')}
      </div>
      <div ref={listRef} onScroll={(e) => { const c = e.currentTarget; if (c.scrollHeight - c.scrollTop - c.clientHeight < 120) void loadMore(); }} className="flex-1 min-h-0 w-full overflow-y-auto custom-scrollbar">
        {loading.initial ? center(<p className="text-sm">Loading schedule...</p>)
          : denied ? center(<div className="text-center"><ShieldAlert className="w-5 h-5 mx-auto mb-3 text-[var(--text-subtle)]" /><p className="text-sm">Calendar access is required.</p></div>, 'px-6')
            : !rows.length ? center(<p className="text-sm px-6 text-center">{loading.more ? 'Searching for upcoming events...' : query.trim() ? 'No events match that title.'
              : loadedUntil < horizon ? 'Searching for upcoming events...' : 'There is nothing up on your calendar right now.'}</p>) : (
              <div className="p-2 space-y-2">
                {groups.map((group) => (
                  <div key={group.key}>
                    <div className="px-2 py-1 text-[10px] uppercase tracking-wide text-white/45 font-semibold">
                      {sameDay(group.date, today) ? 'Today' : sameDay(group.date, midnight(today, 1)) ? 'Tomorrow' : fmt(group.date, { weekday: 'short', month: 'short', day: 'numeric' })}
                    </div>
                    <div className="space-y-1">
                      {group.items.map((event) => {
                        const i = index++;
                        const color = event.calendarColor || 'rgba(255,255,255,0.35)';
                        return (
                          <div key={keyOf(event)} data-index={i} onClick={() => setSelectedIndex(i)} onMouseEnter={() => setSelectedIndex(i)} onDoubleClick={() => void openCalendar()}
                            className={`px-2.5 py-2 rounded-md border cursor-pointer transition-colors ${i === selectedIndex
                              ? 'bg-[var(--launcher-card-selected-bg)] border-[var(--launcher-card-border)]' : 'border-transparent hover:border-[var(--launcher-card-border)] hover:bg-[var(--launcher-card-hover-bg)]'}`}>
                            <div className="flex items-start gap-2 min-w-0">
                              <div className="w-4 h-4 rounded-full border flex-shrink-0" style={{ borderColor: color, boxShadow: `inset 0 0 0 1px ${color}` }} />
                              <div className="min-w-0 flex-1">
                                <div className="text-[var(--text-secondary)] text-[13px] leading-5 whitespace-normal break-words">{event.title}</div>
                                <div className="text-[var(--text-muted)] text-[11px] leading-4 whitespace-normal break-words">{eventTime(event)}</div>
                              </div>
                              <ChevronRight className="w-3.5 h-3.5 text-[var(--text-muted)] flex-shrink-0 mt-1" />
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                ))}
                {loading.more && <div className="px-2 py-2 text-[11px] text-[var(--text-muted)]">Loading more days...</div>}
              </div>
            )}
      </div>
      <ExtensionActionFooter
        leftContent={<span className="truncate">{denied ? 'Calendar access required' : !rows.length ? 'My Schedule' : fmt(rows[selectedIndex] ? parse(rows[selectedIndex].start) : today, { month: 'short', day: 'numeric' })}</span>}
        primaryAction={denied ? undefined : { label: 'Open in Calendar', onClick: () => void openCalendar(), shortcut: ['↩'] }}
        actionsButton={{ label: 'Actions', onClick: () => panel.setOpen(true), shortcut: ['⌘', 'K'] }} />
      {panel.panel}
    </div>
  );
};

export default ScheduleExtension;
