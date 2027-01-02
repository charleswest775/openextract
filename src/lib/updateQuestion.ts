/**
 * When "Keep OpenExtract up to date?" (UpdateNotice.tsx) comes up.
 *
 * It's asked when OpenExtract has just been of use to someone: right after a save that worked, and
 * at no other time. Not on the first screen, and not as the app starts or a backup opens, where it
 * would cover what someone is looking for.
 *
 * It goes last. The save's own notice and "Did that come out right?" come first, and it shows once
 * they're gone (.notice-stack in index.css). A save asks one thing of the person at most, though:
 * when one of the cards that ask for something had the turn (NoticeCard's `asks`: paying, paid
 * work, sharing), or the save came out wrong, this waits for the next save. So it does when the
 * backup is closed before it's answered.
 */
const WAITS_EVENT = 'openextract:update-question-waits';

/** Something else had this save's turn. */
export function updateQuestionWaits(): void {
  window.dispatchEvent(new Event(WAITS_EVENT));
}

export function onUpdateQuestionWaits(listener: () => void): () => void {
  window.addEventListener(WAITS_EVENT, listener);
  return () => window.removeEventListener(WAITS_EVENT, listener);
}
