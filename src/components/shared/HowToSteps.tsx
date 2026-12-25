import type { HowTo } from '../../lib/missingData';

/** How to get something into a backup: why it isn't there, the steps in order, and what else helps. */
export default function HowToSteps({ howTo, className = '' }: { howTo: HowTo; className?: string }) {
  return (
    <div className={`max-w-prose ${className}`} data-how-to>
      <p>{howTo.why}</p>
      <ol className="list-decimal pl-6 my-2 space-y-1.5">
        {howTo.steps.map(step => <li key={step}>{step}</li>)}
      </ol>
      {howTo.also && <p>{howTo.also}</p>}
    </div>
  );
}
