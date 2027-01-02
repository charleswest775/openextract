import { memo, useCallback, useMemo, useState, type Ref } from 'react';
import { ChevronRightIcon, ContactIcon } from '../shared/Icons';
import OrganicLoader from '../shared/OrganicLoader';
import PageHeader from '../shared/PageHeader';
import EmptyState from '../shared/EmptyState';
import { ReportProblemButton } from '../shared/Feedback';
import SomeUnreadable from '../shared/SomeUnreadable';
import Highlight from '../shared/Highlight';
import PickCircle from '../shared/PickCircle';
import SaveDialog, { FORMATS, SaveButtons } from '../shared/SaveDialog';
import { pickedWords, usePicks } from '../../hooks/usePicks';
import { useItemKeys } from '../../hooks/useItemKeys';
import { useSaveAction } from '../../hooks/useSaveAction';
import { useFoundRow } from '../../hooks/useFoundRow';
import { useGrowingList } from '../../hooks/useGrowingList';
import { formatAddress, plural, saveContacts, whatsIn } from '../../lib/saveData';
import { byName } from '../../lib/people';
import { matches } from '../../lib/search';
import { linkCards, peopleIn } from '../people/gather';
import type { AddressCard } from '../../hooks/useTimeline';
import type { Person } from '../people/gather';
import type { ExploreContext } from './sections';

interface Props {
  ctx: ExploreContext;
  /** What the top search box holds; only matching cards show. */
  query: string;
  /** The card to show first, marked: from a search, or from a person's page. */
  openContactId?: number;
}

/** The address book: the cards saved on the phone, whether or not you were ever in touch. */
export default function ContactExplorer({ ctx, query, openContactId }: Props) {
  const { addressBook, addressBookProblem: problem } = ctx.index;
  const contacts = addressBook ?? [];
  const loading = addressBook === null;
  const [choosing, setChoosing] = useState(false);
  const { busy, run } = useSaveAction('contacts');

  const people = useMemo(() => peopleIn(ctx.index) ?? [], [ctx.index]);
  const { personOf } = useMemo(() => linkCards(people, contacts), [people, contacts]);

  const inOrder = useMemo(() => [...contacts]
    .sort((a, b) => (a.id === openContactId ? -1 : b.id === openContactId ? 1 : byName(a.display_name, b.display_name))),
  [contacts, openContactId]);
  const filtered = useMemo(() => inOrder.filter(c => matches(query, c.display_name, c.organization, ...c.phones, ...c.emails)), [inOrder, query]);

  // Cards are drawn a part at a time as you scroll: an address book can hold tens of
  // thousands, and drawing them all at once crashed the window (OE-319)
  const { shown, more, scrollRef, sentinelRef } = useGrowingList(filtered.length, `${query}\n${openContactId ?? ''}`);
  const openedCard = useFoundRow(query);

  // The picks stay when another search hides them
  const { picked, selecting, pick } = usePicks(ctx.udid, () => filtered.map(c => String(c.id)));
  const keys = useItemKeys(scrollRef, true);
  const seeHistory = useCallback((person: string) => ctx.openTab('people', { person }), [ctx.openTab]);

  // Save saves the cards picked, else those the screen shows (SaveButtons)
  const toSave = selecting ? inOrder.filter(c => picked.has(String(c.id))) : filtered;
  function save(format: 'vcf' | 'csv') {
    setChoosing(false);
    run(() => saveContacts(toSave, format));
  }

  return (
    <div className="h-full flex flex-col">
      <PageHeader
        title="Address book"
        count={contacts.length > 0
          ? (query ? `${filtered.length.toLocaleString()} of ${plural(contacts.length, 'card')}` : plural(contacts.length, 'card'))
          : undefined}
        actions={
          <SaveButtons
            onSave={() => setChoosing(true)}
            opening={!query && !selecting}
            what={selecting ? pickedWords(picked.size) : plural(filtered.length, 'contact')}
            busy={busy}
            disabled={toSave.length === 0}
            label="Save contacts"
          />
        }
      />
      {contacts.length > 0 && <SomeUnreadable words={problem} area="contacts" />}
      {/* Tab stops at the whole of it, for Page Down and End, as in the Timeline, and then at one card */}
      <div ref={scrollRef} {...keys} tabIndex={0} role="region" aria-label="Cards" className="flex-1 overflow-y-auto p-5 focus-visible:-outline-offset-2">
        {loading && (
          <div className="flex justify-center py-12 text-accent">
            <OrganicLoader size={72} />
          </div>
        )}
        {!loading && contacts.length === 0 && problem ? (
          <EmptyState
            icon={ContactIcon}
            title="Couldn't read the address book"
            detail={<>{problem}<div><ReportProblemButton error={problem} area="contacts" className="mt-2" /></div></>}
          />
        ) : !loading && filtered.length === 0 && (
          <EmptyState
            icon={ContactIcon}
            title={query ? `No cards match "${query}"` : 'No saved contacts in this backup'}
            detail={query ? 'Try part of a name, a phone number or an email address.' : undefined}
          />
        )}
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3">
          {filtered.slice(0, shown).map(c => (
            <Card
              key={c.id}
              card={c}
              query={query}
              person={personOf.get(c.id)}
              found={c.id === openContactId ? openedCard : undefined}
              picked={picked.has(String(c.id))}
              onPick={pick}
              onHistory={seeHistory}
            />
          ))}
        </div>
        {/* Not for a screen reader: nothing is loading, more cards come as you scroll */}
        <div ref={sentinelRef} className="py-6 text-center text-sm text-text-tertiary" aria-hidden="true">
          {more ? 'Loading more…' : null}
        </div>
      </div>
      {choosing && (
        <SaveDialog
          title={selecting ? `Save ${picked.size === 1 && toSave[0].display_name ? `"${toSave[0].display_name}"` : plural(picked.size, 'contact')}`
            : filtered.length < contacts.length ? `Save ${plural(filtered.length, 'contact')} matching "${query}"`
            : `Save all ${plural(contacts.length, 'contact')}`}
          formats={[FORMATS.vcf, FORMATS.csv]}
          onSave={save}
          onCancel={() => setChoosing(false)}
        />
      )}
    </div>
  );
}

/** One card. A click anywhere on it picks it, as there's nothing to open. */
const Card = memo(function Card({ card: c, query, person, found, picked, onPick, onHistory }: {
  card: AddressCard;
  query: string;
  /** Who it is on People, when you were ever in touch. */
  person: Person | undefined;
  /** Brings the card the screen was opened on into view. */
  found: Ref<HTMLDivElement> | undefined;
  picked: boolean;
  onPick: (id: string, shift: boolean) => void;
  onHistory: (person: string) => void;
}) {
  const pick = (shift: boolean) => onPick(String(c.id), shift);
  return (
    <div
      ref={found}
      data-list-item=""
      className={`hearth-card p-4 flex flex-col cursor-pointer scroll-m-3 ${picked ? '!border-accent ring-2 ring-[var(--accent-wash)]' : 'hover:!border-border-strong'} ${found ? '!bg-accent-wash' : ''}`}
      // Words dragged over, to copy a number, pick nothing, and the second half of a double click doesn't undo the first
      onClick={e => { if (e.detail < 2 && !window.getSelection()?.toString()) pick(e.shiftKey); }}
    >
      <div className="flex items-center gap-3 mb-2">
        <PickCircle name={c.display_name || 'the card without a name'} on={picked} onPick={pick} className="-ml-2 -mr-3" />
        <div className="w-10 h-10 rounded-full bg-accent-wash flex items-center justify-center flex-shrink-0">
          <span className="text-[16px] font-medium text-accent">
            {/* All of it: an emoji or a flag is more than one character to JavaScript */}
            {(c.display_name.match(/^\p{RI}{2}|^./u)?.[0] ?? '?').toUpperCase()}
          </span>
        </div>
        <div className="min-w-0">
          <div className="text-base font-medium text-text-primary truncate"><Highlight text={c.display_name} query={query} /></div>
          {c.organization && c.organization !== c.display_name && (
            <div className="text-sm text-text-secondary truncate"><Highlight text={c.organization} query={query} /></div>
          )}
        </div>
      </div>
      {c.phones.length > 0 && (
        <div className="text-sm text-text-secondary mb-1">
          {c.phones.map((p, i) => <div key={i}>{p}</div>)}
        </div>
      )}
      {c.emails.length > 0 && (
        <div className="text-sm text-text-secondary">
          {c.emails.map((e, i) => <div key={i} className="truncate"><Highlight text={e} query={query} /></div>)}
        </div>
      )}
      {(c.addresses ?? []).map(formatAddress).filter(Boolean).map((a, i) => (
        <div key={i} className="text-sm text-text-secondary mt-1">{a}</div>
      ))}
      {person && (
        <button
          onClick={e => { e.stopPropagation(); onHistory(person.identifier); }}
          title={`See history: ${whatsIn(person.counts)}`}
          aria-label={`See history with ${c.display_name}`}
          className="mt-3 self-start max-w-full flex items-center gap-1 text-sm text-accent font-medium hover:underline"
        >
          <span className="truncate">See history · {whatsIn(person.counts)}</span>
          <ChevronRightIcon size={16} />
        </button>
      )}
    </div>
  );
});
