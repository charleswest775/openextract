/**
 * How far a long save has got: "Saving 1,234 of 5,678 photos and videos…" over
 * a bar, with what failed so far (e.g. "3 couldn't be copied") beside it. Drawn in one
 * place for every save: the card in Notices.tsx.
 */
export default function SaveProgress({ text, failures, percent, className = '' }: {
  text: string;
  failures?: string;
  /** 0 to 100, or null when there's no telling how much is left: the bar then only moves. */
  percent: number | null;
  className?: string;
}) {
  return (
    <div className={className}>
      <div className="flex items-baseline justify-between gap-3">
        <span className="text-sm text-text-secondary">{text}</span>
        {failures && <span className="text-xs text-text-tertiary flex-shrink-0">{failures}</span>}
      </div>
      <div
        role="progressbar"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent ?? undefined}
        aria-valuetext={text}
        className="mt-1.5 h-1.5 rounded-full overflow-hidden bg-sand"
      >
        {percent === null
          ? <div className="h-full w-1/3 bg-accent rounded-full save-progress-moving" />
          : <div className="h-full bg-accent rounded-full transition-all duration-500" style={{ width: `${Math.max(2, percent)}%` }} />}
      </div>
    </div>
  );
}
