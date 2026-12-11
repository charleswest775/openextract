import type { FeedbackArea } from './feedback';

/**
 * "Pay what it's worth": the app's side of the open value exchange (Charles, 2026-12-03).
 * OpenExtract has no set price, because it's worth different things to different people:
 * people use it first, then pay what it was worth to them.
 *
 * It asks in two places (Charles, 2026-12-09):
 * - a bar along the bottom of the window, on the screen all the time (PayBar.tsx);
 * - the price step, in its own window after the first save of each run (PriceStep.tsx in
 *   PriceStepHost.tsx), which the main process sends (electron/main.ts, increment-export-count).
 * Nothing here talks to the network: paying opens the site's /support pages in the user's
 * browser, which hold the payment links, so the payment service can change without a release.
 */
/** Goes straight to the payment page (vercel.json redirects it to Stripe). */
export const SUPPORT_PAY_URL = 'https://www.openextract.app/support/pay';
/** The site's amounts: $5, $25 (suggested), $100, any amount, and rates for paid work. */
export const SUPPORT_AMOUNTS_URL = 'https://www.openextract.app/support#pay';
/** The site's business rates ($50 a case, $200 a year, with a receipt), for "Using it for paid work?". */
export const SUPPORT_BUSINESS_URL = 'https://www.openextract.app/support#business';

/**
 * The price step ("Did it get you what you came for?", then "What was it worth to you?",
 * PriceStep.tsx): asked after the first save of each run, until the person says they've paid,
 * and not in a run where they already used the pay bar.
 *
 * Its amounts go through their own redirects on the site (/support/pay/app/...), which send
 * people to the same Stripe links as the support page with client_reference_id=app_save_step,
 * so payments from this step can be told apart. Nothing is sent from the app: the browser
 * opens the page, and the tag is the same for everyone.
 */
export const PRICE_STEP_AMOUNTS = [
  { id: '5', label: '$5', note: '' },
  { id: '25', label: '$25', note: 'Suggested' },
  { id: '100', label: '$100', note: '' },
  { id: 'any', label: 'Other', note: 'Any amount' },
] as const;
export type PriceStepAmount = (typeof PRICE_STEP_AMOUNTS)[number]['id'];
/** The amount picked when the step opens. */
export const PRICE_STEP_SUGGESTED: PriceStepAmount = '25';

/** The site's redirect for an amount in the price step. */
export function priceStepUrl(amount: PriceStepAmount): string {
  return `${SUPPORT_PAY_URL}/app/${amount}`;
}

export interface SupportStatus { paid: boolean; thanksSent: boolean; snoozed?: boolean }

/** The ask's state from the main process, or null when there's no bridge or it fails. */
export function readSupportStatus(): Promise<SupportStatus | null> {
  return Promise.resolve(window.openextract?.support?.status?.()).then(s => s ?? null, () => null);
}

const EXPORTED_EVENT = 'openextract:exported';
const PAY_OPENED_EVENT = 'openextract:pay-opened';
const PAID_EVENT = 'openextract:paid';

const THANKS_EVENT = 'openextract:say-thanks';

/**
 * Opens the thank-you form (FeedbackProvider listens) from the price step's "Can't pay? Say
 * thanks", which doesn't use its context. Its thank-you note then doesn't ask them to pay.
 */
export function openThanks(area: FeedbackArea) {
  window.dispatchEvent(new CustomEvent<FeedbackArea>(THANKS_EVENT, { detail: area }));
}

export function onOpenThanks(listener: (area: FeedbackArea) => void): () => void {
  const handler = (e: Event) => listener((e as CustomEvent<FeedbackArea>).detail);
  window.addEventListener(THANKS_EVENT, handler);
  return () => window.removeEventListener(THANKS_EVENT, handler);
}

const FEEDBACK_EVENT = 'openextract:what-was-missing';

/**
 * Opens the feedback form (FeedbackProvider listens), with the person choosing what kind of
 * report: the price step's "Not really" path, where OpenExtract didn't get them what they came
 * for, so they owe nothing and are asked what was missing.
 */
export function openFeedbackForm(area: FeedbackArea) {
  window.dispatchEvent(new CustomEvent<FeedbackArea>(FEEDBACK_EVENT, { detail: area }));
}

export function onOpenFeedbackForm(listener: (area: FeedbackArea) => void): () => void {
  const handler = (e: Event) => listener((e as CustomEvent<FeedbackArea>).detail);
  window.addEventListener(FEEDBACK_EVENT, handler);
  return () => window.removeEventListener(FEEDBACK_EVENT, handler);
}

/**
 * Opens a payment page in the browser (the site's amounts unless another is given) and tells the
 * pay bar, which then asks to hear back once they've paid. Until they answer, the price step
 * doesn't come after a save; the bar's "Not yet" lets it come again.
 */
export function openPayment(url: string = SUPPORT_AMOUNTS_URL) {
  window.openextract?.openExternal?.(url);
  window.openextract?.support?.snooze?.('pay');
  window.dispatchEvent?.(new Event(PAY_OPENED_EVENT));
}

export function onPayOpened(listener: () => void): () => void {
  window.addEventListener(PAY_OPENED_EVENT, listener);
  return () => window.removeEventListener(PAY_OPENED_EVENT, listener);
}

/**
 * "I've paid" / "Already paid?" from anywhere, on trust (the app can't see payments): the pay
 * bar thanks them, and it and the price step are quiet for the rest of this run. The next time
 * OpenExtract is opened, both are back.
 */
export function markPaid() {
  window.openextract?.support?.markPaid?.();
  window.dispatchEvent?.(new Event(PAID_EVENT));
}

export function onPaid(listener: () => void): () => void {
  window.addEventListener(PAID_EVENT, listener);
  return () => window.removeEventListener(PAID_EVENT, listener);
}

/** Every successful export, so the pay bar's button can glow once. */
export function announceExport() {
  window.dispatchEvent(new Event(EXPORTED_EVENT));
}

export function onExport(listener: () => void): () => void {
  window.addEventListener(EXPORTED_EVENT, listener);
  return () => window.removeEventListener(EXPORTED_EVENT, listener);
}
