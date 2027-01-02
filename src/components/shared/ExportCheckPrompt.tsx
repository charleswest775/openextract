import { useEffect, useRef, useState } from 'react';
import { ClipboardCheck, Heart } from 'lucide-react';
import NoticeCard from './NoticeCard';
import { useNotesStay } from './Notices';
import ShareButtons from './ShareButtons';
import { useFeedback } from './Feedback';
import { FEEDBACK_AREAS, type FeedbackArea } from '../../lib/feedback';
import { onExport, showAsk } from '../../lib/payItForward';
import { updateQuestionWaits } from '../../lib/updateQuestion';

/**
 * "Did this export come out right?" after an export. Catches exports that
 * finish without an error but come out empty or wrong, which nothing else
 * would tell us about. The main process shows it at most once per run and
 * never on the same export as the "Pay it forward" introduction. The answer
 * isn't recorded or sent anywhere: "Looks right" closes it, or turns into the
 * "Pay it forward" ask when the main process allows it (not after an ask in this
 * run, never after "I've paid").
 *
 * It goes by itself as soon as the person does something else, a click or a key
 * anywhere but on it: it used to stay over the next row, Save or tile, and some
 * closed it by hand after every save.
 *
 * The share card comes after a save that brought no other card (support.onOfferShare),
 * at most once a month (support.offerShare), and not once they've said here that
 * something came out wrong.
 */

/** Keys that are no step of their own: on the way to the card's buttons, or held for another key. */
const NO_STEP = new Set(['Tab', 'Shift', 'Control', 'Alt', 'Meta', 'CapsLock']);
/** A click already on its way as the card comes up, while a long save ends, mustn't take its news away. */
const SETTLES_MS = 1000;

export default function ExportCheckPrompt() {
  const [area, setArea] = useState<FeedbackArea | null>(null);
  const [offerAsk, setOfferAsk] = useState(false);
  const [sharing, setSharing] = useState(false);
  const saidWrong = useRef(false);
  const { openFeedback } = useFeedback();
  const notesStay = useNotesStay();

  useEffect(() => {
    const offCheck = window.openextract?.feedback?.onExportCheck?.((a, offer) => {
      const known = FEEDBACK_AREAS.some(x => x.id === a);
      setArea(known ? (a as FeedbackArea) : 'export');
      setOfferAsk(offer === true);
      setSharing(false);
    });
    const offShare = window.openextract?.support?.onOfferShare?.(async () => {
      if (saidWrong.current) return;
      const due = await Promise.resolve(window.openextract?.support?.offerShare?.()).catch(() => false);
      if (due === true) setSharing(true);
    });
    // The next save brings its own card or none, so an unanswered question about the last one goes.
    const offExport = onExport(() => setArea(null));
    return () => {
      offCheck?.();
      offShare?.();
      offExport();
    };
  }, []);

  const close = () => {
    setArea(null);
    setSharing(false);
  };
  const looksRight = () => {
    close();
    if (offerAsk) showAsk({ mode: 'checked', area: !area || area === 'export' ? undefined : area });
  };

  const asking = !!area && !sharing;
  useEffect(() => {
    if (!asking) return;
    const elsewhere = (e: Event) => {
      if ((e.target as Element | null)?.closest?.('.notice-stack') || NO_STEP.has((e as KeyboardEvent).key)) return;
      notesStay();
      updateQuestionWaits(); // nor does the question about updates come up over what they're doing
      close();
    };
    const first = { capture: true }; // before what's clicked can keep it to itself
    const timer = setTimeout(() => {
      for (const type of ['click', 'keydown']) window.addEventListener(type, elsewhere, first);
    }, SETTLES_MS);
    return () => {
      clearTimeout(timer);
      for (const type of ['click', 'keydown']) window.removeEventListener(type, elsewhere, first);
    };
  }, [asking]);

  if (sharing) {
    return (
      <NoticeCard title="Know someone who needs this?" icon={<Heart size={16} fill="currentColor" />} onClose={close} afterSave>
        <p className="text-xs text-text-secondary leading-relaxed mb-3">
          Telling people about OpenExtract is another way to say thanks. These open in your browser
          with the link filled in. Nothing goes out until you send it.
        </p>
        <ShareButtons />
        <button
          className="mt-3 text-[11px] text-text-tertiary hover:text-text-primary hover:underline"
          onClick={() => {
            window.openextract?.support?.optOutOfShareCard?.();
            close();
          }}
        >
          Don't show this again
        </button>
      </NoticeCard>
    );
  }

  if (!area) return null;
  return (
    <NoticeCard title="Did that come out right?" icon={<ClipboardCheck size={16} />} onClose={close} afterSave asks={false}>
      <p className="text-xs text-text-secondary leading-relaxed mb-3">
        If something's missing or looks wrong, telling us is the fastest way to get it fixed.
      </p>
      <div className="flex flex-wrap justify-end gap-2">
        <button
          className="hearth-ghost-btn"
          onClick={() => {
            window.openextract.feedback.optOutOfExportCheck();
            close();
          }}
        >
          Don't ask again
        </button>
        <button
          className="hearth-ghost-btn"
          onClick={looksRight}
        >
          Looks right
        </button>
        <button
          className="hearth-primary-btn"
          onClick={() => {
            saidWrong.current = true;
            updateQuestionWaits();
            close();
            openFeedback({ kind: 'missing', area });
          }}
        >
          Something's wrong
        </button>
      </div>
    </NoticeCard>
  );
}
