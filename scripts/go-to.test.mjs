// "Go to" above the main search's results (src/lib/goTo.ts): the words that name a screen or
// something the app does lead there, the ones that ask for something it can't do get an answer, and
// nothing else does either. Half of this file is what must bring up nothing: people's names and the
// words people look for in their own messages.
// Run with: node --test scripts/go-to.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { loadTs } from './test-helpers/load-ts.mjs';

const { answerOn, cantRead, goTo, SELECT_NOTE } = loadTs('src/lib/goTo.ts');

const ALL = ['messages', 'whatsapp', 'photos', 'people', 'contacts', 'calls', 'notes', 'voicemail', 'podcasts', 'voice_memos', 'calendar', 'files', 'browser_history'];
const BACKUP = { has: ALL, lacks: [], encrypted: true, hiddenPhotos: 3, leftOut: true, photosInICloud: 19 };
const ids = (query, backup = BACKUP) => goTo(query, backup).map(g => g.id);
const first = (query, backup = BACKUP) => goTo(query, backup)[0];

test('screen names and everyday words for them', () => {
  const cases = {
    contacts: ['contacts', 'address book', 'Address Book', 'phone numbers', 'phone number', 'phone book', 'my contacts', 'email addresses'],
    videos: ['videos', 'video', 'movies', 'all my videos', 'show me my videos'],
    photos: ['photos', 'pictures', 'pics', 'camera roll', 'where are my photos', "can't find my pictures", 'photos from 2023', 'photos from august 2025'],
    hidden: ['hidden photos', 'the hidden album', 'hidden pictures'],
    favorites: ['favorites', 'favourites', 'favorite photos', 'my favorite pictures'],
    messages: ['messages', 'texts', 'sms', 'iMessages', 'text messages', 'conversations', 'texts on my phone', 'how many messages do I have'],
    calls: ['calls', 'call history', 'call log', 'missed calls', 'phone calls', 'FaceTime'],
    voicemail: ['voicemail', 'voice mail', 'voicemails', 'deleted voicemails'],
    voice_memos: ['voice memos', 'recordings', 'voice recordings'],
    notes: ['notes', 'my notes'],
    deleted: ['deleted messages', 'deleted', 'recover deleted texts', 'lost messages', 'how do I recover messages'],
    save: ['save', 'export', 'print', 'pdf', 'PDF', 'excel', 'spreadsheet', 'csv', 'how do I print', 'save as pdf', 'export to excel', 'save everything to my computer'],
    encrypted: ['password', 'encrypted', 'backup password', 'is this backup encrypted'],
    missing: ['missing photos', 'not in this backup', 'missing messages'],
    settings: ['settings', 'text size', 'larger text'],
    web: ['web history', 'browser history', 'safari'],
    calendar: ['calendar'], people: ['people'], timeline: ['timeline'], whatsapp: ['whatsapp', 'WhatsApp messages'],
    podcasts: ['podcasts'], files: ['files'], details: ['backup details'], screenshots: ['screenshots'],
  };
  for (const [id, queries] of Object.entries(cases)) for (const q of queries) assert.equal(ids(q)[0], id, `"${q}"`);
});

test('each opens the right screen, showing the right thing', () => {
  assert.deepEqual([first('videos').tab, first('videos').opts], ['photos', { photos: { kind: 'video' } }]);
  assert.deepEqual([first('hidden photos').tab, first('hidden photos').opts], ['photos', { photos: { album: 'Hidden' } }]);
  assert.deepEqual(first('favorites').opts, { photos: { album: 'Favorites' } });
  assert.equal(first('address book').tab, 'contacts');
  assert.equal(first('pdf').tab, 'export');
  assert.equal(first('deleted messages').tab, 'record_recovery');
  assert.deepEqual([first('missing photos').tab, first('missing photos').opts], ['home', { leftOut: true }]);
  assert.equal(first('text size').tab, 'settings');
});

test('what someone wants to do with it comes with it, at most three in all', () => {
  assert.deepEqual(ids('save all pictures from messages'), ['chat_files', 'save']);
  assert.deepEqual(ids('how do I print my texts'), ['messages', 'save']);
  assert.deepEqual(ids('copy photos to my computer'), ['photos', 'save']);
  assert.deepEqual(ids('photos & videos'), ['photos', 'videos']);
  assert.deepEqual(ids('whatsapp pictures'), ['whatsapp_files']);
  assert.deepEqual(ids('chats'), ['messages', 'whatsapp']);
  assert.equal(ids('save photos, videos, notes and calls').length, 3);
});

test('it says what this backup has, or that it has none', () => {
  const plain = { has: ['messages', 'photos', 'people', 'contacts', 'notes'], lacks: ['calls', 'voicemail', 'calendar', 'browser_history'], encrypted: false, hiddenPhotos: 0, leftOut: false };
  // Its main page has a tile saying why
  assert.deepEqual(goTo('call history', plain), [{ id: 'no_calls', tab: 'home', label: 'Calls: not in this backup', line: 'Its main page says why' }]);
  // Most iPhones never had WhatsApp: nothing to go to, and nothing missing
  assert.deepEqual(ids('whatsapp', plain), []);
  assert.deepEqual(ids('chats', plain), ['messages']);
  assert.match(first('hidden photos', plain).line, /no hidden photos/);
  assert.match(first('password', plain).line, /isn't encrypted/);
  assert.match(first('password').line, /is encrypted/);
  // With nothing listed as left out, the plain fact about iCloud
  assert.deepEqual([first('missing photos', plain).tab, first('missing photos', plain).opts], ['photos', undefined]);
  assert.deepEqual(ids('deleted messages', { ...plain, has: ['notes'] }), []);
});

test('in quotes, or with any word that is something else, it is a search of the backup', () => {
  for (const q of [
    '"photos"', '“videos”', 'wifi password', 'photos of Theo', 'videos of the kids', 'save the date', 'print it', 'save this', 'save me a seat',
    'call mom', 'call me', 'text me', 'notes for school', 'deleted scene', 'deleted photos', 'deleted calls', 'my number', 'find my phone', 'print shop',
    'movies tonight', 'people suck', 'missing you', 'calendar invite', 'excel at it', 'save 2024', 'save march', 'last year', 'happy new year', 'icloud storage full',
    'messages from Karin', 'export business', 'pictures frame', 'download', 'copy that', '2024', '503 555 0123', '', '   ', '?', '& and',
  ]) assert.deepEqual(ids(q), [], `"${q}"`);
});

// ── What OpenExtract can't do ──
// People in tests, and in reports, looked all over the app for these (OE-84, OE-235, OE-365, OE-400).

const ANSWERS = {
  cant_delete: ['delete', 'how do I delete', 'delete messages', 'Delete a conversation', 'delete texts from my iPhone', 'delete photos', 'erase my iphone',
    'delete duplicate photos', 'remove contacts', 'can OpenExtract delete messages?', 'delete old text messages', 'delete everything'],
  cant_put_back: ['put my notes back on my iPhone', 'put photos back', 'put back on my iphone', 'restore backup', 'restore to iPhone', 'restore photos',
    'restore individual notes', 'transfer to android', 'transfer messages to a new iPhone', 'move texts to my new phone', 'copy photos to my iphone',
    'iphone to android', 'messages to Android', 'transfer contacts to Samsung Galaxy', 'is it possible to put messages back on my iphone'],
  other_chats: ['messenger', 'Facebook Messenger', 'facebook', 'fb messages', 'Instagram DMs', 'telegram', 'signal messages', 'signal app', 'snapchat',
    'save my messenger chats', 'where are my facebook messages', 'whatsapp business', 'recover deleted snapchat messages'],
  no_apps: ['where are my old apps', 'old games and apps', 'my apps', 'get my games back', 'game progress', 'list of apps', 'restore apps to my new iphone'],
  icloud: ['icloud', 'iCloud photos', 'photos only in iCloud', 'download photos from icloud', 'videos in icloud'],
  backup_password: ['forgot password', 'I forgot my backup password', "I don't remember the password", 'what is my backup password', 'remove backup password',
    'change backup password', 'turn off encryption', "don't know the backup password"],
};

test('asking for something it can\'t do gets an answer, not a screen', () => {
  for (const [id, queries] of Object.entries(ANSWERS)) {
    for (const q of queries) assert.deepEqual(goTo(q, BACKUP).map(g => [g.id, g.answer]), [[id, true]], `"${q}"`);
  }
  // Messages deleted on the iPhone can be looked for: that comes first
  assert.deepEqual(ids('restore messages'), ['deleted', 'cant_put_back']);
  assert.deepEqual(ids('restore messages to my iphone'), ['cant_put_back']);
});

test('what it can do still leads there', () => {
  assert.deepEqual(ids('transfer photos to my computer'), ['photos', 'save']);
  assert.deepEqual(ids('copy messages from iphone to pc'), ['messages', 'save']);
  assert.deepEqual(ids('deleted messages'), ['deleted']);
  assert.deepEqual(ids('whatsapp messages'), ['whatsapp']);
  assert.deepEqual(ids('password'), ['encrypted']);
  assert.deepEqual(ids('backup password'), ['encrypted']);
});

test('each answer says no plainly, why, and what to do instead', () => {
  const says = (q, backup) => { const { label, line } = first(q, backup); return `${label}. ${line}`; };
  assert.equal(says('delete'), "OpenExtract can't delete anything from your backup. "
    + 'It only reads it. To delete a conversation from your iPhone, use the Messages app on the iPhone.');
  assert.match(says('delete photos'), /To delete photos from your iPhone, use the Photos app on the iPhone\.$/);
  assert.match(says('delete voicemails'), /use the Phone app on the iPhone\.$/);
  assert.match(says('delete files'), /To delete something from your iPhone, use the app it's in, on the iPhone\.$/);

  // Whole backups can be restored, by Finder and Apple Devices: that wipes what's on the iPhone, so it says so
  assert.match(says('put my notes back'), /can't put anything on an iPhone.*Finder on a Mac.*Apple Devices.*replaces everything on the iPhone/);
  assert.match(says('messages to android'), /can't put anything on an Android phone.*setup tool/);
  assert.match(says('copy photos to iphone'), /can't put photos on an iPhone.*iCloud\.com/);
  assert.match(says('transfer contacts to android'), /^Contacts can go to an Android phone.*contacts\.google\.com/);
  assert.match(says('restore contacts'), /^Contacts can go to an iPhone.*iCloud\.com/);

  assert.match(says('messenger'), /^OpenExtract doesn't read Messenger chats\. It reads Messages and WhatsApp\./);
  assert.match(first('messenger and instagram').label, /Messenger or Instagram chats$/);
  assert.match(first('facebook messenger telegram snapchat').label, /Messenger, Telegram or Snapchat chats$/);
  assert.match(says('my old games'), /aren't kept in a backup.*App Store/);

  assert.match(says('icloud'), /^19 photos and videos were only in iCloud.*OpenExtract can't reach iCloud/);
  assert.match(says('icloud', { ...BACKUP, photosInICloud: 1 }), /^1 photo or video was only in iCloud. So it isn't in this backup/);
  assert.match(says('icloud', { ...BACKUP, photosInICloud: undefined }), /Download and Keep Originals.*back up again/);

  // The same words as where a backup asks for its password: the setting beside this one wipes the iPhone
  const { RESET_STEPS, RESET_KEEPS } = loadTs('src/lib/backupPassword.ts');
  for (const words of [RESET_STEPS, RESET_KEEPS, 'Not Erase All Content and Settings', 'not even Apple']) assert.ok(says('forgot backup password').includes(words), words);
  assert.match(says('forgot backup password', { ...BACKUP, encrypted: false }), /This backup doesn't have one\./);

  for (const q of Object.values(ANSWERS).flat()) assert.doesNotMatch(says(q), /—|undefined|  /, q);
});

test('an answer links to the screen that helps, when this backup has one', () => {
  const link = (q, backup) => { const { tab, link, opts } = first(q, backup); return [tab, link, opts]; };
  assert.deepEqual(link('transfer contacts to android'), ['contacts', 'Open Address book', undefined]);
  assert.deepEqual(link('restore backup'), ['contacts', 'Open Address book', undefined]);
  assert.deepEqual(link('restore photos'), ['photos', 'Open Photos', undefined]);
  assert.deepEqual(link('icloud photos'), ['home', 'How to get them', { leftOut: true }]);
  assert.deepEqual(link('icloud photos', { ...BACKUP, photosInICloud: 0 }), ['photos', 'Open Photos', undefined]);
  for (const q of ['delete', 'messenger', 'my apps', 'forgot password']) assert.deepEqual(link(q), [undefined, undefined, undefined], q);
  // No contacts, no photos: no link to them, and nothing said about them
  const bare = { ...BACKUP, has: ['messages'], photosInICloud: 0 };
  for (const q of ['transfer contacts to android', 'restore backup', 'restore photos', 'icloud']) {
    assert.deepEqual([first(q, bare).answer, first(q, bare).tab], [true, undefined], q);
    assert.doesNotMatch(first(q, bare).line, /Address book/, q);
  }
});

test('words that only look like asking for those are a search of the backup', () => {
  for (const q of [
    'delete it', 'delete this', 'delete Karin', 'delete my account', 'delete facebook', 'remove', 'erase', 'remove it', 'did you delete the photos', '"delete"',
    'restore', 'restore the house', 'put it back', 'put back the tent', 'put the kids to bed', 'he put the phone back', 'call me back on my phone', 'get back to me',
    'move', 'transfer', 'move house', 'move to Portland', 'transfer to savings', 'bank transfer', 'switch phones', 'new phone', 'android', 'my new android phone',
    'signal', 'no signal', 'line', 'in line', 'snap', 'message me on facebook', "she's on instagram", 'Karin instagram', 'facebook marketplace', 'messenger bag',
    'apps', 'games', 'app', 'the app', 'download the app', 'new app', 'games tonight', 'the games', 'lost games', 'board games',
    'icloud storage full', 'icloud password', 'apple id password', 'netflix password', 'reset password', 'forgot my wallet', 'forgot', 'constructor',
  ]) assert.deepEqual(ids(q), [], `"${q}"`);
});

// Fictional and common names. Some are words: Will, Mark, Grace, Drew, April, May, June, Faith, Chase.
const NAMES = `
  Theo Navarro|Karin Lindqvist|Leah Brandt|Erik Lindqvist|Rosa Delgado|Owen Castellanos|Greg Lindqvist|Kenji Mori|Lucía Navarro|Ingrid Lindqvist
  James|Mary|Robert|Patricia|John|Jennifer|Michael|Linda|David|Elizabeth|William|Barbara|Richard|Susan|Joseph|Jessica|Thomas|Sarah|Charles|Karen
  Christopher|Lisa|Daniel|Nancy|Matthew|Betty|Anthony|Margaret|Mark|Sandra|Donald|Ashley|Steven|Kimberly|Paul|Emily|Andrew|Donna|Joshua|Michelle
  Kenneth|Carol|Kevin|Amanda|Brian|Dorothy|George|Melissa|Edward|Deborah|Ronald|Stephanie|Timothy|Rebecca|Jason|Sharon|Jeffrey|Laura|Ryan|Cynthia
  Will|Bill|Rob|Pat|Art|Rich|Drew|Grant|Chase|Page|Paige|Penny|Grace|Faith|Hope|Joy|Rose|Lily|Ivy|Daisy|Ruby|Pearl|Amber|Crystal|April|May|June
  August|Summer|Autumn|Dawn|Eve|Star|Sky|Rain|River|Brook|Heather|Holly|Olive|Basil|Sage|Miles|Max|Ace|Duke|Earl|Dean|Guy|Buddy|Junior|Christian
  Mom|Dad|Mama|Papa|Grandma|Grandpa|Nana|Auntie|Uncle Joe|Aunt May|Baby|Honey|Boss|Coach|Doc|Dr. Patel|Father Mark|Sister Grace
  Smith|Johnson|Williams|Brown|Jones|Garcia|Miller|Davis|Rodriguez|Martinez|Wilson|Anderson|Taylor|Moore|Jackson|Martin|Lee|Thompson|White|Harris
  Clark|Lewis|Robinson|Walker|Young|Allen|King|Wright|Scott|Hill|Green|Adams|Nelson|Baker|Hall|Rivera|Campbell|Mitchell|Carter|Roberts|Case|Park
  Booker|Reader|Singer|Fisher|Hunter|Mason|Porter|Fields|Banks|Waters|Woods|Stone|Bell|Ring|Church|Temple|Law|Judge|Bishop|Pope|Major|Sargent
  Mark Page|Will Case|Bill Banks|Grace Bell|May Hall|April Young|Rich Law|Drew Fields|José García|Zoë Müller|Nguyễn Văn An|李伟|Мария`;
test("a person's name never brings up a screen", () => {
  for (const name of NAMES.split(/[\n|]/).map(s => s.trim()).filter(Boolean)) {
    assert.deepEqual(ids(name), [], name);
    assert.deepEqual(ids(name.toLowerCase()), [], name);
  }
});

// What people write about, and so look for. Some name a screen or nearly: year, home, call, text,
// note, movie, event, file, storage, recover, history.
const WORDS = `
  dinner lunch breakfast coffee pizza cake birthday anniversary wedding funeral party christmas thanksgiving easter halloween vacation trip flight
  hotel airbnb passport ticket tickets train bus taxi uber car truck bike garage parking gas tire oil keys lock door house home apartment rent
  mortgage lease landlord plumber electrician contractor roof kitchen bathroom bedroom couch table chair lamp paint garden yard mower tree dog cat
  puppy kitten vet doctor dentist hospital nurse surgery appointment appointments medicine prescription pharmacy insurance doctorate therapy pain
  sick fever cough covid vaccine test tests school teacher homework college tuition grades class classes exam graduation job work boss office
  meeting meetings interview resume salary paycheck invoice invoices receipt receipts bill bills bank loan taxes tax money cash venmo paypal
  zelle check checks cheque deposit refund order orders package delivery amazon fedex ups mail email emails letter address addresses number numbers
  code codes pin login account username wifi internet router computer laptop phone iphone charger battery screen app apps game games music song songs
  album albums playlist concert band movie film show shows netflix tv book books story stories recipe recipes chicken soup bread sourdough salad
  wine beer drinks water ice weather rain snow storm sunny beach lake river mountain hike hiking camping tent boat fishing soccer baseball
  football basketball golf gym run running yoga score team coach practice love miss sorry thanks thank please hello hi hey goodnight goodbye
  yes no maybe ok okay sure lol haha congratulations congrats welcome good great bad happy sad angry tired bored busy late early soon today
  tomorrow yesterday tonight morning afternoon evening night weekend monday tuesday wednesday thursday friday saturday sunday week month year
  years day days hour hours minute minutes time times date dates plan plans event events reservation address history storage recover restore
  recording contact call text message note file document documents memo picture-day screen settle setting backup backups help support password123
  passwords secret secrets private hidden favorite remove missing lost found gift gifts present presents flowers ring dress shoes shirt
  store shop shopping groceries milk eggs list lists project report paper papers contract agreement will lawyer court custody divorce police
  accident emergency fire alarm safe safety security camera cameras light lights power electric bill water baby babies kids kid son daughter
  mother father brother sister grandma grandpa family friend friends neighbor neighbors husband wife girlfriend boyfriend everyone someone nobody
  one two three ten hundred first last next new old big small long short left right up down here there where when why who what how
  move transfer send receive copy download upload share click open close start stop wait hold turn on off all every some any more less
  erase wipe clear duplicate put bring load add back import install sync switch reset change forgot forget remember access everything data progress
  android samsung pixel galaxy signal line snap slack teams undo restored removed changed moved`;
// ("Delete" alone does bring up its answer: there's nothing else it can mean to do here. The backup's results are still first for Enter.)
test('an ordinary word never brings up a screen', () => {
  const words = WORDS.split(/\s+/).filter(Boolean);
  assert.ok(words.length > 400, String(words.length));
  for (const word of words) assert.deepEqual(ids(word), [], word);
});

test('nor do two of them, or one beside a name', () => {
  const words = [...new Set(WORDS.split(/\s+/).filter(Boolean))];
  for (let i = 0; i < words.length; i++) {
    const [a, b] = [words[i], words[(i * 7 + 3) % words.length]];
    assert.deepEqual(ids(`${a} ${b}`), [], `${a} ${b}`);
    assert.deepEqual(ids(`${a} Karin`), [], `${a} Karin`);
  }
  assert.deepEqual(ids('delete Karin'), []);
});

test('typed on a screen, it is answered there, about what the screen has', () => {
  const on = (tab, q) => answerOn(tab, q, BACKUP);
  assert.match(on('notes', 'delete').line, /To delete a note from your iPhone, use the Notes app/);
  assert.match(on('voicemail', 'how do I delete').line, /To delete a voicemail/);
  assert.match(on('calendar', 'delete').line, /To delete something from your iPhone, use the app it's in/);
  assert.match(on('notes', 'delete photos').line, /To delete photos/); // what the words say comes first
  assert.equal(on('messages', 'telegram').id, 'other_chats');
  // Ordinary words, and the backup's own in quotes, filter the screen and nothing more
  for (const q of ['karin', 'delete that before mum sees it', '"delete"', 'photos', '']) assert.equal(on('messages', q), null, q);
  // There, these are what someone is looking for
  for (const tab of ['browser_history', 'notes']) for (const q of ['facebook', 'icloud']) assert.equal(on(tab, q), null, `${tab}: ${q}`);
});

test('where things are picked it says so too, in the same words', () => {
  assert.equal(SELECT_NOTE, "This is for saving. OpenExtract can't delete anything from your backup.");
  for (const screen of ['PhotoExplorer', 'MessageExplorer']) {
    assert.match(readFileSync(`src/components/explore/${screen}.tsx`, 'utf-8'), /\{SELECT_NOTE\}/, screen);
  }
});

test("what OpenExtract can't read is said of a search for it that found nothing, with where it is on the iPhone", () => {
  const asks = {
    'Health data': ['steps', 'step count', 'how many steps did I walk in July', 'health', 'heart rate', 'sleep'],
    'Screen Time': ['screen time', 'Screen Time last week'],
    bookmarks: ['bookmarks', 'my reading list', 'Safari bookmarks'],
    'saved passwords': ['passwords', 'saved passwords', 'netflix password'],
    'apps or games': ['apps', 'old games', 'list of apps'],
    'blocked numbers': ['blocked', 'blocked numbers', 'who is blocked', 'blocked contacts'],
    'lost things': ['lost', 'lost earbuds', 'AirPods', 'air pods', 'find my', 'where are my lost keys', 'lost iPhone'],
  };
  for (const [what, queries] of Object.entries(asks)) {
    for (const q of queries) assert.match(cantRead(q) ?? '', new RegExp(`^OpenExtract can't (read|tell) .*${what}.*\\. Look on the iPhone itself, .+\\.$`), q);
  }
  // Ordinary words beside them: someone is looking for what was said
  for (const q of ['kayak', 'game night', 'parking app receipt', 'mental health', 'steps to the lake', 'lost contact', 'lost dog', 'blocked drain', 'keys', 'heartbroken', '']) assert.equal(cantRead(q), null, q);
});
