import type { OpenOptions, Tab } from '../components/explore/sections';
import { RESET_KEEPS, RESET_STEPS } from './backupPassword';
import { fold } from './search';

/**
 * "Go to", above the main search's results: when what was typed names a screen or something the
 * app does ("address book", "videos", "how do I print my texts"), the way there. The search
 * itself looks only through the backup, so these words found nothing, or a stray note.
 *
 * Only word lists, on this computer. Every word typed has to be one of them (or a small word like
 * "my"), so "photos of Theo" and "wifi password" search the backup and offer nothing here. Words
 * people look for in their messages stay out of the lists, even where a screen has that name:
 * "year", "home", "call", "note", "text", "movie", "event", "recover", "storage".
 *
 * And answers, when the words ask for something OpenExtract can't do ("delete messages", "put my
 * notes back on my iPhone", "messenger"): that it can't, why, and what to do instead. People looked
 * all over the app for these (OE-84, OE-235, OE-365, OE-400).
 */

/** What the lists need to know of the open backup. */
export interface GoToBackup {
  /** The kinds of data it has. */
  has: Tab[];
  /** The kinds its main page says it lacks, with why. */
  lacks: Tab[];
  encrypted?: boolean;
  /** How many hidden photos it has; undefined when it isn't known. */
  hiddenPhotos?: number;
  /** Its main page lists things that didn't come with it (missingData.ts). */
  leftOut: boolean;
  /** How many photos and videos it knows are only in iCloud. */
  photosInICloud?: number;
}

export interface GoTo {
  id: string;
  /** The screen whose icon it has, and which it opens; 'settings' opens Settings. An answer can have none. */
  tab?: Tab | 'settings';
  label: string;
  /** What's there; for an answer, why it can't be done and what to do instead. */
  line: string;
  opts?: OpenOptions;
  /** It's an answer, not a screen: something OpenExtract can't do. */
  answer?: true;
  /** An answer's words for the screen that helps, when there is one (`tab`). */
  link?: string;
}

type Place = Omit<GoTo, 'id' | 'answer' | 'link'> & { tab: Tab | 'settings' };
type Answer = Omit<GoTo, 'answer'>;

/** At most this many: the backup's own results are what most searches are for. */
const MOST = 3;

const SAVE_LINE = 'As a PDF to print, a spreadsheet for Excel, a web page or text';

/** Each place and the words for it, "|" between them, small words left out (SMALL). */
const PLACES: Record<string, { words: string; place: (b: GoToBackup) => Place | null }> = {
  messages: {
    words: 'messages|text messages|text message|texts|sms|mms|imessage|imessages|conversations|text conversations|chats|chat history'
      + '|message history|text history|group chats|group texts|group messages',
    place: () => ({ tab: 'messages', label: 'Messages', line: 'Every conversation, to read, print or save' }),
  },
  whatsapp: {
    words: 'whatsapp|whats app|whatsapp messages|whatsapp chats|whatsapp conversations|chats|group chats',
    place: () => ({ tab: 'whatsapp', label: 'WhatsApp', line: 'Every WhatsApp chat, to read, print or save' }),
  },
  chat_files: {
    words: 'attachments|message attachments|voice messages|audio messages',
    place: () => ({ tab: 'messages', label: 'Pictures and files in Messages', line: 'Open a conversation, then Media, to see what was sent in it, or Save from all conversations to save every picture' }),
  },
  whatsapp_files: {
    words: '',
    place: () => ({ tab: 'whatsapp', label: 'Pictures and files in WhatsApp', line: 'Open a chat, then Media, to see what was sent in it, or Save from all chats to save every picture' }),
  },
  photos: {
    words: 'photos|photo|pictures|picture|pics|images|camera roll|photo library|photo album|photo albums',
    place: () => ({ tab: 'photos', label: 'Photos', line: 'Every photo and video, by album, person or date' }),
  },
  videos: {
    words: 'videos|video|video clips|movies|home movies',
    place: () => ({ tab: 'photos', label: 'Videos', line: 'In Photos, showing only videos', opts: { photos: { kind: 'video' } } }),
  },
  screenshots: {
    words: 'screenshots|screenshot|screen shots|screen shot',
    place: () => ({ tab: 'photos', label: 'Screenshots', line: 'In Photos, showing only screenshots', opts: { photos: { kind: 'screenshot' } } }),
  },
  live_photos: {
    words: 'live photos|live photo|live pictures',
    place: () => ({ tab: 'photos', label: 'Live Photos', line: 'In Photos, showing only Live Photos', opts: { photos: { kind: 'live_photo' } } }),
  },
  favorites: {
    words: 'favorites|favourites|favorite photos|favourite photos|favorite pictures|favourite pictures|liked photos',
    place: () => ({ tab: 'photos', label: 'Favorites', line: 'The Favorites album, in Photos', opts: { photos: { album: 'Favorites' } } }),
  },
  hidden: {
    words: 'hidden photos|hidden photo|hidden pictures|hidden pics|hidden images|hidden videos|hidden album|hidden photo album',
    place: b => (b.hiddenPhotos === 0
      ? { tab: 'photos', label: 'Photos', line: 'This backup has no hidden photos' }
      : { tab: 'photos', label: 'Hidden photos', line: 'The Hidden album, in Photos', opts: { photos: { album: 'Hidden' } } }),
  },
  people: {
    words: 'people',
    place: () => ({ tab: 'people', label: 'People', line: 'Everything between you and one person, to read or save' }),
  },
  contacts: {
    words: 'contacts|contact list|contact cards|contact info|address book|phone numbers|phone number|phone book|phonebook'
      + '|email addresses|e mail addresses|vcard|vcf',
    place: () => ({ tab: 'contacts', label: 'Address book', line: 'Saved names, phone numbers, emails and addresses' }),
  },
  calls: {
    words: 'calls|phone calls|call history|call log|call logs|call list|missed calls|incoming calls|outgoing calls|facetime|facetime calls',
    place: () => ({ tab: 'calls', label: 'Calls', line: 'Who called, when and how long' }),
  },
  notes: {
    words: 'notes|apple notes|notes app|deleted notes|locked notes',
    place: () => ({ tab: 'notes', label: 'Notes', line: 'Every note, to read, print or save' }),
  },
  voice_memos: {
    words: 'voice memos|voice memo|voice notes|voice recordings|audio recordings|sound recordings|recordings|deleted recordings',
    place: () => ({ tab: 'voice_memos', label: 'Voice Memos', line: 'Recordings made on the iPhone, to play and save' }),
  },
  voicemail: {
    words: 'voicemail|voicemails|voice mail|voice mails|visual voicemail|voice messages|recordings|voicemail recordings'
      + '|deleted voicemail|deleted voicemails|spam voicemail|spam voicemails|saved voicemails',
    place: () => ({ tab: 'voicemail', label: 'Voicemail', line: 'To play, read and save, deleted ones too' }),
  },
  calendar: {
    words: 'calendar|calendars|calendar events',
    place: () => ({ tab: 'calendar', label: 'Calendar', line: 'Events, upcoming and past' }),
  },
  podcasts: {
    words: 'podcasts|podcast',
    place: () => ({ tab: 'podcasts', label: 'Podcasts', line: 'The shows followed, and what was played' }),
  },
  files: {
    words: 'files|files app',
    place: () => ({ tab: 'files', label: 'Files', line: "What's in the Files app, under On My iPhone" }),
  },
  web: {
    words: 'web history|browser history|browsing history|internet history|search history|safari|safari history|websites|web pages',
    place: () => ({ tab: 'browser_history', label: 'Web history', line: 'Pages visited in Safari and Firefox' }),
  },
  timeline: {
    words: 'timeline|time line',
    place: () => ({ tab: 'timeline', label: 'Timeline', line: 'Everything in the backup, day by day' }),
  },
  deleted: {
    words: 'deleted|undelete|deleted messages|deleted message|deleted texts|deleted text messages|deleted conversations|deleted chats'
      + '|recover messages|recover texts|recover text messages|recover deleted|recover deleted messages|recover deleted texts'
      + '|recover deleted text messages|restore messages|restore deleted messages|lost messages|lost texts|erased messages|erased texts',
    place: b => (b.has.includes('messages')
      ? { tab: 'record_recovery', label: 'Recover deleted messages', line: 'Look for messages deleted from the iPhone' } : null),
  },
  save: {
    words: 'pdf|pdfs|excel|csv|spreadsheet|spreadsheets',
    place: () => ({ tab: 'export', label: 'Save to computer', line: SAVE_LINE }),
  },
  details: {
    words: 'backup details|backup info|backup size|statistics|stats|top conversations',
    place: () => ({ tab: 'dashboard', label: 'Backup details', line: 'Busiest days, top conversations, sizes' }),
  },
  encrypted: {
    words: 'password|backup password|encrypted|encrypted backup|backup encrypted|unencrypted|encryption|backup encryption',
    place: b => ({
      tab: 'dashboard', label: 'Backup details',
      line: b.encrypted === undefined ? 'Whether this backup is encrypted'
        : b.encrypted ? "This backup is encrypted, and it's open: its password isn't needed again"
        : "This backup isn't encrypted, so it has no password",
    }),
  },
  missing: {
    words: 'missing photos|missing photo|missing pictures|missing videos|missing messages|missing voicemail|missing voicemails'
      + '|photos missing|pictures missing|videos missing|lost photos|lost pictures|not backup|missing backup',
    place: b => (b.leftOut
      ? { tab: 'home', label: "What isn't in this backup", line: 'What stayed in iCloud or on the iPhone, and how to get it', opts: { leftOut: true } }
      : { tab: 'photos', label: 'Photos', line: "Photos kept only in iCloud don't come with a backup" }),
  },
  nothing: { words: '', place: () => null },
  settings: {
    words: 'settings|preferences|text size|font size|bigger text|larger text',
    place: () => ({ tab: 'settings', label: 'Settings', line: "Text size, updates, and what you've done in OpenExtract" }),
  },
};

const NOT_IN_BACKUP: Partial<Record<Tab, string>> = {
  messages: 'Messages', photos: 'Photos', contacts: 'Address book', calls: 'Calls', notes: 'Notes', voicemail: 'Voicemail',
  calendar: 'Calendar', browser_history: 'Web history',
};

/** Every phrase, with the places it names. */
function allPhrases(): Map<string, string[]> {
  const phrases = new Map<string, string[]>();
  const add = (words: string, id: string) => phrases.set(words, [...(phrases.get(words) ?? []), id]);
  for (const [id, { words }] of Object.entries(PLACES)) for (const w of words.split('|')) if (w) add(w, id);
  // "Pictures from messages", "text message photos", "whatsapp videos": what was sent in chats, not the camera's own
  for (const what of ['photos', 'photo', 'pictures', 'picture', 'pics', 'images', 'videos', 'video', 'files', 'attachments', 'media']) {
    for (const where of ['messages', 'message', 'texts', 'text', 'text messages', 'text message', 'sms', 'imessage', 'imessages', 'conversations', 'chats']) {
      add(`${what} ${where}`, 'chat_files');
      add(`${where} ${what}`, 'chat_files');
    }
    add(`${what} whatsapp`, 'whatsapp_files');
    add(`whatsapp ${what}`, 'whatsapp_files');
  }
  // Nothing in the app brings these back, so they offer nothing rather than the wrong thing
  for (const what of ['photos', 'pictures', 'videos', 'calls', 'contacts']) add(`deleted ${what}`, 'nothing');
  return phrases;
}
const PHRASES = allPhrases();
// Whole on their own, but not a part of something else
const ALONE = new Set(['deleted', 'undelete']);
const LONGEST = Math.max(...[...PHRASES.keys()].map(p => p.split(' ').length));

const list = (words: string) => new Set(words.split(' ').filter(Boolean));
// Words that say nothing about where: "how do I see all my photos", "show me the calls from my iphone"
const SMALL = list('a an all any my our the every some of in on to from for with by as into onto at i we do does can could how where which is are '
  + 'was were what whats many have cant see show find look view open go get need want please sent received iphone');
// Words for when: they narrow a place down, and name none ("photos from 2023", "last march"): April and June are people too
const WHEN = list('january february march april may june july august september october november december jan feb mar apr jun jul aug sep sept oct nov dec '
  + 'spring summer fall autumn winter year years month months week weeks today yesterday last latest recent newest oldest old new first');
// Asking for files on the computer. The first ones say it by themselves
const SAVE = list('save saving export exporting print printing');
const SAVE_WITH_MORE = list('copy download transfer');
const SAVE_WHERE = list('computer pc mac laptop desktop usb everything data');

/** The words of a query, with "," for "and": "Photos & my videos" → photos , my videos. */
function split(query: string): string[] {
  return fold(query).replace(/['’]/g, '').replace(/&|\+|,|\/|\band\b|\bor\b/g, ' , ').replace(/[^\p{L}\p{N},]+/gu, ' ').trim().split(' ').filter(Boolean);
}

/** The places those words name, in the order they come; null when any of them isn't one. */
function named(words: string[]): string[] | null {
  const ids: string[] = [];
  for (let at = 0; at < words.length;) {
    if (words[at] === ',') { at++; continue; }
    let length = Math.min(LONGEST, words.length - at);
    while (length > 0 && !PHRASES.has(words.slice(at, at + length).join(' '))) length--;
    // "Phone" is part of some of them ("phone numbers"); elsewhere it's a small word ("texts on my phone")
    if (length === 0 && words[at] === 'phone') { at++; continue; }
    if (length === 0 || (words.length > 1 && length === 1 && ALONE.has(words[at]))) return null;
    ids.push(...PHRASES.get(words.slice(at, at + length).join(' '))!);
    at += length;
  }
  return ids;
}

// On these, "facebook" or "icloud" is what someone is looking for, not a question
const LOOKED_FOR: Tab[] = ['notes', 'browser_history'];

/** What to answer to a search inside one screen, above what it finds there; null for most searches. */
export function answerOn(tab: Tab, query: string, backup: GoToBackup): GoTo | null {
  if (/["“”]/.test(query)) return null;
  const answer = answerFor(query, backup, ON_SCREEN[tab]);
  return answer && (!LOOKED_FOR.includes(tab) || answer.id.startsWith('cant_')) ? { ...answer, answer: true } : null;
}

/** Where a search's words lead in the app: nothing for a name or an ordinary word. In quotes, it's the backup's own words they're after. */
export function goTo(query: string, backup: GoToBackup): GoTo[] {
  if (/["“”]/.test(query)) return [];
  const found = placesFor(query, backup);
  const answer = answerFor(query, backup);
  if (!answer) return found;
  // "Restore messages" can be the ones deleted on the iPhone too: that screen first, then the answer
  const both = found[0]?.id === 'deleted' && !ONTO_A_PHONE.test(fold(query)) ? found.slice(0, 1) : [];
  return [...both, { ...answer, answer: true }];
}

function placesFor(query: string, backup: GoToBackup): GoTo[] {
  const words = split(query.replace(/\bshow me\b/i, 'show').replace(/\bthis backup\b/i, 'backup'));
  const saves = words.some(w => SAVE.has(w));
  const savesMore = saves || words.some(w => SAVE_WITH_MORE.has(w));
  const rest = words.filter(w => !SMALL.has(w) && !SAVE.has(w) && !SAVE_WITH_MORE.has(w) && !(savesMore && SAVE_WHERE.has(w)));
  const places = rest.filter(w => !WHEN.has(w) && !/^(19|20)\d\d$/.test(w));
  // "Save" alone, or "save everything to my computer"; not "save 2024", nor a query of small words only
  const ids = places.some(w => w !== ',') ? named(places) : rest.every(w => w === ',') && saves ? [] : null;
  if (!ids) return [];
  if (savesMore) ids.push('save');

  const found: GoTo[] = [];
  for (const id of new Set(ids)) {
    const place = PLACES[id].place(backup);
    if (!place) continue;
    const { tab } = place;
    const kind = tab in NOT_IN_BACKUP || ['whatsapp', 'people', 'podcasts', 'voice_memos', 'files'].includes(tab);
    if (tab === 'settings' || !kind || backup.has.includes(tab)) found.push({ id, ...place });
    // Its main page has a tile for each of these, saying why it isn't there
    else if (backup.lacks.includes(tab) && !found.some(f => f.id === `no_${tab}`)) {
      found.push({ id: `no_${tab}`, tab: 'home', label: `${NOT_IN_BACKUP[tab]}: not in this backup`, line: 'Its main page says why' });
    }
  }
  return found.slice(0, MOST);
}

// ── What OpenExtract can't do ─────────────────────────────────────────────────

// What each is about. A name for one thing in two words is made one first (ONE_WORD).
type Subject = 'messages' | 'whatsapp' | 'photos' | 'contacts' | 'notes' | 'calls' | 'voicemail' | 'other';
const SUBJECTS: Record<Subject, { many: string; one: string }> = {
  messages: { many: 'messages texts sms imessages conversations chats threads', one: 'message text imessage conversation chat thread' },
  whatsapp: { many: 'whatsapp', one: '' },
  photos: { many: 'photos pictures pics images videos screenshots albums', one: 'photo picture pic image video screenshot album' },
  contacts: { many: 'contacts', one: 'contact' },
  notes: { many: 'notes', one: 'note' },
  calls: { many: 'calls', one: 'call' },
  voicemail: { many: 'voicemails voicemail', one: '' },
  other: { many: 'recordings calendar events files data everything', one: 'recording event file' },
};
/** What "delete" by itself is about, on each screen. */
const ON_SCREEN: Partial<Record<Tab, Subject>> = {
  messages: 'messages', whatsapp: 'whatsapp', photos: 'photos', contacts: 'contacts', notes: 'notes', calls: 'calls', voicemail: 'voicemail',
  podcasts: 'other', voice_memos: 'other', calendar: 'other', files: 'other', browser_history: 'other', timeline: 'other',
};
const ONE_WORD: [RegExp, string][] = [
  [/\b(?:text|group) (message|chat|text)(s?)\b/g, '$1$2'],
  [/\b(?:message|text|chat) history\b/g, 'messages'],
  [/\b(?:address book|contact list|contact cards|phone ?book|phone numbers)\b/g, 'contacts'],
  [/\b(?:camera roll|photo library)\b/g, 'photos'],
  [/\bcall (?:history|log|logs|list)\b/g, 'calls'],
  [/\bvoice ?mail(s?)\b/g, 'voicemail$1'],
  [/\bvoice memos\b/g, 'recordings'],
  [/\bwhats app\b/g, 'whatsapp'],
  [/\bwhatsapp business\b/g, 'whatsappbusiness'],
  [/\b(?:facebook|fb) messenger\b/g, 'messenger'],
  [/\bsamsung galaxy\b/g, 'samsung'],
  [/\bgoogle pixel\b/g, 'pixel'],
  [/\bis (?:it|there) (?:possible|a way) to\b/g, 'can'],
];
const MANY = new Map(Object.entries(SUBJECTS).flatMap(([id, { many }]) => many.split(' ').map(w => [w, id as Subject] as const)));
const THINGS = new Map([...MANY, ...Object.entries(SUBJECTS).flatMap(([id, { one }]) => one.split(' ').filter(Boolean).map(w => [w, id as Subject] as const))]);

const DELETE = list('delete deleting erase erasing remove removing');
const DUPLICATES = list('duplicate duplicates');
const RESTORE = list('restore restoring');
const MOVE = list('transfer transferring copy copying move moving import importing sync syncing');
const ANDROID = list('android samsung pixel');
const PHONES = list('iphone phone android samsung pixel');
const SWITCH = list('switch switching');
const PUT = list('put get bring add load');
// Around the verbs: "put my notes back on my other phone", "move everything over to a new iPhone"
const AROUND = list('back onto over another other different new old only just individual');
const ONTO_A_PHONE = /\b(?:to|onto|into) (?:(?:my|a|an|the|another|other|new|old|different) )*(?:iphone|phone|android|samsung|pixel)\b/;
const ON_A_PHONE = /\b(?:on|to|onto|into) (?:(?:my|a|an|the|another|other|new|old|different) )*(?:iphone|phone|android|samsung|pixel)\b/;

// Other apps people chat in, as each is called. The second lot are words too ("no signal", "in line"): only with "chats" or "app"
const CHAT_APPS = new Map(Object.entries({
  messenger: 'Messenger', facebook: 'Messenger', instagram: 'Instagram', telegram: 'Telegram', snapchat: 'Snapchat', viber: 'Viber',
  wechat: 'WeChat', discord: 'Discord', threema: 'Threema', kakaotalk: 'KakaoTalk', whatsappbusiness: 'WhatsApp Business',
}));
const CHAT_APPS_TOO = new Map(Object.entries({
  fb: 'Messenger', insta: 'Instagram', ig: 'Instagram', signal: 'Signal', snap: 'Snapchat', line: 'Line', kik: 'Kik', skype: 'Skype', tiktok: 'TikTok',
}));
const CHATS = list('messages chats conversations texts dms');
const AROUND_CHATS = list('app history deleted old recover restore read');

const APPS = list('apps games');
// "Apps" and "games" are words people write; one of these with them says it's about getting them back
const APPS_BACK = list('old back restore restoring recover reinstall reinstalling install installed download downloaded transfer deleted data access');
const THEIRS = list('app game progress saves saved list');
const THEIR_DATA = /\b(?:app|game) (?:data|progress|saves)\b|\bsaved games\b|\blist of (?:my )?apps\b/;

const PASSWORD = list('password dont didnt');
const FORGET = list('forgot forgotten forget remember lost know');
const LOOK_UP = list('what whats find show see');
const PASSWORD_VERBS = list('reset resetting change changing recover crack bypass disable turn off without clear');
const BACKUPS = list('backup backups encryption encrypted');

const IN_ICLOUD = list('icloud only stuck stored still missing lost not back restore recover download downloading access');

/** Whether every word is in one of the sets. */
const only = (words: string[], ...sets: { has(word: string): boolean }[]) => words.every(w => sets.some(s => s.has(w)));
const some = (words: string[], set: { has(word: string): boolean }) => words.some(w => set.has(w));

/** What the words say OpenExtract should do and can't, or null. As strict as the places: every word has to belong. */
function answerFor(query: string, b: GoToBackup, on?: Subject): Answer | null {
  let text = split(query.replace(/\bopen\s?extract\b/gi, '')).filter(w => w !== ',').join(' ');
  for (const [phrase, word] of ONE_WORD) text = text.replace(phrase, word);
  const all = text.split(' ').filter(Boolean);
  const words = all.filter(w => !SMALL.has(w));
  if (all.length === 0) return null;
  const subjects = new Set(words.map(w => THINGS.get(w)).filter(Boolean) as Subject[]);
  const about = subjects.size === 1 ? [...subjects][0] : undefined;

  // Messenger, Instagram and the rest
  const apps = [...new Set(words.map(w => CHAT_APPS.get(w) ?? CHAT_APPS_TOO.get(w)))].filter((a): a is string => !!a);
  if (apps.length > 0) {
    return (some(words, CHAT_APPS) || some(words, CHATS) || words.includes('app'))
      && only(words, CHAT_APPS, CHAT_APPS_TOO, CHATS, AROUND_CHATS, SAVE, SAVE_WITH_MORE) ? otherChats(apps) : null;
  }

  // The backup's password: another one ("wifi password") has a word that isn't here
  const changes = some(words, PASSWORD_VERBS) || some(words, DELETE);
  if (words.includes('password') || (words.includes('encryption') && changes)) {
    const asks = some(words, FORGET) || (some(words, BACKUPS) && (changes || some(all, LOOK_UP)));
    return asks && only(words, PASSWORD, FORGET, PASSWORD_VERBS, DELETE, BACKUPS) ? backupPassword(b) : null;
  }

  // Deleting. The word alone too: there's nothing else it can mean to do here
  if (some(words, DELETE)) {
    const alone = words.length === 1 && /^delet/.test(words[0]);
    const what = subjects.size > 0 || some(words, DUPLICATES) || some(all, PHONES);
    return (alone || what) && only(words, DELETE, THINGS, DUPLICATES, PHONES, WHEN) ? cantDelete(about ?? on) : null;
  }

  // Photos that are only in iCloud
  if (words.includes('icloud')) {
    return only(words, IN_ICLOUD, SAVE, { has: w => THINGS.get(w) === 'photos' }) ? onlyInICloud(b) : null;
  }

  // Apps and games: "my apps", "get my old games back"
  const theirs = THEIR_DATA.test(text);
  if (some(words, APPS) || theirs) {
    return (theirs || all.includes('my') || some(words, APPS_BACK))
      && only(words, APPS, APPS_BACK, SAVE, PHONES, AROUND, ...(theirs ? [THEIRS] : [])) ? noApps() : null;
  }

  // Putting things on a phone: this iPhone again, a new one or an Android
  const android = some(words, ANDROID);
  const toPhone = ONTO_A_PHONE.test(text);
  const onPhone = ON_A_PHONE.test(text);
  const back = all.includes('back');
  const many = some(words, MANY) || some(words, BACKUPS);
  let asks = android && toPhone && (many || all.includes('iphone')); // "messages to android"
  if (some(words, RESTORE)) asks = many || some(all, PHONES);
  else if (some(words, MOVE)) asks = toPhone;
  else if (some(words, SWITCH)) asks = toPhone && android;
  // "Put my notes back", "add photos to my iphone"; "get" only with "back", as it can mean see
  else if (all.includes('put') && back) asks = many || onPhone;
  else if (some(all, PUT)) asks = onPhone && subjects.size > 0 && (back || !all.includes('get'));
  if (!asks || !only(words, RESTORE, MOVE, SWITCH, PUT, PHONES, AROUND, THINGS, BACKUPS, SAVE)) return null;
  return cantPutBack(about, android, b);
}

// ── What OpenExtract can't read ───────────────────────────────────────────────

// Each by the words that ask for it, and, where those are ordinary words, the only others that may stand beside them
const CANT_READ: { asks: Set<string>; beside?: Set<string>; cant: string; look: string }[] = [
  {
    asks: list('health step steps pedometer heart heartbeat sleep workout workouts calories'),
    beside: list('did rate count counter data apple app fitness activity walk walked walking took take total daily average number per day distance miles km'),
    cant: 'read Health data', look: 'in the Health app',
  },
  { asks: list('screentime'), cant: 'read Screen Time', look: 'in Settings > Screen Time' },
  { asks: list('bookmark bookmarks readinglist'), cant: 'read bookmarks', look: 'in Safari' },
  { asks: list('password passwords passkey passkeys'), cant: 'read saved passwords', look: 'in the Passwords app, or before iOS 18 in Settings > Passwords' },
  {
    asks: list('app apps game games'), beside: list('list old installed deleted downloaded download saved saves data progress store mobile'),
    cant: 'read apps or games', look: "in the App Store, where your account lists the ones you've had",
  },
  {
    asks: list('blocked block blocking blocklist'), beside: list('who did number numbers contact contacts caller callers person people call calls message messages text texts sender senders list phone'),
    cant: 'read blocked numbers', look: 'under Blocked Contacts in Settings',
  },
  {
    asks: list('lost stolen misplaced findmy airpods airpod airtag airtags earbuds earbud earphones headphones'),
    beside: list('keys key wallet purse phone ipad watch bag backpack laptop macbook thing things item items device devices pro max case left right'),
    cant: 'tell where lost things are', look: 'in the Find My app, or at icloud.com/find',
  },
];

/** What to say of a search that found nothing, when it asks for something OpenExtract can't read: that, and where it is. */
export function cantRead(query: string): string | null {
  const text = query.toLowerCase().replace(/\bscreen time\b/g, 'screentime').replace(/\breading list\b/g, 'readinglist')
    .replace(/\bfind my\b/g, 'findmy').replace(/\b(air|ear) (pod|tag|bud)/g, '$1$2');
  const words = split(text).filter(w => w !== ',' && !SMALL.has(w) && !WHEN.has(w) && !/^\d+$/.test(w));
  const thing = CANT_READ.find(({ asks, beside }) => some(words, asks) && (!beside || only(words, asks, beside)));
  return thing ? `OpenExtract can't ${thing.cant}. Look on the iPhone itself, ${thing.look}.` : null;
}

/** Where on the iPhone each is deleted. */
const DELETED_IN: Partial<Record<Subject, [string, string]>> = {
  messages: ['a conversation', 'Messages'], whatsapp: ['a chat', 'WhatsApp'], photos: ['photos', 'Photos'], contacts: ['a contact', 'Contacts'],
  notes: ['a note', 'Notes'], calls: ['a call', 'Phone'], voicemail: ['a voicemail', 'Phone'],
};

// Of the backup, which is what they're looking at (Charles, 2026-12-31). A whole backup can go to the Trash, from Your backups
const CANT_DELETE = "OpenExtract can't delete anything from your backup";
/** Said where things are picked: people press Select and look for Delete. */
export const SELECT_NOTE = `This is for saving. ${CANT_DELETE}.`;

function cantDelete(about: Subject | undefined): Answer {
  const [what, app] = DELETED_IN[about ?? 'messages'] ?? ['something', null];
  return {
    id: 'cant_delete', label: CANT_DELETE,
    line: `It only reads it. To delete ${what} from your iPhone, use ${app ? `the ${app} app` : "the app it's in,"} on the iPhone.`,
  };
}

// OE-84. The site says the same at more length (website/static/api/_lib/known-fixes.js, put-back-on-iphone)
function cantPutBack(about: Subject | undefined, android: boolean, b: GoToBackup): Answer {
  const contacts = b.has.includes('contacts');
  const book = contacts ? { tab: 'contacts' as const, link: 'Open Address book' } : {};
  const phone = android ? 'an Android phone' : 'an iPhone';
  if (about === 'contacts' && contacts) {
    return {
      id: 'cant_put_back', ...book, label: `Contacts can go to ${phone}, as a file`,
      line: `OpenExtract can't put them there itself. Save them as contact cards, then import the file at ${android ? 'contacts.google.com' : 'iCloud.com, in Contacts'}.`,
    };
  }
  if (about === 'photos') {
    return {
      id: 'cant_put_back', ...(b.has.includes('photos') ? { tab: 'photos' as const, link: 'Open Photos' } : {}),
      label: `OpenExtract can't put photos on ${phone}`,
      line: `It only copies them to this computer. Save them here first, then ${android ? 'copy them to the phone' : 'upload them at iCloud.com, in Photos'}.`,
    };
  }
  const also = contacts ? ' Contacts can go by themselves: Address book saves a file to import.' : '';
  return {
    id: 'cant_put_back', ...book, label: `OpenExtract can't put anything on ${phone}`,
    line: android
      ? `It only copies things to this computer. To bring texts over, use the setup tool that comes with the new phone, while you still have the iPhone.${also}`
      : `It only copies things to this computer. Finder on a Mac, or Apple Devices on Windows, can restore a whole backup, which replaces everything on the iPhone.${also}`,
  };
}

// OE-235. Only what's true of all of them together: which app does what changes (known-fixes.js, other-chat-apps)
function otherChats(apps: string[]): Answer {
  return {
    id: 'other_chats', label: `OpenExtract doesn't read ${apps.length > 1 ? `${apps.slice(0, -1).join(', ')} or ${apps[apps.length - 1]}` : apps[0]} chats`,
    line: "It reads Messages and WhatsApp. Some other apps keep their chats on their own servers, and some leave them out of a backup. To save them, use the app's own download or export, if it has one.",
  };
}

// OE-400
function noApps(): Answer {
  return {
    id: 'no_apps', label: "Apps and games aren't kept in a backup",
    line: "So OpenExtract can't bring them back, and it doesn't open saved games. Get the apps again from the App Store on the iPhone, where your account lists the ones you've had.",
  };
}

function onlyInICloud(b: GoToBackup): Answer {
  const n = b.photosInICloud ?? 0;
  if (n > 0) {
    return {
      id: 'icloud', tab: 'home', opts: { leftOut: true }, link: 'How to get them',
      label: n === 1 ? '1 photo or video was only in iCloud' : `${n.toLocaleString()} photos and videos were only in iCloud`,
      line: `So ${n === 1 ? "it isn't" : "they aren't"} in this backup, and OpenExtract can't reach iCloud. You can bring ${n === 1 ? 'it' : 'them'} into a new one.`,
    };
  }
  return {
    id: 'icloud', ...(b.has.includes('photos') ? { tab: 'photos' as const, link: 'Open Photos' } : {}),
    label: "Photos kept only in iCloud aren't in a backup",
    line: "OpenExtract can't reach iCloud. If some are missing, choose Download and Keep Originals on the iPhone, in Settings > your name > iCloud > Photos. Once they've downloaded, back up again.",
  };
}

// OE-154, OE-292: the same words as where a backup asks for its password (backupPassword.ts)
function backupPassword(b: GoToBackup): Answer {
  return {
    id: 'backup_password', label: "OpenExtract can't show, change or remove a backup password",
    line: `${b.encrypted === false ? "This backup doesn't have one. " : ''}Nobody can look it up, not even Apple. If you know it, Finder or Apple Devices can turn it off. If you don't, clear it on the iPhone: ${RESET_STEPS}. Not Erase All Content and Settings: that one wipes the iPhone. ${RESET_KEEPS} Then make a new backup.`,
  };
}
