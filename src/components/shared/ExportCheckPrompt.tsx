import { useEffect, useState } from 'react';
import { ClipboardCheck, Heart } from 'lucide-react';
import NoticeCard from './NoticeCard';
import ShareButtons from './ShareButtons';
import { useFeedback } from './Feedback';
import { FEEDBACK_AREAS, type FeedbackArea } from '../../lib/feedback';
import { showAsk } from '../../lib/payItForward';

/**
 * "Did this export come out right?" after an export. Catches exports that
 * finish without an error but come out empty or wrong, which nothing else
 * would tell us about. The main process shows it at most once per run and
 * never on the same export as the "Pay it forward" introduction. The answer
 * isn't recorded or sent anywhere: "Looks right" turns into the "Pay it
 * forward" ask when the main process allows it (not after an ask in this run,
 * never after "I've paid"). Otherwise it turns into the share card, at most
 * once a month (support.offerShare), so sharing is never offered in place of
 * the pay ask or next to it; the rest of the time it just closes.
 */
export default function ExportCheckPrompt() {
  const [area, setArea] = useState<FeedbackArea | null>(null);
  const [offerAsk, setOfferAsk] = useState(false);
  const [sharing, setSharing] = useState(false);
  const { openFeedback } = useFeedback();

  useEffect(() => {
    return window.openextract?.feedback?.onExportCheck?.((a, offer) => {
      const known = FEEDBACK_AREAS.some(x => x.id === a);
      setArea(known ? (a as FeedbackArea) : 'export');
      setOfferAsk(offer === true);
      setSharing(false);
    });
  }, []);

  if (!area) return null;
  const close = () => setArea(null);
  const looksRight = async () => {
    if (offerAsk) {
      close();
      showAsk({ mode: 'checked', area: area === 'export' ? undefined : area });
      return;
    }
    const due = await Promise.resolve(window.openextract?.support?.offerShare?.()).catch(() => false);
    if (due === true) setSharing(true);
    else close();
  };

  if (sharing) {
    return (
      <NoticeCard title="Know someone who needs this?" icon={<Heart size={16} fill="currentColor" />} onClose={close}>
        <p className="text-xs text-text-secondary leading-relaxed mb-3">
          Telling people about OpenExtract is another way to say thanks. These open in your browser
          with the link filled in. Nothing goes out until you send it.
        </p>
        <ShareButtons />
      </NoticeCard>
    );
  }

  return (
    <NoticeCard title="Did that come out right?" icon={<ClipboardCheck size={16} />} onClose={close}>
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
