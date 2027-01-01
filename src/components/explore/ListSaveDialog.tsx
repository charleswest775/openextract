import { useState } from 'react';
import { chatDates, inDates, listSaveWords } from '../../lib/chatDates';
import type { RecordFormat } from '../../lib/saveData';
import { SaveDates } from '../shared/DateRange';
import SaveDialog, { RECORD_FORMATS, Steady } from '../shared/SaveDialog';

interface Props {
  title: string;
  /** What one of them is called: "call", "page visit". */
  noun: string;
  /** What Save saves: all there are (`whole`), or those the screen shows. */
  rows: { id: string; date: string | null }[];
  whole: boolean;
  /** `ids`: only these; left out when it's all there are. */
  onSave: (format: RecordFormat, ids?: string[]) => void;
  onCancel: () => void;
}

/**
 * The Save window for Calls and Web history: from which dates, as for Messages (ChatSaveDialog), then the
 * format. The dates are this save's alone, and the line under them says how many will be saved.
 */
export default function ListSaveDialog({ title, noun, rows, whole, onSave, onCancel }: Props) {
  const [range, setRange] = useState({ from: '', to: '' });
  const dates = chatDates(range.from, range.to);
  const chosen = dates.words ? rows.filter(r => inDates(r.date, dates.filter)) : rows;
  // The most it can say, so what's under it stays put while dates are picked
  const room = [listSaveWords(rows.length, noun, chatDates('2025-12-30', '2026-11-30'), whole), listSaveWords(0, noun, dates, whole)];

  return (
    <SaveDialog
      title={title}
      choose={(
        <SaveDates from={range.from} to={range.to} onChange={setRange}>
          <p data-save-count role="status" className="text-sm text-text-secondary"><Steady show={listSaveWords(chosen.length, noun, dates, whole)} all={room} /></p>
        </SaveDates>
      )}
      formats={RECORD_FORMATS}
      canSave={chosen.length > 0}
      onSave={format => onSave(format, whole && !dates.words ? undefined : chosen.map(r => r.id))}
      onCancel={onCancel}
    />
  );
}
