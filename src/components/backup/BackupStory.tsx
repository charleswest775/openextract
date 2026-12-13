import { useEffect, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, Pause, Play } from 'lucide-react';
import workshopPhoto from './story-photos/charles-workshop.jpg';

/**
 * Charles's story, told while Back up my iPhone copies files. BackupFlow shows it once files are
 * copying, never while the iPhone waits for its passcode or gets ready: a problem there should be
 * dealt with before any story.
 *
 * The arc (rewritten from scratch with Charles, 2026-11-29): a person, not a company, out to
 * prove software can be done better → if today is a hard day, this part should be easy → no
 * account, no telemetry, no paywalls, no hidden fees → your backup stays on your computer, and the
 * code is open → what you can save when this finishes → what people say, 18,000 downloads later →
 * so good you want to pay, not made to → what's free stays free (paid extras won't limit it or
 * nag) → the hook: "Pay what it was worth to you, and help me prove there's a better way to make
 * software." The real ask still comes at the first save (PriceStep).
 *
 * The look (Charles, same day): every slide is one big, bold statement in a card, with at most a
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
 * which would make not paying the norm, and never "only if you can" (Charles, 2026-11-29).
 * Figures: downloads from GitHub's release counts (installers, including Windows auto-updates;
 * 18,852 on 2026-11-29), so "downloads", never "people"; quotes from the site's published
 * thank-yous (openextract.app/api/thanks). Nothing here takes a payment, stores anything or sends
 * anything.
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

function slides(): Slide[] {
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
    {
      id: 'better', name: 'Done better',
      title: 'I know software can be done better.',
      sub: 'My goal is to prove that to you.',
    },
    {
      id: 'hard-day', name: 'A hard day',
      title: "Maybe you're just backing up.\nIf today is a hard day, I'm sorry.",
      sub: 'A lot of people back up their iPhone when something is wrong.',
    },
    {
      id: 'easy', name: 'This part is easy',
      title: 'Either way, getting your things off your phone should be easy.',
      sub: 'Not one more thing to deal with. Maybe even pleasant.',
    },
    {
      id: 'no-account', name: 'No account',
      title: 'No account. No tracking.',
      sub: "You don't sign up, and nothing about what you do leaves your computer unless you send it.",
    },
    {
      id: 'no-paywall', name: 'No paywalls',
      title: 'No paywalls. No hidden fees.',
      sub: "You'd think that would be normal. It isn't.",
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
      id: 'can-do', name: 'When it finishes',
      title: 'When this finishes, save what you need.',
      sub: 'Photos, texts, WhatsApp chats, the voicemails in your backup and more, as many times as you like.',
    },
    {
      id: 'people-say', name: 'What people say',
      title: "After 18,000 downloads, here's what people are saying.",
    },
    // From the site's published thank-yous (openextract.app/api/thanks, 2026-11-28), typos and
    // all; "…" where words are cut. One to a slide, big.
    {
      id: 'quote-mother', name: 'A thank-you', quote: true,
      title: 'My mother passed away last December… Its a keepsake… This is something I can share with my family.',
    },
    {
      id: 'quote-dad', name: 'A thank-you', quote: true,
      title: 'Recovered sentimental voicemails from my passed Dad. Thank you so much, this means a lot…',
    },
    {
      id: 'quote-crying', name: 'A thank-you', quote: true,
      title: 'i am crying - thank you so much',
    },
    {
      id: 'money-first', name: 'Money first',
      title: 'Most software has to make money first.',
      sub: "That's how you end up with trials, sign-ups and locked buttons.",
    },
    {
      id: 'want-to-pay', name: 'Want to pay',
      title: "My goal is to make software so good you'll want to pay for it.",
      sub: 'Not be made to.',
    },
    {
      id: 'stays-free', name: 'Free stays free',
      title: "What's free stays free.",
      sub: "Backing up and saving what you want, as many times as you want. Paid extras are coming, and they won't limit it or nag you.",
    },
    {
      // Something to bring up at dinner (Charles, 2026-11-29): the story he hopes goes around.
      id: 'tell-someone', name: 'Tell someone',
      title: 'Some guy in Reno made this.',
      sub: 'No account. No nagging. Just useful. If it helped you, tell someone.',
    },
    {
      id: 'hook', name: 'Pay what it was worth',
      title: "Pay what it was worth to you, and help me prove there's a better way to make software.",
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
