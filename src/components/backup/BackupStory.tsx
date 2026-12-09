import { useEffect, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, Pause, Play } from 'lucide-react';
import workshopPhoto from './story-photos/charles-workshop.jpg';

/**
 * Charles's story, told while Back up my iPhone copies files. BackupFlow shows it once files are
 * copying, never while the iPhone waits for its passcode or gets ready: a problem there should be
 * dealt with before any story.
 *
 * The arc (rewritten with Charles, 2026-12-03, around the open value exchange): a person, not a
 * company → people back up for different reasons, named so each reader finds theirs (being
 * careful, one thing they can't replace, a record for a dispute or a court date) → if today is
 * a hard day, this part should be easy → the usual free-download-then-locked-Save-button, and
 * nothing here is locked → the backup stays here, and the code is open → each reason paid off,
 * in the same order → what people wrote → thousands of hours went into it → the same backup isn't
 * worth the same to everyone, so it's free, in two ways → the expectation, in the same words as
 * the site's creed and the pay bar: if it gives you value, pay what it's worth to you; if it
 * doesn't, tell me why → each reader asked what theirs is worth, in their own terms → "When you
 * have it, you'll know what it was worth. You're free either way." The ask itself comes after the
 * first save (PriceStep), which opens on "Did it get you what you came for?", so the story ends
 * on that thought. "Free" means two things here (Charles, 2026-12-08): free to use, and free as
 * in nobody holds you to paying.
 *
 * The end was reworked with Charles on 2026-12-09: one question for each reader replaced "Would
 * you take $25 to never see it again?" and "Didn't think so.", which spoke clearly only to the
 * reader looking for one thing, answered for the reader, and was the harshest line for someone
 * saving a parent's voicemails. The slide on his hours is in his words ("thousands of hours
 * dedicated to delivering the best value I can deliver").
 *
 * Why it's built this way: people trust what they conclude themselves over what they're told,
 * so the story asks rather than claims (the readers place themselves, then each is asked what
 * theirs is worth, and nothing answers for them); the expectation repeats the creed word for
 * word, so it's recognized wherever it's met (site, pay bar, price step); and users' own words
 * make the price point ("$50") instead of the maker. "You're free either way" is said, not
 * implied: people agree more often when they're reminded they can say no. It never puts a price
 * on a reason (no "a court case is worth $50"): the reasons explain why the price varies, the
 * reader sets it.
 *
 * The look (Charles, 2026-11-29): every slide is one big, bold statement in a card, with at most a
 * short line under it, so there are many short slides that move quickly. The thank-yous get one
 * slide each, big. Only his photo gets a picture. Sans-serif, not the serif (its f's read as odd
 * at this size).
 *
 * A carousel: chapters cross-fade on their own, each up long enough to read, and after the last it
 * starts again for as long as the backup runs (people walk away during long backups). It keeps
 * going while the window can be seen, even behind another app or with the pointer over it, and
 * stops only with its pause button or while OpenExtract is minimized or hidden; Hide folds it
 * away.
 *
 * Wording rules: every claim is something the app really does, with OpenExtract as the one doing
 * it, and no "all", "everything" or "anything" (photos kept only in iCloud and some voicemails
 * aren't in a backup; the app only goes online when asked). It never says how few people pay,
 * which would make not paying the norm, and never "no strings", "only if you can" or "If you
 * can't, it's yours" (Charles, 2026-11-29 and 12-08): each says nothing is expected. Figures: downloads from GitHub's release counts
 * (installers, including Windows auto-updates; 20,879 on 2026-12-03), so "downloads", never
 * "people"; quotes from the site's published thank-yous (openextract.app/api/thanks); lines of
 * code counted on 2026-12-09 as non-blank lines in tracked files: 53,835 in the app (screens,
 * desktop shell, engine and ios-backup-core's library) and 67,599 testing it. It says
 * "OpenExtract is", never "I wrote": much of it was written with Claude. Nothing here takes a
 * payment, stores anything or sends anything.
 */

type Media = { kind: 'photo'; alt: string; src: string; focus?: string };

interface Slide {
  id: string;
  /** For the progress bar's tooltips and screen readers. */
  name: string;
  /** The statement. A \n starts a new line. */
  title: string;
  /** At most one short line under it. */
  sub?: string;
  media?: Media;
  /** The closing card: accent colours and his name. */
  closing?: boolean;
  /** A thank-you someone sent: the title is their words, in quotes, with a small label above. */
  quote?: boolean;
}

export function slides(): Slide[] {
  return [
    {
      id: 'hello', name: 'Hello',
      title: "Hi, I'm Charles.",
      sub: "I live in Reno, Nevada, and I've been making software for a long time.",
      media: { kind: 'photo', alt: 'Charles in a warehouse full of giant art installations', src: workshopPhoto, focus: '70% center' },
    },
    {
      id: 'person', name: 'Not a company',
      title: "OpenExtract isn't made by a company.",
      sub: "It's made by a person. Me.",
    },
    // Three readers, named so each finds theirs. They come back in the same order below, and
    // again when the story says why there's no price tag.
    {
      id: 'reasons', name: 'Different reasons',
      title: 'People back up their iPhone for different reasons.',
      sub: 'Maybe one of these is yours.',
    },
    {
      id: 'careful', name: 'Being careful',
      title: 'Some are just being careful.',
      sub: 'Photos off a full phone. A copy before a new one. Peace of mind.',
    },
    {
      id: 'one-thing', name: 'One thing',
      title: "Some are looking for one thing they can't replace.",
      sub: 'A voicemail. A conversation. A photo from one particular day.',
    },
    {
      id: 'record', name: 'A record',
      title: 'Some need a record of who said what, and when.',
      sub: 'For a dispute, a lawyer or a court date.',
    },
    {
      id: 'hard-day', name: 'A hard day',
      title: "If today is a hard day, I'm sorry.",
      sub: 'Whatever brought you here, this part should be easy.',
    },
    // A frustration the reader has probably felt, without naming anyone.
    {
      id: 'usual', name: 'How it usually goes',
      title: "You've seen how this usually goes.",
      sub: 'Free download. Then a locked Save button.',
    },
    {
      id: 'nothing-locked', name: 'Nothing locked',
      title: 'Nothing here is locked.',
      sub: 'No account. No tracking. No paywall.',
    },
    {
      id: 'stays-here', name: 'Stays here',
      title: 'Your backup stays on your computer.',
      sub: 'Nothing from it is sent anywhere. OpenExtract only goes online when you say so.',
    },
    {
      id: 'open', name: 'Open source',
      title: "Don't take my word for it.",
      sub: 'OpenExtract is open source. Anyone can read the code and check.',
    },
    {
      id: 'careful-done', name: 'A copy',
      title: 'Being careful? When this finishes, you have a copy.',
      sub: "It's on your own computer. Save the photos in it whenever you like.",
    },
    {
      id: 'one-thing-done', name: 'Find it',
      title: 'Looking for one thing? Search for a name or a word.',
      sub: 'Then save the original voicemail, photo or conversation.',
    },
    {
      id: 'record-done', name: 'In order',
      title: 'Need a record? Save it in order, with dates and times.',
      sub: 'A PDF to print, or a spreadsheet, as many times as you need.',
    },
    {
      id: 'people-say', name: 'What people say',
      title: "After 20,000 downloads, here's what people wrote.",
    },
    // From the site's published thank-yous (openextract.app/api/thanks, 2026-12-03), typos and
    // all; "…" where words are cut (the dad quote goes on to say he'll pay "when I can in the
    // future", which would make paying later the norm). One to a slide, big: one reader each,
    // and the last makes the price point in a user's words.
    {
      id: 'quote-dad', name: 'A thank-you', quote: true,
      title: 'Recovered sentimental voicemails from my passed Dad. Thank you so much, this means a lot…',
    },
    {
      id: 'quote-photos', name: 'A thank-you', quote: true,
      title: "Made a backup, and thanks to OpenExtract I could retrieve it easily. Otherwise years of photo's would've been gone :)",
    },
    {
      id: 'quote-fifty', name: 'A thank-you', quote: true,
      title: 'This app made it easy to back up and save parts of my ios that I could not otherwise I would have to pay $50 for.',
    },
    // What went into it, in Charles's words, and the size of it. The tests outnumbering the app
    // is the point: care, not just bulk.
    {
      id: 'hours', name: 'Thousands of hours',
      title: "I've put thousands of hours into giving you the most value I can.",
      sub: 'OpenExtract is over 50,000 lines of code, with even more written to test it.',
    },
    // Why there's no set price: the three readers again.
    {
      id: 'worth-differs', name: 'Worth differs',
      title: "The same backup isn't worth the same to everyone.",
      sub: "A copy before a new phone. A parent's voice. Proof for a court date.",
    },
    // "Free", both ways, in the creed's words.
    {
      id: 'free-two-ways', name: 'Free, in two ways',
      title: "So it's free, in two ways.",
      sub: 'Free to use, and nobody will hold you to paying. I call it an open value exchange.',
    },
    // The expectation, both halves, word for word as on the pay bar (present tense: the backup
    // is still running): value for value, and a reason when there was none.
    {
      id: 'expectation', name: 'The expectation',
      title: "If it gives you value, pay what it's worth to you.",
      sub: "If it doesn't, tell me why, so I can make it better.",
    },
    // Each reader prices their own thing, asked in the same words that named them above.
    {
      id: 'careful-worth', name: 'Being careful',
      title: 'Being careful? What would this copy be worth if your phone were lost tomorrow?',
    },
    {
      id: 'one-thing-worth', name: 'One thing',
      title: "Looking for one thing? What's that voicemail, photo or conversation worth to you?",
    },
    {
      id: 'record-worth', name: 'A record',
      title: "Need a record? What's it worth to have it, in order, the day you need it?",
    },
    {
      id: 'hook', name: "You'll know",
      title: "When you have it, you'll know what it was worth.\nYou're free either way.",
      closing: true,
    },
  ];
}

// Short slides move quickly: about a quarter second a word, 5 to 9 seconds.
function readingTime(c: Slide): number {
  const words = [c.title, c.sub ?? ''].join(' ').split(/\s+/).length;
  return Math.min(9000, Math.max(5000, 2500 + words * 250));
}

function MediaPanel({ media }: { media: Media }) {
  return (
    <div className="h-full rounded-xl overflow-hidden border border-rule bg-sand">
      <img src={media.src} alt={media.alt} className="w-full h-full object-cover" style={{ objectPosition: media.focus ?? 'center' }} />
    </div>
  );
}

export default function BackupStory() {
  const story = slides();
  const [index, setIndex] = useState(0);
  const [elapsed, setElapsed] = useState(0);
  const [userPaused, setUserPaused] = useState(false);
  // OpenExtract is minimized or hidden: nobody can read it, and Chromium slows its timers then
  const [away, setAway] = useState(() => document.visibilityState === 'hidden');
  const [hidden, setHidden] = useState(false);
  const last = useRef(performance.now());

  const current = story[index];
  const duration = readingTime(current);
  const paused = userPaused || away;

  useEffect(() => {
    const onVisibility = () => setAway(document.visibilityState === 'hidden');
    document.addEventListener('visibilitychange', onVisibility);
    return () => document.removeEventListener('visibilitychange', onVisibility);
  }, []);

  useEffect(() => {
    last.current = performance.now();
    if (paused) return;
    const timer = setInterval(() => {
      const now = performance.now();
      const step = now - last.current;
      last.current = now;
      setElapsed((e) => e + step);
    }, 100);
    return () => clearInterval(timer);
  }, [paused, index]);

  // After the last chapter, start again: it runs for as long as the backup does.
  useEffect(() => {
    if (elapsed < duration) return;
    setIndex((index + 1) % story.length);
    setElapsed(0);
  }, [elapsed, duration, index, story.length]);

  const go = (i: number) => {
    setIndex(((i % story.length) + story.length) % story.length);
    setElapsed(0);
  };

  if (hidden) {
    return (
      <button onClick={() => setHidden(false)} className="text-xs text-text-tertiary hover:text-text-primary hover:underline">
        Show the story again
      </button>
    );
  }

  return (
    <section
      className="mt-2"
      aria-label="While you wait"
      data-backup-story
    >
      {/* Where you are: one bar a chapter, the current one fills as it plays */}
      <div className="flex items-center gap-3 mb-3">
        <div className="flex-1 flex gap-1.5">
          {story.map((c, i) => (
            <button
              key={c.id}
              onClick={() => go(i)}
              className="flex-1 py-1.5 group"
              aria-label={`Slide ${i + 1}: ${c.name}`}
              aria-current={i === index ? 'step' : undefined}
              title={c.name}
            >
              <span className="block h-1 rounded-full bg-gray-200 overflow-hidden group-hover:bg-gray-300">
                <span
                  className="block h-full bg-accent rounded-full"
                  style={{ width: i < index ? '100%' : i === index ? `${Math.min(100, (elapsed / duration) * 100)}%` : '0%' }}
                />
              </span>
            </button>
          ))}
        </div>
        <button onClick={() => setHidden(true)} className="text-xs text-text-tertiary hover:text-text-primary" title="Hide the story">
          Hide
        </button>
      </div>

      <div className="relative h-[400px]">
        {story.map((c, i) => {
          // Out first, then in: the old slide fades in 200 ms, the new one starts as it ends,
          // so two slides' text never overlap.
          const state = i === index
            ? 'opacity-100 translate-x-0 duration-500 delay-200'
            : `opacity-0 duration-200 ${i < index ? '-translate-x-6' : 'translate-x-6'}`;
          const card = c.closing ? 'bg-accent-wash border-accent-line' : 'bg-sand border-rule';
          return (
            <div
              key={c.id}
              className={`absolute inset-0 flex gap-5 transition-all ease-out motion-reduce:transition-opacity motion-reduce:translate-x-0 ${state} ${i === index ? '' : 'pointer-events-none'}`}
              aria-hidden={i !== index}
              data-chapter={c.id}
            >
              {c.media && (
                <div className="w-[48%] flex-shrink-0">
                  <MediaPanel media={c.media} />
                </div>
              )}
              {/* The statement, big and bold, on its own card */}
              <div className={`flex-1 min-w-0 rounded-2xl border flex flex-col justify-center ${card} ${c.media ? 'px-10 py-10' : 'px-14 py-12'}`}>
                {c.quote && (
                  <p className="mb-4 text-[15px] font-medium uppercase tracking-wider text-accent">What people are saying</p>
                )}
                <h2 className={`font-sans font-semibold tracking-[-0.02em] whitespace-pre-line ${c.closing ? 'text-accent' : 'text-text-primary'} ${c.media ? 'text-[40px] leading-[1.1]' : c.quote && c.title.length > 70 ? 'text-[44px] leading-[1.12]' : 'text-[52px] leading-[1.08]'}`}>
                  {c.quote ? `“${c.title}”` : c.title}
                </h2>
                {c.quote && <p className="mt-5 text-[18px] text-text-secondary">From a thank-you note, shared with permission</p>}
                {c.sub && (
                  <p className={`mt-5 text-text-secondary leading-snug max-w-[760px] ${c.media ? 'text-[20px]' : 'text-[24px]'}`}>{c.sub}</p>
                )}
                {c.closing && <p className="mt-6 text-[24px] font-medium text-text-primary">— Charles</p>}
              </div>
            </div>
          );
        })}
      </div>

      <div className="mt-3 flex items-center gap-2">
        <button
          onClick={() => go(index - 1)}
          className="w-8 h-8 rounded-full border border-rule flex items-center justify-center text-text-secondary hover:text-text-primary hover:border-gray-300"
          aria-label="Previous slide"
        >
          <ChevronLeft size={16} />
        </button>
        <button
          onClick={() => setUserPaused((p) => !p)}
          className="w-8 h-8 rounded-full border border-rule flex items-center justify-center text-text-secondary hover:text-text-primary hover:border-gray-300"
          aria-label={userPaused ? 'Play' : 'Pause'}
        >
          {userPaused ? <Play size={14} /> : <Pause size={14} />}
        </button>
        <button
          onClick={() => go(index + 1)}
          className="w-8 h-8 rounded-full border border-rule flex items-center justify-center text-text-secondary hover:text-text-primary hover:border-gray-300"
          aria-label="Next slide"
        >
          <ChevronRight size={16} />
        </button>
        <span className="ml-2 text-xs text-text-tertiary">{index + 1} of {story.length}</span>
      </div>
    </section>
  );
}
