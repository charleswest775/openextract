/**
 * How far a long save has got: "Saving 1,234 of 5,678 photos and videos…" over
 * a bar, with what failed so far (e.g. "3 couldn't be copied") beside it. Drawn in one
 * place for every save: the card in Notices.tsx.
 */
export default function SaveProgress({ heading, text, failures, waiting, percent, onStop, stopping, className = '' }: {
  /** Save everything: which kind of data it's on, over that kind's own line. */
  heading?: string;
  text: string;
  failures?: string;
  /** What the person has asked for that has to wait for it. */
  waiting?: string;
  /** 0 to 100, or null when there's no telling how much is left: the bar then only moves. */
  percent: number | null;
  /** Save everything: stop once the kind it's on is saved. */
  onStop?: () => void;
  stopping?: boolean;
  className?: string;
}) {
  return (
    <div className={className}>
      {heading && <div className="text-sm font-medium text-text-primary">{heading}</div>}
      <div className="flex items-baseline justify-between gap-3">
        <span className="text-sm text-text-secondary">{text}</span>
        {failures && <span className="text-xs text-text-tertiary flex-shrink-0">{failures}</span>}
      </div>
      <div
        role="progressbar"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent ?? undefined}
        aria-valuetext={heading ? `${heading}. ${text}` : text}
        className="mt-1.5 h-1.5 rounded-full overflow-hidden bg-sand"
      >
        {percent === null
          ? <div className="h-full w-1/3 bg-accent rounded-full save-progress-moving" />
          : <div className="h-full bg-accent rounded-full transition-all duration-500" style={{ width: `${Math.max(2, percent)}%` }} />}
      </div>
      {waiting && <p role="status" className="text-xs text-text-secondary mt-2">{waiting}</p>}
      {onStop && (stopping
        ? <p className="text-xs text-text-secondary mt-2">Stopping once this part is saved…</p>
        : <button onClick={onStop} className="text-xs text-accent hover:underline mt-2">Stop after this part</button>)}
    </div>
  );
}
