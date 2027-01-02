import { useCallback, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useTimeline } from '../../hooks/useTimeline';
import type { TimelineEntry, TimelineEntryType } from '../../types/timeline';
import { byName, formatPhone } from '../../lib/people';
import { matches } from '../../lib/search';
import { formatDate } from '../../lib/dates';
import { chatDates, thatMatch } from '../../lib/chatDates';
import { personExportSpec, plural, savePerson, savePersonPictures, type ConversationFormat, type RecordFormat } from '../../lib/saveData';
import { useGrowingList } from '../../hooks/useGrowingList';
import { useListKeys } from '../../hooks/useListKeys';
import { useSaid } from '../../hooks/useSaid';
import { useSaveAction } from '../../hooks/useSaveAction';
import Highlight from '../shared/Highlight';
import EmptyState from '../shared/EmptyState';
import { ReportProblemButton } from '../shared/Feedback';
import OrganicLoader from '../shared/OrganicLoader';
import SaveDialog, { CHAT_FORMATS, RECORD_FORMATS, SaveButton, Steady } from '../shared/SaveDialog';
import DateRange from '../shared/DateRange';
import { SearchField } from '../shared/PageHeader';
import { CallIcon, CameraIcon, ChevronRightIcon, ContactIcon, NoteIcon, PeopleIcon, LinesIcon, VoicemailIcon, WhatsAppIcon } from '../shared/Icons';
import EventStream from '../timeline/EventStream';
import type { ExploreContext } from '../explore/sections';
import { idKey, initials, linkCards, peopleIn, PERSON_KINDS, type Person } from './gather';
import {
  carriesPictures, countOf, kindChips, nothingBetween, picturesHold, picturesIn, saveChoices, savePersonHolds, savePersonLabel,
  savePersonTitle, streamTypes, whatsShown,
  type KindChip, type StreamKind,
} from './stream';

const KIND_ICON: Record<StreamKind, typeof LinesIcon> = {
  message: LinesIcon, whatsapp: WhatsAppIcon, call: CallIcon, voicemail: VoicemailIcon, photo: CameraIcon, note: NoteIcon,
};

// What can be missing from everyone's page when it couldn't be read, as the Timeline names it
const READ: Partial<Record<TimelineEntryType, string>> = { message: 'Messages', whatsapp: 'WhatsApp', call: 'Calls', voicemail: 'Voicemail', note: 'Notes' };

// What a group-like row is, under its name
function groupLine(p: Person): string {
  if (p.waChatType === 'broadcast') return 'WhatsApp broadcast list';
  if (p.waChatType === 'channel') return 'WhatsApp channel';
  return 'Group conversation';
}

function summary(p: Person): string {
  return PERSON_KINDS.filter(k => p.counts[k] > 0).map(k => countOf(k, p.counts[k])).join(' · ');
}

/**
 * Everything, or one kind of it: what the page shows, and so what Save saves. Over the stream, and
 * in the Save window, where picking one changes the page behind it as well.
 */
function KindPicker({ chips, picked, onPick, label, small = false }: {
  chips: KindChip[];
  picked: StreamKind | 'all';
  onPick: (kind: StreamKind | 'all') => void;
  label: string;
  small?: boolean;
}) {
  return (
    // As tall as a row of chips while there are none yet, so what's under it stays put
    <div role="radiogroup" aria-label={label} className={`flex flex-wrap gap-2 ${small ? '' : 'min-h-9'}`}>
      {chips.map(chip => {
        const on = picked === chip.kind;
        const Icon = chip.kind === 'all' ? null : KIND_ICON[chip.kind];
        return (
          <button
            key={chip.kind}
            type="button"
            role="radio"
            aria-checked={on}
            onClick={() => onPick(chip.kind)}
            title={chip.kind === 'photo' ? 'Photos sent in your messages and WhatsApp chats' : chip.kind === 'note' ? 'Notes you share over iCloud' : undefined}
            className={`${small ? 'h-8 px-3' : 'h-9 px-4'} rounded-full border text-sm flex items-center gap-2 transition-colors ${
              on ? 'border-accent bg-accent-wash text-text-primary font-medium' : 'border-rule text-text-secondary hover:bg-surface'
            }`}
          >
            {Icon && <Icon size={small ? 16 : 18} />}
            {/* As wide as it is in bold, picked or not, so the chips after it stay put */}
            <span
              data-label={chip.label}
              className="after:block after:h-0 after:overflow-hidden after:invisible after:font-medium after:content-[attr(data-label)]"
            >
              {chip.label}
            </span>
          </button>
        );
      })}
    </div>
  );
}

interface Props {
  ctx: ExploreContext;
  /** What the top search box holds; the list shows only people who match. */
  query: string;
  /** Who to open, by phone number or email. */
  person?: string;
  /** The dates to start from: a day opened from the Year view with someone picked. */
  days?: { from: string; to: string };
}

const ANY_DATE = { from: '', to: '' };

/**
 * Who you were in touch with, most first, and one page per person with
 * everything between you in one stream: messages, WhatsApp, calls, voicemail,
 * the photos sent in your chats and the notes you share. A search also lists the
 * saved cards that match, of people you were never in touch with.
 */
export default function PeopleView({ ctx, query, person, days }: Props) {
  const timeline = useTimeline(ctx.index);
  const cards = ctx.index.addressBook;
  const everyone = useMemo(() => peopleIn(ctx.index), [ctx.index]);
  const people = useMemo(() => everyone ?? [], [everyone]);
  const { cardOf, personOf } = useMemo(() => linkCards(people, cards ?? []), [people, cards]);
  const asked = person ? people.find(p => p.ids.has(idKey(person))) : undefined;
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  // What of theirs to show: one kind or everything, which dates, and words to find
  const [kinds, setKinds] = useState<StreamKind | 'all'>('all');
  const [range, setRange] = useState(days ?? ANY_DATE);
  const [within, setWithin] = useState('');
  const searchWithin = useDeferredValue(within);
  const [choosing, setChoosing] = useState(false);
  // In the Save window: the document format, or photos and videos only
  const [doc, setDoc] = useState<RecordFormat>('pdf');
  const [pictures, setPictures] = useState(false);
  const { busy, run } = useSaveAction('timeline');
  const listKeys = useListKeys();

  // The saved cards a search finds too, as in the search over everything: the card of someone you were in touch with
  // finds them, and any other is listed after them. "No one matches" stood there for people whose card is in the address book
  const found = useMemo(() => (query.trim() ? (cards ?? []).filter(c => matches(query, c.display_name, c.organization, ...c.phones, ...c.emails)) : []), [cards, query]);
  const saved = useMemo(() => found.filter(c => !personOf.has(c.id)).sort((a, b) => byName(a.display_name, b.display_name)), [found, personOf]);
  const byCard = new Set(found.map(c => personOf.get(c.id)?.key));
  const shown = people.filter(p => p.key === asked?.key || byCard.has(p.key) || matches(query, p.name, ...p.numbers, ...p.ids));
  // An address book can hold tens of thousands: they're drawn a part at a time
  const { shown: drawn, more, sentinelRef } = useGrowingList(saved.length, query, { pane: listKeys.ref });
  const individuals = shown.filter(p => !p.isGroup);
  const groups = shown.filter(p => p.isGroup);
  const selected = people.find(p => p.key === (selectedKey ?? asked?.key))
    ?? individuals[0] ?? groups[0] ?? null;
  const card = selected ? cardOf.get(selected.key) : undefined;

  // The Timeline does the matching: one person across phone numbers, emails and their address-book card.
  // Their identifier can change while the backup loads (a newer call from a number they also text from
  // an email), so the filter follows it as well as who's picked: otherwise the page would wait for good.
  const { setFilters } = timeline;
  useEffect(() => {
    if (!selected) return;
    setFilters({
      contactIdentifier: selected.identifier,
      types: streamTypes(kinds),
      searchQuery: searchWithin, dateFrom: range.from, dateTo: range.to,
    });
  }, [selected?.key, selected?.identifier, kinds, searchWithin, range.from, range.to, setFilters]);
  // Their chats are read before anyone else's, and nothing of them shows until all of it is there: someone
  // with 34,678 messages and 639 calls looked like someone with 639 calls
  const { readFirst, errors, loadingTypes, addressBookProblem } = ctx.index;
  // What's missing from everyone's page, and why: [what, why]. The address book has their names
  const unread = [
    ...(Object.keys(READ) as TimelineEntryType[]).flatMap(k => (errors[k] ? [[READ[k]!, errors[k]!]] : [])),
    ...(addressBookProblem ? [['Address book', addressBookProblem]] : []),
  ];
  useEffect(() => { if (selected) readFirst(selected.unread ?? []); }, [selected?.key, readFirst]);
  const whole = !!selected && !loadingTypes.has('note') && !selected.unread?.some(c => !errors[c.entry.type]);
  // Until the filter has caught up with who's picked, the Timeline's numbers are the whole backup's
  const ready = whole && timeline.filters.contactIdentifier === selected.identifier;
  const page = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => { if (page.current) page.current.scrollTop = 0; }, [selected?.key]);
  // How wide the page's own scroll bar is, when it has one: the top goes on under it, so Save stays in its corner
  const [bar, setBar] = useState(0);
  useLayoutEffect(() => { if (page.current) setBar(page.current.offsetWidth - page.current.clientWidth); });
  const dated = !!(range.from || range.to);
  // While dates are picked the row of kinds stays as tall as it was without them: with smaller numbers it can
  // need a line less, and the date boxes under it moved up between two clicks
  const kindsRow = useRef<HTMLDivElement>(null), wasTall = useRef({ at: '', height: 0 });
  const measureKinds = useRef(() => {});
  measureKinds.current = () => {
    const row = kindsRow.current;
    if (!row) return;
    const at = `${selected?.key} ${row.clientWidth}`;
    row.style.minHeight = dated && wasTall.current.at === at ? `${wasTall.current.height}px` : '';
    if (!dated && ready) wasTall.current = { at, height: row.offsetHeight };
  };
  useLayoutEffect(() => measureKinds.current());
  useEffect(() => {
    if (!kindsRow.current || typeof ResizeObserver === 'undefined') return;
    const resized = new ResizeObserver(() => measureKinds.current()); // a window made narrower draws nothing again by itself
    resized.observe(kindsRow.current);
    return () => resized.disconnect();
  }, [selected?.key]);
  const narrowed = kinds !== 'all' || dated || !!within.trim();

  function pick(p: Person) {
    setSelectedKey(p.key);
    showEverything();
  }

  function showEverything() {
    setKinds('all');
    setRange(ANY_DATE);
    setWithin('');
  }

  const name = selected ? formatPhone(selected.name) : '';
  const chips = ready ? kindChips(timeline.counts, kinds) : [];
  const choices = ready ? saveChoices(timeline.counts, kinds) : [];
  const label = ready ? savePersonLabel(timeline.counts, kinds, narrowed) : 'Save';
  const nothing = nothingBetween(name, { kind: kinds, dates: dated, within: searchWithin });

  // What a screen reader says by itself: how many people a search leaves, and whose page is open and what's on it,
  // which stands after everyone in the list. Not from behind the Save window
  const noOne = query ? `No one matches "${query}"` : 'No messages, WhatsApp chats, calls or voicemail in this backup';
  const everyoneCount = people.some(p => p.isGroup) ? `${people.length.toLocaleString()} people and groups` : plural(people.length, 'person', 'people');
  const said = useSaid([
    [!everyone ? null : shown.length + saved.length === 0 ? noOne : query
      ? `${shown.length.toLocaleString()} of ${everyoneCount}${saved.length > 0 ? ` and ${plural(saved.length, 'saved card')}` : ''} ${thatMatch(query)}` : everyoneCount],
    [!selected ? '' : !ready || choosing ? null : timeline.filteredEntries.length === 0 ? nothing : `${name}, ${whatsShown(timeline.counts, kinds)}`, selected?.key],
  ]);

  // Picking a kind keeps the dates and search, so each title counts what that kind would show
  function saveTitle(kind: StreamKind | 'all') {
    return savePersonTitle(name, timeline.counts, kind, kind !== 'all' || dated || !!within.trim());
  }

  // With the photos shown, people want the pictures: a file each, for a USB stick or the TV. A
  // document of the messages they came in is still there to pick
  function openSave() {
    setDoc('pdf');
    setPictures(kinds === 'photo');
    setChoosing(true);
  }
  function pickWhat(kind: StreamKind | 'all') {
    if (kind === 'photo') setPictures(true);
    else if (kinds === 'photo' || !carriesPictures(kind)) setPictures(false);
    setKinds(kind);
  }
  function pickFormat(format: ConversationFormat) {
    setPictures(format === 'pictures');
    if (format !== 'pictures') setDoc(format);
    else if (!carriesPictures(kinds)) setKinds('photo');
  }
  const pictureApps = picturesIn(timeline.counts, kinds);
  const picturesTitle = `Save photos and videos with ${name}`;
  const picturesSay = (apps: string[]) => picturesHold(apps, { group: !!selected?.isGroup, narrowed: dated || !!within.trim() });

  // What's shown is what's saved: everything, or what the chips, dates and
  // search leave, with every photo, video, voice message, document and
  // recording copied beside the file
  function save(format: ConversationFormat) {
    setChoosing(false);
    if (!selected || !ready) return;
    const entries = timeline.filteredEntries;
    const { dateFrom, dateTo, searchQuery } = timeline.filters;
    if (format === 'pictures') {
      // Of their chats, not only the messages Photos shows: those leave out videos, and photos the backup hasn't got
      const chats = timeline.everyKind.filter(e => kinds === 'all' || kinds === 'photo' || e.type === kinds);
      run(() => savePersonPictures(ctx.udid, name, chats, chatDates(dateFrom, dateTo).filter, { onlyThese: !!searchQuery.trim() }));
      return;
    }
    // Whole chats unless the dates, the search or Photos picked out some of their messages
    const onlyThese = !!(dateFrom || dateTo || searchQuery.trim()) || kinds === 'photo';
    const spec = personExportSpec(name, entries, { onlyThese });
    const title = label === 'Save everything' ? `Saved everything with ${name}`
      : kinds === 'photo' ? `Saved the photos with ${name}`
      : (saved: string) => `Saved ${saved} with ${name}`;
    run(() => savePerson(ctx.udid, spec, format, title));
  }

  const listRow = ({ key, name, line, on, open }: { key: string; name: string; line: ReactNode; on?: boolean; open: () => void }) => (
    <button
      key={key}
      data-list-row=""
      onClick={open}
      aria-current={on ? 'true' : undefined}
      className={`w-full px-4 py-2.5 flex items-center gap-3 text-left transition-colors ${on ? 'bg-accent-wash' : 'hover:bg-surface'}`}
    >
      <span
        aria-hidden="true"
        data-initials={initials(name)}
        className="w-10 h-10 rounded-full bg-sand flex items-center justify-center flex-shrink-0 text-sm font-medium text-text-secondary before:content-[attr(data-initials)]"
      />
      <span className="flex-1 min-w-0">
        <span className="block text-sm font-medium text-text-primary truncate"><Highlight text={formatPhone(name)} query={query} /></span>
        <span className="block text-xs text-text-secondary truncate">{line}</span>
      </span>
    </button>
  );
  const personRow = (p: Person) => listRow({ key: p.key, name: p.name, line: summary(p), on: selected?.key === p.key, open: () => pick(p) });
  const listHeading = 'font-mono text-[11.5px] tracking-[0.08em] uppercase text-text-tertiary px-4 pt-4 pb-1';

  // A message opens in its own thread, at that message (the same functions every render, so cards don't redraw)
  const { openTab } = ctx;
  const openWhatsApp = useCallback((entry: TimelineEntry) => openTab('whatsapp', { select: entry }), [openTab]);
  const openMessage = useCallback((entry: TimelineEntry) => openTab('messages', { select: entry }), [openTab]);

  return (
    <div className="h-full flex min-h-0">
      <span role="status" className="sr-only">{said}</span>
      {/* People */}
      <div className="w-[300px] flex-shrink-0 border-r border-rule flex flex-col">
        <div className="px-4 pt-4 pb-3 flex flex-col gap-3 border-b border-rule">
          <div className="flex items-baseline justify-between">
            <h1 className="text-2xl text-text-primary">People</h1>
            <span className="text-xs text-text-tertiary">Most in touch first</span>
          </div>
          <p className="text-sm text-text-secondary">
            Pick anyone to see everything between you: messages, WhatsApp, calls, voicemail, photos and shared notes. Save it all, or only the messages.
          </p>
          {unread.length > 0 && (
            <p role="alert" className="text-sm text-text-primary">
              {unread.length === 1 ? unread[0].join(': ') : `Not everything could be read: ${unread.map(([name]) => name).join(', ')}.`}{' '}
              <ReportProblemButton error={unread.map(u => u.join(': ')).join('\n')} area="people" />
            </p>
          )}
        </div>
        <div {...listKeys} className="flex-1 overflow-y-auto">
          {!everyone && (
            <div className="flex flex-col items-center gap-3 py-10 text-accent">
              <OrganicLoader size={56} />
              <span className="text-sm text-text-secondary">Gathering everyone…</span>
            </div>
          )}
          {individuals.map(personRow)}
          {groups.length > 0 && (
            <>
              <div className={listHeading}>Groups</div>
              {groups.map(personRow)}
            </>
          )}
          {saved.length > 0 && (
            <>
              <div className={listHeading}>Address book</div>
              {saved.slice(0, drawn).map(c => {
                // Where they work, and the number or address that matches, or else the first
                const reach = [...c.phones, ...c.emails].filter(x => x !== c.display_name);
                const line = [c.organization !== c.display_name && c.organization, reach.find(x => matches(query, x)) ?? reach[0]].filter(Boolean).join(' · ');
                return listRow({
                  key: `card:${c.id}`, name: c.display_name, line: <Highlight text={line} query={query} />,
                  open: () => ctx.openTab('contacts', { contactId: c.id }),
                });
              })}
              {more && <div ref={sentinelRef} className="h-px" />}
            </>
          )}
          {everyone && shown.length + saved.length === 0 && (
            <div className="px-4 py-6 text-sm text-text-secondary text-center">
              {noOne}
            </div>
          )}
        </div>
      </div>

      {/* One person. It scrolls as a whole only when there's no room for the top and some of the list: with large
          text in a small window the list was squeezed to nothing, and the dates lay below the edge, out of reach */}
      <div ref={page} className="flex-1 flex flex-col min-w-0 overflow-y-auto overflow-x-hidden">
        {!selected ? (
          everyone && <EmptyState icon={PeopleIcon} title="Pick someone to see everything with them" />
        ) : (
          <>
            <div className="flex-shrink-0 px-7 pt-5 pb-4 border-b border-rule flex flex-col gap-3" style={{ marginRight: -bar }}>
              {/* Who it is, with the buttons beside them when there's room and on a row above when there isn't: nothing
                  is cut short, and Save is in the same corner whoever is picked, however much there is to say about them */}
              <div className="flex flex-wrap-reverse items-end gap-x-6 gap-y-3">
                <div className="flex items-center gap-4 flex-[999_1_18rem] min-w-0">
                  <span
                    aria-hidden="true"
                    data-initials={initials(selected.name)}
                    className="w-14 h-14 rounded-full bg-accent-wash flex items-center justify-center flex-shrink-0 text-lg font-medium text-accent before:content-[attr(data-initials)]"
                  />
                  <div className="min-w-0">
                    <div className="hearth-eyebrow">{selected.isGroup ? 'Everything in' : 'Everything between you and'}</div>
                    <h2 className="text-2xl text-text-primary break-words">{name}</h2>
                    <div className="text-sm text-text-secondary">
                      <span className="whitespace-nowrap">{selected.isGroup ? groupLine(selected) : formatPhone(selected.identifier)}</span>
                      {selected.last && <> · <span className="whitespace-nowrap">last in touch {formatDate(selected.last)}</span></>}
                    </div>
                    {card && (
                      <button
                        onClick={() => ctx.openTab('contacts', { contactId: card.id })}
                        className="mt-1 inline-flex flex-wrap items-center gap-x-1.5 text-sm text-accent font-medium hover:underline text-left"
                      >
                        <ContactIcon size={16} />
                        {card.organization ? (
                          <>
                            <span className="whitespace-nowrap">In your address book</span>
                            {/* The arrow stays with the last word, never alone on a line */}
                            <span>· {card.organization.replace(/\s*\S+$/, '')} <span className="whitespace-nowrap">{card.organization.match(/\S+$/)?.[0]}<ChevronRightIcon size={16} className="inline align-[-3px]" /></span></span>
                          </>
                        ) : (
                          <span className="whitespace-nowrap">In your address book<ChevronRightIcon size={16} className="inline align-[-3px]" /></span>
                        )}
                      </button>
                    )}
                  </div>
                </div>
                <div className="flex flex-row-reverse flex-wrap gap-2 flex-[1_1_25rem] min-w-0">
                  <SaveButton
                    primary
                    onClick={openSave}
                    busy={busy}
                    disabled={!ready || timeline.totalFiltered === 0}
                    label={label}
                    // Wide enough for "Save 3,876 messages", so the buttons beside it stay on their row whatever is picked
                    className="min-w-[13rem] justify-center"
                  />
                  {selected.chatId != null && selected.counts.message > 0 && (
                    <button onClick={() => ctx.openTab('messages', { chatId: selected.chatId })} className="hearth-ghost-btn">
                      <LinesIcon size={18} />
                      Open conversation
                    </button>
                  )}
                  {selected.waChatId != null && selected.counts.whatsapp > 0 && (
                    <button onClick={() => ctx.openTab('whatsapp', { waChatId: selected.waChatId })} className="hearth-ghost-btn">
                      <WhatsAppIcon size={18} />
                      Open WhatsApp chat
                    </button>
                  )}
                </div>
              </div>
              <div className="flex flex-col gap-3">
                <div ref={kindsRow}><KindPicker chips={chips} picked={kinds} onPick={setKinds} label="Show" /></div>
                <div className="flex flex-wrap items-center gap-x-4 gap-y-3">
                  <SearchField
                    value={within}
                    onChange={setWithin}
                    placeholder={selected.isGroup ? 'Search this group' : 'Search everything between you'}
                    className="w-80 max-w-full"
                  />
                  <DateRange from={range.from} to={range.to} onChange={setRange} />
                </div>
              </div>
            </div>

            {!ready ? (
              <div className="flex justify-center py-12 text-accent"><OrganicLoader size={64} /></div>
            ) : timeline.filteredEntries.length === 0 ? (
              <EmptyState
                icon={PeopleIcon}
                title={nothing}
                action={<button onClick={showEverything} className="hearth-ghost-btn">Show everything</button>}
              />
            ) : (
              <EventStream
                entries={timeline.filteredEntries}
                resetKey={`${selected.key}|${kinds}|${range.from}|${range.to}|${searchWithin}`}
                udid={ctx.udid}
                variant="people"
                what={whatsShown(timeline.counts, kinds)}
                className="px-7 pb-6 min-h-[120px]"
                onOpenWhatsApp={openWhatsApp}
                onOpenMessage={openMessage}
              />
            )}
          </>
        )}
      </div>

      {choosing && selected && (
        <SaveDialog
          title={pictures ? picturesTitle : saveTitle(kinds)}
          titles={[...choices.map(c => saveTitle(c.kind)), picturesTitle]}
          // With only one kind of thing there's nothing to choose: the title says what it is
          choose={choices.length > 0 && <KindPicker chips={choices} picked={kinds} onPick={pickWhat} label="What to save" small />}
          // Someone there are only calls with has no photos to save
          formats={selected.counts.message + selected.counts.whatsapp > 0 ? CHAT_FORMATS : RECORD_FORMATS}
          format={pictures ? 'pictures' : doc}
          onFormat={pickFormat}
          canSave={ready && (pictures ? pictureApps.length > 0 : timeline.totalFiltered > 0)}
          onSave={save}
          onCancel={() => setChoosing(false)}
        >
          <p className="text-xs text-text-secondary">
            <Steady
              show={pictures ? picturesSay(pictureApps) : savePersonHolds(timeline.counts, kinds)}
              all={[...choices.map(c => savePersonHolds(timeline.counts, c.kind)), picturesSay(picturesIn(timeline.counts, 'all'))]}
            />
          </p>
        </SaveDialog>
      )}
    </div>
  );
}
