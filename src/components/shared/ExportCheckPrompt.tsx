import { useEffect, useRef, useState } from 'react';
import { ClipboardCheck, Heart } from 'lucide-react';
import NoticeCard from './NoticeCard';
import ShareButtons from './ShareButtons';
import { useFeedback } from './Feedback';
import { FEEDBACK_AREAS, type FeedbackArea } from '../../lib/feedback';
import { onExport, showAsk } from '../../lib/payItForward';

/**
 * "Did this export come out right?" after an export. Catches exports that
 * finish without an error but come out empty or wrong, which nothing else
 * would tell us about. The main process shows it at most once per run and
 * never on the same export as the "Pay it forward" introduction. The answer
 * isn't recorded or sent anywhere: "Looks right" turns into the "Pay it
 * forward" ask when the main process allows it (not after an ask in this run,
 * never after "I've paid"). Otherwise it turns into the share card.
 *
 * The share card also comes by itself after a save that brought no other card
 * (support.onOfferShare), so people who turned this check off, or closed it, see
 * it too; not once they've said here that something came out wrong. Either way
 * it's at most once a month (support.offerShare), and never in place of the pay
 * ask or next to it.
 */
export default function ExportCheckPrompt() {
  const [area, setArea] = useState<FeedbackArea | null>(null);
  const [offerAsk, setOfferAsk] = useState(false);
  const [sharing, setSharing] = useState(false);
  const saidWrong = useRef(false);
  const { openFeedback } = useFeedback();

  const offerShare = async () => {
    const due = await Promise.resolve(window.openextract?.support?.offerShare?.()).catch(() => false);
    if (due === true) setSharing(true);
    return due === true;
  };

  useEffect(() => {
    const offCheck = window.openextract?.feedback?.onExportCheck?.((a, offer) => {
      const known = FEEDBACK_AREAS.some(x => x.id === a);
      setArea(known ? (a as FeedbackArea) : 'export');
      setOfferAsk(offer === true);
      setSharing(false);
    });
    const offShare = window.openextract?.support?.onOfferShare?.(() => {
      if (!saidWrong.current) offerShare();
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
  const looksRight = async () => {
    if (offerAsk) {
      close();
      showAsk({ mode: 'checked', area: !area || area === 'export' ? undefined : area });
      return;
    }
    if (!(await offerShare())) close();
  };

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
    <NoticeCard title="Did that come out right?" icon={<ClipboardCheck size={16} />} onClose={close} afterSave>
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
