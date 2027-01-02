import { useCallback, useState } from 'react';
import { useNotice } from '../components/shared/Notices';
import type { FeedbackArea } from '../lib/feedback';
import type { SaveResult } from '../lib/saveData';
import { announceExport } from '../lib/payItForward';
import { beginSave } from '../lib/saving';

/**
 * Runs a save, shows how far it has got once it takes more than a moment (saving.ts), and
 * reports how it went with an in-app notice. The save resolves
 * to null when the person cancels the folder or file dialog.
 */
export function useSaveAction(area: FeedbackArea) {
  const notify = useNotice();
  const [busy, setBusy] = useState(false);

  const run = useCallback(async (save: () => Promise<SaveResult | null>) => {
    setBusy(true);
    const over = beginSave(area);
    try {
      const result = await save();
      if (!result) return;
      if (result.unfinished) {
        // Save everything, with part of it not there: that's what there is to say, with no card after it
        notify({ kind: result.unfinished === 'trouble' ? 'error' : 'success', ...result, area });
        return;
      }
      announceExport();
      // The main process picks the card that follows, if any, before it answers. Waiting for that
      // puts the notice straight into the card, instead of showing it on its own for a moment.
      await Promise.resolve(window.openextract.incrementExportCount(area)).catch(() => {});
      notify({ kind: 'success', ...result });
    } catch (err: any) {
      notify({ kind: 'error', title: "Couldn't save", detail: err?.message || String(err), area });
    } finally {
      over(); // the notice takes the progress card's place
      setBusy(false);
    }
  }, [area, notify]);

  return { busy, run };
}
