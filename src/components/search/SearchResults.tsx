import { useEffect, useMemo, useRef, useState, type MutableRefObject } from 'react';
import type { UseTimelineReturn } from '../../hooks/useTimeline';
import { eventName, eventSearchFields, eventSelectId, eventStart, placeLines, repeatText, webAddress, whenText } from '../../lib/calendar';
import { isMissed, isUnanswered } from '../../lib/calls';
import { formatDate, formatDuration } from '../../lib/dates';
import { formatPhone } from '../../lib/people';
import { albumCount, isFolder } from '../../lib/photoAlbums';
import { plural, whatsIn } from '../../lib/saveData';
import { fieldsText, hasWholeWords, haystack, matchesTerms, parseQuery, searchText, wordStartsFirst, type Haystack } from '../../lib/search';
import { cantRead, goTo, type GoTo } from '../../lib/goTo';
import { ORDER, PER_GROUP, quickKindsIn, steadyResults, type EventResult, type Result, type ResultGroup, type ResultType } from '../../lib/steadyResults';
import { messageSender, whatsAppSender } from '../../lib/timelineExport';
import { EventDetails } from '../explore/CalendarExplorer';
import EmptyState from '../shared/EmptyState';
import Highlight from '../shared/Highlight';
import OrganicLoader from '../shared/OrganicLoader';
import { CameraIcon, ChevronRightIcon, ContactIcon, HomeIcon, LinesIcon, PeopleIcon, SearchIcon, SettingsIcon } from '../shared/Icons';
import TimelineEntryCard from '../timeline/TimelineEntryCard';
import { TYPE_COLORS } from '../timeline/TimelineTypeChips';
import { linkCards, peopleIn } from '../people/gather';
import FoundMessage, { saidIn } from './FoundMessage';
import GoodToKnow, { goToBackup } from './GoodToKnow';
import { DATA_SECTIONS, sectionFor, type ExploreContext, type Icon, type Tab } from '../explore/sections';

const KIND: Record<ResultType, { one: string; many: string; tab: Tab }> = {
  note: { one: 'Note', many: 'Notes', tab: 'notes' },
  calendar: { one: 'Event', many: 'Calendar', tab: 'calendar' },
  message: { one: 'Message', many: 'Messages', tab: 'messages' },
  whatsapp: { one: 'WhatsApp message', many: 'WhatsApp', tab: 'whatsapp' },
  voicemail: { one: 'Voicemail', many: 'Voicemail', tab: 'voicemail' },
  call: { one: 'Call', many: 'Calls', tab: 'calls' },
  photo: { one: 'Photo', many: 'Photos', tab: 'photos' },
  browser: { one: 'Web page', many: 'Web history', tab: 'browser_history' },
};
const COLORS: Record<ResultType, string> = { ...TYPE_COLORS, calendar: '#6a6fa3' };
const PEOPLE_SHOWN = 4;

// Each kind wears its section's icon and name. A kind whose section isn't
// registered (yet) falls back to Messages' icon and its own name, rather than
// taking the whole results page down.
function iconFor(type: ResultType): Icon {
  return DATA_SECTIONS.find(s => s.id === KIND[type].tab)?.icon ?? LinesIcon;
}

function labelFor(type: ResultType): string {
  return DATA_SECTIONS.find(s => s.id === KIND[type].tab)?.label ?? KIND[type].many;
}

/** A title and the line that matched, for one result. */
function describe(e: Result): { title: string; text: string } {
  switch (e.type) {
    // In a group, who said it
    case 'message':
    case 'whatsapp': {
      const by = e.message ? messageSender(e.message) : whatsAppSender(e.whatsapp!), said = saidIn(e);
      return { title: (e.message ?? e.whatsapp)!.conversationName, text: by && said ? `${by}: ${said}` : said };
    }
    case 'calendar': {
      const { event } = e;
      return { title: eventName(event), text: [...new Set([...placeLines(event), event.notes, webAddress(event.url), webAddress(event.conference_url)])].filter(Boolean).join(' · ') };
    }
    case 'note': return { title: e.note!.title || 'Untitled', text: e.note!.body || e.note!.bodyPreview };
    case 'voicemail': return { title: e.contactName ?? formatPhone(e.voicemail!.phoneNumber), text: e.voicemail!.transcript || `Voicemail · ${formatDuration(e.voicemail!.duration)}` };
    case 'call': {
      const c = e.call!;
      // One that wasn't answered has no length to say
      return { title: e.contactName ?? '', text: isMissed(c) ? 'Missed call' : isUnanswered(c) ? 'Outgoing call, not answered'
        : `${c.direction === 'outgoing' ? 'Outgoing' : 'Incoming'} call · ${formatDuration(c.duration)}` };
    }
    case 'photo': return { title: e.photo!.filename, text: e.photo!.kind.replace('_', ' ') };
    case 'browser': return { title: e.browser!.title || e.browser!.url, text: e.browser!.domain };
  }
}

/** When it was; an event with its time, and whether it repeats: it's listed once, on the day it started. */
function when(e: Result): string {
  return e.type === 'calendar' ? [whenText(e.event), repeatText(e.event)].filter(Boolean).join(' · ') : formatDate(e.timestamp);
}

/** What it is and its day. A note is found by the day it was begun while Notes lists the last change, so it says which, and its folder. */
function KindAndDay({ e, query }: { e: Result; query: string }) {
  if (e.type === 'calendar' || !e.note) return <>{KIND[e.type].one} · {when(e)}</>;
  return <>{e.note.created ? 'Created' : 'Edited'} {when(e)}{e.note.folder && <> · <Highlight text={e.note.folder} query={query} /></>}</>;
}

/** A person, saved card or photo album that matches, opening their page, their card or the album. */
interface Hit {
  key: string;
  name: string;
  line: string;
  open: () => void;
  icon: Icon;
  round?: boolean;
}

interface Props {
  ctx: ExploreContext;
  timeline: UseTimelineReturn;
  query: string;
  /** The search box hands its arrow keys and Enter to the results. */
  keyRef: MutableRefObject<((e: React.KeyboardEvent<HTMLInputElement>) => void) | null>;
}

/** Every kind of record that matches, grouped, with a preview of the one picked. */
export default function SearchResults({ ctx, timeline, query, keyRef }: Props) {
  const [only, setOnly] = useState<ResultType | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [narrow, setNarrow] = useState(() => window.matchMedia('(max-width: 999px)').matches);

  useEffect(() => {
    const mq = window.matchMedia('(max-width: 999px)');
    const onChange = () => setNarrow(mq.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  // People you were in touch with, then saved cards that aren't one of them. They're first in the list, so nothing is
  // listed until they're known, with the albums and every kind that's read in a moment. What's found after that comes in below
  const { loadingTypes } = timeline;
  const { events, albums } = ctx.index;
  const everyone = useMemo(() => (quickKindsIn(loadingTypes) && events && albums ? peopleIn(ctx.index) : null), [ctx.index, loadingTypes, events, albums]);
  const reading = timeline.loading || everyone === null;
  const stillReading: ReadonlySet<ResultType> = loadingTypes;
  const allPeople = useMemo(() => everyone ?? [], [everyone]);
  const cards = everyone && ctx.index.addressBook;
  const { personOf } = useMemo(() => linkCards(allPeople, cards ?? []), [allPeople, cards]);
  const { openTab } = ctx;
  const terms = useMemo(() => parseQuery(query), [query]);
  const people = useMemo((): Hit[] => {
    const found = new Map<unknown, Haystack>(); // the people and cards that match, and by what
    const look = (who: unknown, ...fields: (string | null)[]) => {
      const hay = fieldsText(fields);
      if (!found.has(who) && matchesTerms(hay, terms)) found.set(who, hay);
    };
    for (const p of allPeople) if (!p.isGroup) look(p, p.name, ...p.numbers, ...p.ids);
    // A card that's someone you were in touch with finds them, even by a number only the card has
    for (const c of cards ?? []) look(personOf.get(c.id) ?? c, c.display_name, c.organization, ...c.phones, ...c.emails);
    const hits = [
      ...allPeople.filter(p => found.has(p)).map(p => ({
        key: `p:${p.key}`, name: formatPhone(p.name), icon: PeopleIcon, round: true, hay: found.get(p)!,
        line: whatsIn(p.counts),
        open: () => openTab('people', { person: p.identifier }),
      })),
      ...(cards ?? []).filter(c => found.has(c)).map(c => ({
        key: `c:${c.id}`, name: c.display_name, icon: ContactIcon, round: true, hay: found.get(c)!,
        line: ['Address book', c.organization, c.phones[0] ?? c.emails[0]].filter(Boolean).join(' · '),
        open: () => openTab('contacts', { contactId: c.id }),
      })),
    ];
    return wordStartsFirst(hits, hit => hit.hay, terms);
  }, [allPeople, cards, personOf, terms, openTab]);

  // Only by whole words: "hal" is someone, not the Halloween album. Favorites and Hidden are among the screens (goTo)
  const albumHits = useMemo((): Hit[] => (albums ?? [])
    .filter(a => a.kind !== 'smart' && !isFolder(a) && hasWholeWords(a.title, query))
    .map(a => ({
      key: `a:${a.id}`, name: a.title, icon: CameraIcon,
      line: `Album · ${plural(albumCount(a), 'photo')}`,
      open: () => openTab('photos', { albumId: a.id }),
    })), [albums, query, openTab]);

  // Newest first, as everything else is listed
  const allEvents = useMemo((): EventResult[] => (events ?? [])
    .map(event => ({ id: eventSelectId(event), type: 'calendar' as const, event, hay: haystack(eventSearchFields(event)) }))
    .sort((a, b) => (eventStart(b.event)?.getTime() ?? 0) - (eventStart(a.event)?.getTime() ?? 0)), [events]);

  // The groups on the screen keep their places until the words change, and their rows until another kind is picked too
  const shown = useRef<{ words: string; only: ResultType | null; groups: ResultGroup[] }>({ words: '', only: null, groups: [] });
  const found = useMemo((): Result[] => {
    const terms = parseQuery(timeline.filters.searchQuery);
    if (terms.length === 0) return [];
    return wordStartsFirst(
      [...allEvents.filter(e => matchesTerms(e.hay, terms)), ...timeline.filteredEntries], e => (e.type === 'calendar' ? e.hay : searchText(e)), terms,
    );
  }, [allEvents, timeline.filteredEntries, timeline.filters.searchQuery]);
  const groups = useMemo(() => {
    const words = timeline.filters.searchQuery, was = shown.current;
    const before = words !== was.words ? [] : only === was.only ? was.groups : was.groups.map(g => ({ ...g, rows: [] }));
    const groups = everyone ? steadyResults(found, loadingTypes, before) : [];
    shown.current = { words, only, groups };
    return groups;
  }, [found, timeline.filters.searchQuery, loadingTypes, everyone, only]);

  // The one an arrow key went to, which Enter opens
  const byKey = useRef<string | null>(null);
  useEffect(() => { setOnly(null); setSelectedId(null); byKey.current = null; }, [query]);

  // Screens and things the app does, or can't, when that's what the words name. Above the results
  const { data, overview, notInBackup, openSettings } = ctx;
  const places = useMemo(() => goTo(query, goToBackup({ data, overview, notInBackup })), [query, data, overview, notInBackup]);
  const openPlace = ({ tab, opts }: GoTo) => (tab === 'settings' ? openSettings() : tab && openTab(tab, opts));

  const visible = groups.filter(g => !only || g.type === only).map(g => (only ? g : { ...g, rows: g.rows.slice(0, PER_GROUP) }));
  const listed = visible.flatMap(g => g.rows);
  const selected = listed.find(e => e.id === selectedId) ?? listed[0] ?? null;
  // What a search can't find in, or not all of it
  const unread = [
    ...ORDER.filter(t => (t === 'calendar' ? ctx.index.eventsProblem : timeline.errors?.[t])).map(t => KIND[t].many),
    ...(ctx.index.addressBookProblem ? ['Address book'] : []),
  ];
  const nothing = listed.length === 0 && people.length === 0 && albumHits.length === 0;
  // "Go to" with nothing else is in the middle of the screen, but not once it has been where results come in below it
  const listedFor = useRef<string | null>(null);
  if (nothing ? reading && places.length > 0 : timeline.filters.searchQuery === query) listedFor.current = query;

  function open(e: Result) {
    // The screen opens filtered to the same words, on the record that was picked
    openTab(KIND[e.type].tab, { ...(e.type === 'calendar' ? { event: e.event } : { select: e }), keepQuery: true });
  }

  // ↑ and ↓ in the search box move through the results, from the top one on; Enter opens the one they went to, and
  // nothing before that: people press it after typing, as in any search
  const resultsRef = useRef<HTMLDivElement>(null);
  keyRef.current = (e) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      // Nothing but a screen, a person or an album: they're buttons, so to the first one
      if (!selected) return resultsRef.current?.querySelector('button')?.focus();
      const next = selected.id !== selectedId ? selected
        : listed[Math.max(0, Math.min(listed.length - 1, listed.indexOf(selected) + (e.key === 'ArrowDown' ? 1 : -1)))];
      setSelectedId(next.id);
      byKey.current = next.id;
      document.getElementById(`result-${next.id}`)?.scrollIntoView({ block: 'nearest' });
    } else if (e.key === 'Enter' && selected && selected.id === byKey.current) {
      e.preventDefault();
      open(selected);
    }
  };
  useEffect(() => () => { keyRef.current = null; }, [keyRef]);

  // No number until all of it is read, as on the Timeline
  const chip = (label: string, n: number | null, on: boolean, onClick: () => void, color?: string) => (
    <button
      key={label}
      onClick={onClick}
      aria-pressed={on}
      className={`h-9 px-4 rounded-full border text-sm flex items-center gap-2 transition-colors whitespace-nowrap ${
        on ? 'border-text-primary bg-text-primary text-base font-medium' : 'border-rule text-text-secondary hover:bg-surface'
      }`}
      style={on ? { color: 'var(--bg-base)' } : undefined}
    >
      {color && <span className="w-2.5 h-2.5 rounded-full" style={{ background: color }} />}
      {label}
      {n !== null && <span className={on ? 'opacity-80' : 'text-text-tertiary'}>{n.toLocaleString()}</span>}
    </button>
  );

  const heading = 'font-mono text-[11.5px] tracking-[0.08em] uppercase text-text-tertiary px-5 pt-3 pb-1';
  const screens = places.filter(p => !p.answer);
  const goToList = places.length > 0 && (
    <section data-go-to>
      {screens.length > 0 && <h2 className={heading}>Go to</h2>}
      {screens.map(place => {
        const I = place.tab === 'settings' ? SettingsIcon : place.tab && sectionFor(place.tab)?.icon || HomeIcon;
        return (
          <button key={place.id} onClick={() => openPlace(place)} className="w-full px-5 py-2.5 flex items-center gap-3 text-left hover:bg-surface">
            <span className="w-9 h-9 rounded-[10px] bg-accent-wash flex items-center justify-center flex-shrink-0">
              <I size={18} className="text-accent" />
            </span>
            <span className="flex-1 min-w-0">
              <span className="block text-sm font-medium text-text-primary">{place.label}</span>
              <span className="block text-xs text-text-secondary">{place.line}</span>
            </span>
            <ChevronRightIcon size={18} className="text-text-tertiary" />
          </button>
        );
      })}
      {/* Something OpenExtract can't do: to read, with a link when a screen helps */}
      {places.filter(p => p.answer).map(place => (
        <div key={place.id} data-answer={place.id}>
          <h2 className={heading}>Good to know</h2>
          <div className="px-5 py-2.5"><GoodToKnow answer={place} onOpen={openPlace} /></div>
        </div>
      ))}
    </section>
  );

  const hitRow = (hit: Hit) => (
    <button key={hit.key} onClick={hit.open} className="w-full px-5 py-2.5 flex items-center gap-3 text-left hover:bg-surface">
      <span className={`w-9 h-9 ${hit.round ? 'rounded-full' : 'rounded-[10px]'} bg-sand flex items-center justify-center flex-shrink-0`}>
        <hit.icon size={18} className="text-text-secondary" />
      </span>
      <span className="flex-1 min-w-0">
        <span className="block text-sm font-medium text-text-primary truncate"><Highlight text={hit.name} query={query} /></span>
        <span className="block text-xs text-text-tertiary truncate">{hit.line}</span>
      </span>
      <ChevronRightIcon size={18} className="text-text-tertiary" />
    </button>
  );

  const nothingElse = <p className="px-5 text-sm text-text-secondary">Nothing else matches "{query}" in this backup.</p>;

  return (
    <div className="h-full flex flex-col">
      <div className="px-6 py-3 border-b border-rule flex items-center gap-2 overflow-x-auto">
        {chip('All', reading ? null : found.length + people.length + albumHits.length, only === null, () => setOnly(null))}
        {groups.map(g => chip(KIND[g.type].many, stillReading.has(g.type) ? null : g.count, only === g.type, () => setOnly(g.type), COLORS[g.type]))}
        {reading && (
          <span className="ml-2 text-sm text-text-tertiary whitespace-nowrap">Still reading the backup, more may appear…</span>
        )}
        {!timeline.loading && unread.length > 0 && (
          <span role="status" className="ml-2 text-sm text-text-secondary whitespace-nowrap">Not everything could be read: {unread.join(', ')}</span>
        )}
      </div>

      {nothing && listedFor.current !== query ? (
        places.length > 0 ? (
          <div ref={resultsRef} className="flex-1 overflow-y-auto py-6">
            <div className="max-w-xl mx-auto flex flex-col gap-4">
              {goToList}
              {nothingElse}
            </div>
          </div>
        ) : reading
          ? <div className="flex-1 flex items-center justify-center text-accent"><OrganicLoader size={72} /></div>
          : <EmptyState icon={SearchIcon} title={`Nothing matches "${query}"`} detail={cantRead(query) ?? 'Try fewer words, or another word from the message, note or name.'} />
      ) : (
        <div className="flex-1 flex min-h-0">
          {/* Results, grouped by kind */}
          <div ref={resultsRef} className={`${narrow ? 'flex-1' : 'w-[440px] flex-shrink-0 border-r border-rule'} overflow-y-auto py-2`}>
            {!only && goToList}
            {!only && people.length > 0 && (
              <section>
                <h2 className="font-mono text-[11.5px] tracking-[0.08em] uppercase text-text-tertiary px-5 pt-3 pb-1">People · {people.length}</h2>
                {people.slice(0, PEOPLE_SHOWN).map(hitRow)}
              </section>
            )}
            {!only && albumHits.length > 0 && <section data-albums>{albumHits.map(hitRow)}</section>}
            {visible.map(g => {
              const I = iconFor(g.type);
              const whole = !stillReading.has(g.type);
              return (
                <section key={g.type}>
                  <h2 className="font-mono text-[11.5px] tracking-[0.08em] uppercase text-text-tertiary px-5 pt-4 pb-1">
                    {KIND[g.type].many}{whole && ` · ${g.count.toLocaleString()}`}
                  </h2>
                  {g.rows.map(e => {
                    const d = describe(e);
                    const on = selected?.id === e.id;
                    return (
                      <button
                        key={e.id}
                        id={`result-${e.id}`}
                        onClick={() => (narrow ? open(e) : setSelectedId(e.id))}
                        onDoubleClick={() => open(e)}
                        aria-current={on ? 'true' : undefined}
                        className={`w-full px-5 py-2.5 flex gap-3 text-left transition-colors ${on ? 'bg-accent-wash' : 'hover:bg-surface'}`}
                      >
                        <span className="w-9 h-9 rounded-[10px] bg-sand flex items-center justify-center flex-shrink-0" style={{ color: COLORS[g.type] }}>
                          <I size={18} />
                        </span>
                        <span className="flex-1 min-w-0">
                          <span className="block text-sm font-medium text-text-primary truncate"><Highlight text={d.title} query={query} /></span>
                          <span className="block text-sm text-text-secondary truncate"><Highlight text={d.text} query={query} around={30} /></span>
                          <span className="block text-xs text-text-tertiary"><KindAndDay e={e} query={query} /></span>
                        </span>
                      </button>
                    );
                  })}
                  {!only && g.count > PER_GROUP && (
                    <button onClick={() => setOnly(g.type)} className="pl-[68px] pr-5 py-1.5 text-sm text-accent font-medium hover:underline">
                      Show all{whole && ` ${g.type === 'calendar' ? plural(g.count, 'event') : whatsIn({ [g.type]: g.count })}`}
                    </button>
                  )}
                </section>
              );
            })}
            {!only && people.length > PEOPLE_SHOWN && (
              <p className="px-5 pt-4 text-sm text-text-tertiary">
                {plural(people.length - PEOPLE_SHOWN, 'more person', 'more people')} match. Add a word to narrow it down.
              </p>
            )}
            {/* Where what's found next comes in */}
            {reading ? <div data-more-coming className="flex justify-center py-6 text-accent"><OrganicLoader size={56} /></div>
              : nothing && <div className="pt-4">{nothingElse}</div>}
          </div>

          {/* Preview of the selected result */}
          {!narrow && (
            <div className="flex-1 min-w-0 overflow-y-auto px-8 py-6">
              {selected && (() => {
                const d = describe(selected);
                return (
                  <div className="max-w-2xl flex flex-col gap-4">
                    <div className="flex items-start gap-3">
                      <div className="flex-1 min-w-0">
                        <div className="text-sm text-text-tertiary">{selected.type === 'calendar' ? KIND.calendar.one : <KindAndDay e={selected} query={query} />}</div>
                        <h2 className="text-2xl text-text-primary mt-1"><Highlight text={d.title} query={query} /></h2>
                      </div>
                      <button onClick={() => open(selected)} className="hearth-primary-btn flex-shrink-0">
                        Open in {labelFor(selected.type)}
                        <ChevronRightIcon size={18} className="text-white" />
                      </button>
                    </div>
                    {selected.type === 'note' && d.text && (
                      <div className="hearth-card p-5 text-[17px] leading-relaxed whitespace-pre-wrap text-text-primary">
                        <Highlight text={d.text} query={query} />
                      </div>
                    )}
                    {selected.type === 'calendar' ? <EventDetails event={selected.event} query={query} />
                      : selected.type === 'message' || selected.type === 'whatsapp'
                        ? <FoundMessage found={selected} entries={ctx.index.entries} query={query} udid={ctx.udid} onOpen={() => open(selected)} />
                        : <TimelineEntryCard entry={selected} udid={ctx.udid} />}
                  </div>
                );
              })()}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
