'use strict';

// Answers the app shows right after a report is sent, when the report looks like
// a problem we already know about, and the "Fixes for common problems" page
// (website/static/fixes.html). Edit freely: the site redeploys when this merges,
// and the app picks up the change without a new release. After editing, run
// `node scripts/build-fixes-page.mjs` to update the page; `npm test` fails until you do.
//
// `match` is tested against what the user wrote plus the diagnostics; `when`, if
// given, must match too (diagnostics start "App: OpenExtract 0.9.0 on macOS …").
// Match the words the app and engine really use: scripts/feedback.test.mjs sends
// their real error messages through here, so add yours there when you add a fix.
// Keep `text` plain (no Markdown), short, and written for someone who isn't technical.
//
// For the page: `area` is the section it goes in ('backup', 'open', 'data' or 'app'), `seen`
// is the words the app shows, so people can search for them, and `fixedIn` is the
// version that fixed a bug of ours. A 'data' fix can leave out `seen` when it answers a
// question with nothing on screen to point at ("Can it read Messenger?"). Nothing from a
// private report goes in here.
//
// Write a fix only for what OpenExtract can't change: how iPhones, iCloud and other apps
// work, or a bug a release has fixed. When the app could do better, fix the app.
//
// `hides`, if given, lists fixes not to show alongside this one, for a vaguer fix whose
// advice would be wrong once this one matches (the app shows at most two).

// For whatsapp-chats-not-in-backup: "WhatsApp" as people write it, and the words for its media.
// A photo or document that isn't in the backup is another problem than the chats being left out.
// SPACE is spaces on one line: what someone wrote on another line is about something else.
const WHATSAPP = String.raw`\bwhats ?app?`;
const WHATSAPP_MEDIA = String.raw`(?:photos?|pictures?|pics|images?|videos?|media|attachments?|documents?|docs|pdfs?|files?|audio|voice|stickers?|gifs?)`;
const SPACE = String.raw`[^\S\n]+`;
// For whatsapp-files-not-in-backup: what people say of a file that isn't there.
const NOT_THERE = String.raw`(?:\bmissing\b|\bnot (?:all )?(?:there|showing|shown|appearing|in (?:the|this|my) backup)\b|\b(?:isn|aren|doesn|don|weren|wasn)['’]?t (?:there|show|appear|in (?:the|this|my) backup)|\bnone of (?:them|these|it) (?:is|are) (?:there|in (?:the|this|my) backup))`;
// For pictures-only-in-icloud and messages-start-later.
const MEDIA = String.raw`(?:photos?|pictures?|pics|images?|videos?|attachments?)`;
// A line the person wrote without WhatsApp in it: not one of the diagnostics' timed lines
// ("- 10:13 Saved photos: 0 saved, 1,200 not in the backup"), and not about WhatsApp, which keeps
// its own chats and media.
// Also used for voicemails, whose saves log "were missing from the backup".
const PERSONS_LINE = String.raw`(?!- \d{1,2}:\d\d)(?=(?:(?!${WHATSAPP})[^\n])*$)[^\n]*?`;
const MONTH = String.raw`(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)`;

const KNOWN_FIXES = [
  {
    id: 'backups-fail-in-0-15-0',
    title: "OpenExtract 0.15.0 can't make backups",
    area: 'backup',
    seen: ['pymobiledevice3 is not installed. Run: pip install pymobiledevice3'],
    fixedIn: '0.15.1',
    // python/device_backup.py in 0.15.0: pymobiledevice3 11.54 imports pyimg4 on its way to a
    // backup, pyimg4 reads its own package metadata, and the engine was built without it, so every
    // backup failed and the import error was reported as pymobiledevice3 missing (OE-50, OE-51,
    // OE-54). Installing pymobiledevice3 doesn't reach the app's own copy. The next version collects
    // the metadata (scripts/bundle-engine.mjs) and no longer says this, hence `when`.
    match: /pymobiledevice3 is not installed/,
    when: /App: OpenExtract 0\.15\.0\b/,
    text: "OpenExtract 0.15.0 can't make backups: a part it needs was left out when this version was built, so every backup stops at once and says pymobiledevice3 is not installed. Installing pymobiledevice3 yourself won't help, because OpenExtract uses its own copy. OpenExtract 0.15.1 fixes it: install the latest version from openextract.app, then try the backup again.",
  },
  {
    id: 'ios6-photos-stop-engine',
    title: 'Backups made by iOS 6 stop OpenExtract',
    area: 'open',
    seen: ['Sidecar exited with code 1', 'Python sidecar is not running'],
    fixedIn: '0.13.0',
    // python/main.py in 0.12.0 exited when a result held raw bytes, which list_photos gave for
    // an iOS 6 backup (Photos.sqlite keeps photo UUIDs as bytes there), so every later call
    // failed with "Python sidecar is not running" (OE-26 to OE-28). Its traceback is in the
    // report's engine log. Reinstalling, which engine-did-not-start suggests, doesn't help.
    match: /Object of type bytes is not JSON serializable/,
    hides: ['engine-did-not-start'],
    text: "OpenExtract 0.12.0 stops working a few moments after it opens a backup made by iOS 6, when it reads the backup's photos. After that, everything says \"Sidecar exited with code 1\" or \"Python sidecar is not running\". Reinstalling 0.12.0 won't help. OpenExtract 0.13.0 fixes it: install the latest version from openextract.app, then open the backup again.",
  },
  {
    id: 'engine-did-not-start',
    title: "Part of OpenExtract didn't start",
    area: 'app',
    seen: ['Python sidecar is not running'],
    // From electron/sidecar.ts: a call made while the engine is down, and a failed launch in its log.
    match: /Python sidecar is not running|\[ERROR STARTING\]/,
    text: 'Quit OpenExtract and open it again. If it still can\'t open backups, download the latest version from openextract.app and install it over this one. On Windows, security software (Windows Security, Smart App Control or an antivirus) can stop part of OpenExtract from running: check it for a recent alert about OpenExtract.',
  },
  {
    id: 'engine-files-missing',
    title: 'Part of OpenExtract is missing from the computer',
    area: 'app',
    seen: ['Part of OpenExtract is missing from this computer'],
    // PyInstaller's launcher couldn't load Python's library, in the engine log: the file wasn't there,
    // on a Windows PC with 0.1 GB free (OE-378). Versions after 0.27.6 say it (electron/sidecar.ts
    // PART_MISSING). Not when Windows refused a file that is there: then engine-did-not-start applies.
    match: /Failed to load Python (?:DLL|shared library)(?![\s\S]{0,400}?Application Control policy)|Part of OpenExtract is missing from this computer/,
    hides: ['engine-did-not-start'],
    text: "One of OpenExtract's own files isn't on the computer, so it can't open or make backups. Up to 0.27.6 it says only \"Python sidecar is not running\". It can happen when the drive fills up while OpenExtract is being installed or updated, or when security software removes a file. Free up a few GB on the drive OpenExtract is on first, because installing again on a full drive can fail the same way. Then download the latest version from openextract.app and install it over this one. If it happens again, check your security software (on Windows: Windows Security > Virus & threat protection > Protection history) for a recent alert about OpenExtract.",
  },
  {
    id: 'saving-timed-out',
    title: 'Saving stopped after 5 minutes in 0.10.2 and earlier',
    area: 'app',
    seen: ['Sidecar call timed out: export_photos'],
    fixedIn: '0.11.0',
    // electron/sidecar.ts up to 0.10.2 gave every call 5 minutes, which saving a big photo
    // library (decrypted file by file from an encrypted backup) runs past (OE-14). Later
    // versions give saving much longer, so a save that still times out there has some other
    // cause, which updating to 0.11.0 doesn't help (OE-132): hence `when`, and the last sentence
    // of the text, for people who find it on the page. The engine goes on saving after the app
    // stops waiting.
    match: /Sidecar call timed out: export_/,
    when: /App: OpenExtract 0\.(?:\d|10)\.\d+\b/,
    text: 'OpenExtract 0.10.2 and earlier stop waiting for a save after 5 minutes. That isn\'t long enough for a big photo library, especially from an encrypted backup. Install the latest version from openextract.app, which waits much longer and shows how far a save has got. If you can\'t update yet, the files usually go on saving anyway: open the folder you chose and wait until new files stop appearing, then quit and reopen OpenExtract before you browse again. A save that times out in 0.11.0 or later has a different cause: quit and reopen OpenExtract, save less at a time (one chat, say), and if it happens again tell us with Report this problem.',
  },
  {
    id: 'pdf-save-stopped-on-one-conversation',
    title: 'A PDF save of conversations stopped after an hour without progress',
    area: 'app',
    seen: ['Sidecar call timed out: export_conversation', 'Saving this PDF went an hour without getting any further'],
    // electron/pdfExport.ts gives up on a conversation or chat that goes an hour without progress
    // while it's written for a PDF, and up to 0.27.3 a "Save all" ended there (OE-351: 366 PDFs in
    // five hours, then this, after every message had been read, so most likely on a photo). The
    // engine stays busy with it, so other calls say "still busy" until the app is reopened. Later
    // versions give each photo a minute, go on past a conversation that still stops, and say so in
    // plain words ("went an hour without getting any further"), matched here too. Only for PDFs: a
    // web page of them that times out isn't this; 0.10.2 and earlier have saving-timed-out.
    match: /\bpdf:export_(?:conversation|whatsapp_chat)s?: [^\n]*(?:Sidecar call timed out|went an hour without getting any further)/,
    when: /App: OpenExtract (?!0\.(?:\d|10)\.\d+\b)\d/,
    text: "Saving conversations or chats as a PDF stops at one that goes an hour without getting any further, for example because a photo in it won't open. The PDFs saved before that are complete, in the folder you chose. OpenExtract stays busy with that conversation until you quit it, so quit and reopen OpenExtract, then save the ones that weren't saved, a few at a time. If the same one stops again, try saving it as a web page, or tell us with Report this problem.",
  },
  {
    id: 'windows-folder-window-stops-responding',
    title: 'The window for choosing a folder freezes on Windows',
    area: 'app',
    seen: ["OpenExtract's window stopped working."],
    // electron/main.ts: a window ended from Task Manager is "killed (code 1)", and the log says
    // when a file picker was open (from 0.26.0), and later versions for how long. The two in-app
    // reports of it so far (OE-287, OE-311) were both ended while Windows' folder picker was open,
    // on a Windows build where many others save through the same picker. The picker is Windows'
    // own, run by Windows' file windows with their add-ons, and while it's open OpenExtract's
    // window can't be used, so a picker that hangs looks like OpenExtract frozen.
    match: /\b(?:window-gone|not-responding): [^\n]*while a file picker was open/,
    when: /on Windows/,
    text: "The window for choosing a folder, or where to save, is Windows' own, the one every app uses, and OpenExtract's window can't be used until it closes. So when that window stops responding, all of OpenExtract seems frozen. Give it a minute: a network drive that's switched off or out of reach can hold it up. Then press Esc to close it, or press Alt+Tab to find it if it's hidden behind another window. If it happens again, restart your PC and try Save As in Notepad: if that freezes too, something in Windows is holding these windows up. Often it's an app that adds itself to them, such as OneDrive, Dropbox, Google Drive or iCloud, or a tool for Windows' file windows. Update or pause it, or disconnect network drives you no longer use, then try again.",
  },
  {
    id: 'linux-file-chooser-does-not-open',
    title: "The window for choosing a folder doesn't open on Linux",
    area: 'app',
    seen: ["The window for choosing a folder didn't open.", "The window for choosing where to save didn't open."],
    // electron/main.ts runPicker: on Linux the desktop's file chooser service (xdg-desktop-portal)
    // shows the folder and save windows. One that can't show it answers "cancelled" with nothing on
    // screen, and up to 0.26.0 the button seemed to do nothing (in-app report OE-308); later versions
    // log "[APP ERROR] picker: …" and say so. GNOME's chooser needs GNOME's own compositor: with
    // Fedora 45's packages under another one, it fails every time, and GTK's chooser works.
    match: /\bpicker: The window for choosing [^\n]* didn't open|\b(?:folder|file|directory) (?:picker|chooser|selector|dialog|window|browser)\b[^\n]{0,60}?\b(?:doesn['’]?t|does not|won['’]?t|will not|didn['’]?t|did not|never|not) (?:open|appear|show|come up|pop up)/i,
    when: /on Linux/,
    text: "On Linux, your desktop shows the windows for choosing a folder or where to save, through its file chooser service (xdg-desktop-portal). When that service is set up for another desktop, it closes the window before it appears. GNOME's chooser, for one, works only inside GNOME, so on Hyprland, Sway, niri and other desktops nothing opens. To use GTK's chooser instead: install xdg-desktop-portal-gtk with your package manager, then create the file ~/.config/xdg-desktop-portal/portals.conf with these two lines: [preferred] on the first, and org.freedesktop.impl.portal.FileChooser=gtk on the second. Log out and back in, then try again.",
  },
  {
    id: 'backup-password',
    title: 'The password for an encrypted backup',
    area: 'open',
    seen: ["That password didn't open this backup", 'Incorrect password. Please try again.'],
    // The engine says "Failed to decrypt backup: Failed to decrypt keys: incorrect passphrase?";
    // the rest is how people put it. Not "passcode": that's the iPhone's own lock. "Forgot" only
    // counts right before "my/the (backup) password", so a forgotten Wi-Fi or Apple ID password doesn't.
    // OE-68: OpenExtract 0.15.1 and earlier let you type a new password for an iPhone that already
    // had one, and the backup still used the old one.
    match: /(?:incorrect|wrong) pass(?:word|phrase)|pass(?:word|phrase) (?:is |was )?(?:incorrect|wrong)|\b(?:forg[eo]t(?:ten)?|lost|(?:(?:can|don|couldn)['’]?t|cannot|do not) remember) (?:the |my |our |this )?(?:backup |encryption |encrypted backup )?pass(?:word|phrase)\b/i,
    text: "An encrypted backup uses the password set the first time this iPhone made an encrypted backup, in Finder, iTunes or OpenExtract. A password typed for a later backup doesn't replace it: the iPhone keeps the first one. It isn't your iPhone passcode or your Apple Account password. If you can't remember it, it can't be recovered, but you can remove it on the iPhone: Settings > General > Transfer or Reset iPhone > Reset > Reset All Settings. That keeps your data but resets settings such as Wi-Fi passwords, Apple Pay cards and wallpaper. Then make a new encrypted backup with a new password.",
  },
  {
    id: 'mac-full-disk-access',
    title: 'macOS needs to allow access',
    area: 'open',
    seen: ['macOS is blocking OpenExtract from reading', 'Operation not permitted'],
    // The engine's own message starts "FULL_DISK_ACCESS_REQUIRED:"; the prose after a long
    // folder path can be cut off in the report's list of recent errors.
    match: /Operation not permitted|PermissionError|Full[ _]Disk[ _]Access/i,
    when: /on macOS/,
    text: 'macOS keeps iPhone backups in a protected folder. Open System Settings > Privacy & Security > Full Disk Access, turn on OpenExtract, then quit and reopen OpenExtract.',
  },
  {
    id: 'iphone-full',
    title: 'Your iPhone needs free space to make a backup',
    area: 'backup',
    seen: ['Your iPhone is too full to make a backup', 'Your iPhone ran out of free space while it was making the backup'],
    // The iPhone's own refusal (MBErrorDomain/105), in the engine log; up to 0.10.1 the app
    // blamed the backup drive for it (OE-10). Later versions say "Your iPhone is too full …".
    // It can also run out partway, even near the end (OE-377): its own SqliteErrorDomain/13 and
    // NSPOSIXErrorDomain/28, which up to 0.27.6 the app showed as they came.
    match: /Failed to create snapshot|iPhone is too full to make a backup|iPhone ran out of free space while|SqliteErrorDomain(?:\/| error )13\b|NSPOSIXErrorDomain(?:\/| error )28\b/,
    text: 'Your iPhone itself is too full to make a backup, however much space the computer or drive has: it needs some free space of its own to prepare one, and it can run out partway, even near the end. (OpenExtract 0.10.1 and earlier said the drive was too small instead.) On the iPhone, open Settings > General > iPhone Storage, delete or offload what you don\'t need, then try the backup again.',
  },
  {
    id: 'backup-drive-full',
    title: 'The backup needs more space than the drive has',
    area: 'backup',
    seen: ['Not enough free space for this backup'],
    // python/device_backup.py _disk_full_message() when the iPhone said how much it needs, or
    // reported its own usage. "The drive you chose only has N GB free" alone was also what 0.10.1
    // said for a full iPhone, so that wording isn't matched.
    match: /It needs more than [\d.]+ GB free, but the drive you chose has|Your iPhone has about [\d.]+ GB of data, but the drive you chose only has/,
    text: 'The drive you chose doesn\'t have room for the backup. A backup can need much more space than your iPhone shows as used, because the iPhone counts some files more than once. Choose a folder on a drive with more free space, such as an external drive, or free up space on this one, then try again.',
  },
  {
    id: 'backup-folder-in-cloud-storage',
    title: 'Not enough space in a OneDrive or iCloud Drive folder',
    area: 'backup',
    seen: ['Not enough free space for this backup', 'This folder is in OneDrive'],
    // OE-212: a backup to a OneDrive folder, "which has 85% of 1 TB available", refused because the
    // PC's own drive had 175 GB free. A synced folder is on this computer's drive, and that's the
    // space the iPhone checks. Reports leave out folder paths, so this matches what people write
    // (my OneDrive, my iCloud) and the app's own note (electron/syncedFolder.ts) beside the space
    // error. The engine's own advice is skipped: "such as OneDrive or antivirus software" and
    // "outside OneDrive or other synced folders" (folder in use), "for example in OneDrive or
    // iCloud Drive" (older backups).
    match: /(?<!such as |outside |for example in |onedrive or )\b(?:one ?drive|icloud|dropbox|google drive)\b/i,
    when: /It needs more than [\d.]+ GB free, but the drive you chose has|Your iPhone has about [\d.]+ GB of data, but the drive you chose only has/,
    hides: ['backup-drive-full'],
    text: 'A backup is saved on this computer\'s own drive, even in a OneDrive, iCloud Drive, Dropbox or Google Drive folder, so the space in your online account doesn\'t count. Those apps also upload each file while the backup is being saved, which can make it fail. Choose a folder that isn\'t in one of them, on a drive with enough free space, such as an external drive, then try again. A backup can need much more space than your iPhone shows as used, because the iPhone counts some files more than once.',
  },
  {
    id: 'encrypted-backup-no-such-value',
    title: 'Encrypted backups of some iPhones',
    area: 'backup',
    seen: ['No such value.'],
    fixedIn: '0.10.2',
    // python/device_backup.py up to 0.10.1, when an iPhone has never made an encrypted backup:
    // pymobiledevice3's MissingValueError (OE-12).
    match: /No such value\./,
    text: 'OpenExtract 0.10.1 and earlier can\'t make an encrypted backup of an iPhone that has never made one. Install the latest version from openextract.app. If you can\'t update yet, turn off "Encrypt backup" and try again; an unencrypted backup leaves out some data, such as saved passwords and Health data.',
  },
  {
    id: 'iphone-could-not-send-files',
    title: "Your iPhone couldn't send some of its files",
    area: 'backup',
    seen: ["Your iPhone couldn't send some of its files", 'Multiple errors uploading files (MBErrorDomain/104)'],
    // MBErrorDomain/104 from the iPhone (OE-6, OE-8); python/device_backup.py _FILES_NOT_SENT after 0.10.1.
    // After 0.24.0 it says how many and where: "Your iPhone couldn't send 3 of its files (2 in Photos, …)" (OE-239).
    match: /Multiple errors uploading files|iPhone couldn't send (?:some|\d+) of its files/,
    text: 'The iPhone couldn\'t read or send some of its files during the backup. Restart your iPhone, plug it back in, unlock it, then try the backup again.',
  },
  {
    id: 'managed-iphone-needs-backup-password',
    title: 'Backup stops at once: the iPhone needs a backup password',
    area: 'backup',
    seen: ['managed by a work or school', 'No backup password set when required by device management (MBErrorDomain/207)'],
    // MBErrorDomain/207 from an iPhone with a work or school profile (MDM) that allows only
    // encrypted backups (OE-242); python/device_backup.py _MANAGED_NEEDS_PASSWORD after 0.24.0.
    match: /No backup password set when required by device management|iPhone is managed by a work or school/,
    text: 'Your iPhone is managed by a work or school, and its rules allow only backups with a password. In Back up my iPhone, choose Encrypt backup and set a password you\'ll remember (you\'ll need it to open the backup), then start the backup again.',
  },
  {
    id: 'iphone-already-has-backup-password',
    title: "Encrypt backup can't be turned off",
    area: 'backup',
    seen: ['This iPhone already has a backup password'],
    // src/components/backup/BackupFlow.tsx ticks Encrypt backup for good when the iPhone already
    // has a backup password (OE-68): the iPhone encrypts every backup with it, asked or not. People
    // ask why encryption became compulsory (OE-253). "Required" alone isn't enough: a work or school
    // iPhone's rule (MBErrorDomain/207) says "required by device management" with no "encrypt".
    match: /already has a backup password|\bencrypt\w*[^\n]{0,60}?\b(?:mandatory|compulsory|required|forced|(?:no longer|not) (?:an )?option(?:al)?|can['’]?t (?:be )?(?:turn(?:ed)? off|switch(?:ed)? off|untick(?:ed)?|uncheck(?:ed)?|disabled?))|\b(?:forc(?:es|ed|ing)|demands?|insists? on|makes? me|have to|has to)\b[^\n]{0,30}?\bencrypt|\bcan['’]?t (?:turn off|switch off|untick|uncheck|disable|deselect) (?:the )?encrypt/i,
    text: "Your iPhone decides this, not OpenExtract. Once an iPhone has a backup password, set in Finder, iTunes, Apple Devices, OpenExtract or another backup app, it encrypts every backup it makes on a computer with that password, so Encrypt backup stays ticked. You'll need that password to open the backup. An encrypted backup also holds more, such as call history, Health data and saved passwords. To stop encrypting, untick Encrypt local backup in Finder on a Mac, or in Apple Devices or iTunes on Windows; it asks for the password. If you don't know the password, you can remove it on the iPhone: Settings > General > Transfer or Reset iPhone > Reset > Reset All Settings. That keeps your data but resets settings such as Wi-Fi passwords, Apple Pay cards and wallpaper. A work or school iPhone can also require a backup password.",
  },
  {
    id: 'unfinished-backup-folder',
    title: 'An unfinished backup in the folder',
    area: 'backup',
    seen: ['unfinished backup of this iPhone from an earlier try', 'Error reading backup manifest properties (MBErrorDomain/205)'],
    // MBErrorDomain/205 after an earlier try left an empty Manifest.plist (OE-6);
    // python/device_backup.py _UNFINISHED_BACKUP after 0.10.1. On a Mac with an exFAT/FAT drive,
    // 0.26.0 and earlier also say this at the very end of a finished backup ("._28", OE-301/303),
    // fixed in 0.27.0 (#422). No `fixedIn`: the earlier-try case above isn't a bug of ours, so the
    // entry is still right on 0.27.0 and later; only its last sentences are about older versions.
    match: /Error reading backup manifest properties|unfinished backup of this iPhone from an earlier try/,
    text: 'An earlier backup into this folder stopped partway, and the iPhone can\'t continue it. Choose a new, empty folder and try again. Once the new backup has finished, you can delete the unfinished one. On a Mac, OpenExtract 0.26.0 and earlier could also say this at the very end of a backup that had finished, when the folder was on a drive formatted for Windows (exFAT or FAT). OpenExtract 0.27.0 fixes it: install the latest version from openextract.app, then back up again.',
  },
  {
    id: 'backup-folder-access-denied',
    title: "OpenExtract wasn't allowed to change the backup folder",
    area: 'backup',
    seen: ["OpenExtract wasn't allowed to change a file in the backup folder", '[WinError 5] Access is denied'],
    // "[WinError 5] Access is denied: '…\\Snapshot\\00'" (OE-11); python/device_backup.py
    // _FOLDER_IN_USE after 0.10.1.
    match: /\[WinError 5\] Access is denied: '[^']*Snapshot|wasn't allowed to change a file in the backup folder/,
    text: 'Another program may be using the backup folder: OneDrive and other cloud folders, and antivirus software, can hold on to files while they work. Choose a new, empty folder that isn\'t in OneDrive or another synced folder, close any window showing the old one, then try again.',
  },
  {
    id: 'backup-stopped-after-2-hours',
    title: 'Big backups stopped after 2 hours',
    area: 'backup',
    seen: ['Sidecar call timed out: backup.start'],
    fixedIn: '0.13.0',
    // electron/main.ts up to 0.12.0 gave backup.start 2 hours in all, so a big backup that was
    // still copying stopped partway (OE-17, OE-18, OE-31). From 0.13.0 the limit counts from the
    // last progress report (electron/sidecar.ts restartClock), so this error then means 2 hours
    // with nothing from the iPhone, which this text doesn't fit: hence `when`.
    match: /Sidecar call timed out: backup\.start/,
    when: /App: OpenExtract 0\.(?:\d|1[0-2])\.\d+\b/,
    text: "OpenExtract 0.12.0 and earlier stop waiting for a backup after 2 hours, even while it's still copying, so a big backup stops partway. OpenExtract 0.13.0 fixes it: install the latest version from openextract.app, then try the backup again. It now gives up only if the iPhone sends nothing for 2 hours.",
  },
  {
    id: 'backup-connection-dropped',
    title: 'The iPhone disconnected partway through a backup',
    area: 'backup',
    seen: [
      'Your iPhone was disconnected before the backup finished',
      'The connection to your iPhone dropped partway through the backup',
      'Your computer went to sleep during the backup',
      'The connection to your iPhone was terminated unexpectedly',
    ],
    // python/device_backup.py _DEVICE_DISCONNECTED and _CONNECTION_DROPPED, and electron/main.ts
    // COMPUTER_SLEPT. Up to 0.12.0 a drop partway with the iPhone still listed said "terminated
    // unexpectedly … tap 'Trust'" (OE-29, OE-31), and the app didn't keep the computer awake.
    match: /disconnected before the backup finished|connection to your iPhone (?:dropped partway|was terminated unexpectedly)|computer went to sleep during the backup/,
    text: 'A backup can take hours, and the iPhone drops off if the computer goes to sleep or the USB connection is interrupted, even while it stays plugged in. OpenExtract 0.13.0 and later keep the computer awake during a backup, so if you have an older version, install the latest from openextract.app first. Keep the computer plugged in, keep a laptop\'s lid open, and don\'t let it sleep until the backup finishes. Plug the iPhone straight into the computer, not through a hub, dock or monitor, and try another USB port if it keeps happening. Then try the backup again.',
  },
  {
    id: 'backup-drive-stopped',
    title: 'The backup drive stopped working partway',
    area: 'backup',
    seen: [
      'Your computer had trouble writing the backup to its drive',
      'The drive the backup was being written to stopped answering',
      '[Errno 6] Device not configured',
      '[Errno 5] Input/output error',
    ],
    // python/device_backup.py _DRIVE_IO_ERROR (EIO, OE-247) and _DRIVE_GONE (ENXIO, OE-275), from
    // writing a file into the backup folder. 0.24.0 and earlier showed ENXIO, and some EIO, as
    // Python's own words; those count only for a backup, since saving has its own messages.
    match: /had trouble writing the backup to its drive|drive the backup was being written to stopped answering|backup\.start: \[Errno (?:5\] Input\/output error|6\] Device not configured)/,
    text: "The drive the backup was being saved to stopped working partway through. This usually happens when an external drive is unplugged, loses power or goes to sleep, or when it's connected through a hub. Plug the drive straight into the computer, use its own power supply if it has one, and keep the computer plugged in and awake. Then try again with a new, empty folder. If the backup was going to the computer's own drive, restart the computer first. If it keeps happening with the same drive, the drive may be failing: try another one.",
  },
  {
    id: 'iphone-search-timed-out',
    title: 'Searching for the iPhone stopped after 5 minutes',
    area: 'backup',
    seen: ['Sidecar call timed out: backup.list_devices'],
    fixedIn: '0.18.0',
    // python/device_backup.py list_devices() up to 0.17.0 waited for each iPhone with no limit of
    // its own, so one that never answered held the search until the app's 5-minute default, and
    // everything else the app asked for waited behind it (OE-37, OE-8, OE-31). 0.18.0
    // gives each step a limit, lists a silent iPhone as not answering, and gives the search 90
    // seconds (electron/main.ts); after that the app says so in plain words, and this text, about
    // waiting 5 minutes, doesn't fit: hence `when`.
    match: /Sidecar call timed out: backup\.list_devices/,
    when: /App: OpenExtract 0\.(?:\d|1[0-6])\.\d+\b|App: OpenExtract 0\.17\.0\b/,
    text: "An iPhone, or Apple's software that talks to it, didn't answer when OpenExtract searched, and OpenExtract waited 5 minutes for it. Quit OpenExtract and open it again: until you do, it keeps waiting. Then unplug the iPhone, unlock it, plug it straight into the computer (not through a hub), tap Trust if it asks, and click Refresh. If it still isn't found, restart the iPhone, and on Windows restart the PC too, which restarts Apple Devices. OpenExtract 0.18.0 fixes the wait: install the latest version from openextract.app, and it stops waiting after a few seconds and says which iPhone isn't answering.",
  },
  {
    id: 'windows-apple-devices',
    title: 'Windows needs Apple Devices to find an iPhone',
    area: 'backup',
    seen: ["OpenExtract needs Apple Devices, Apple's free iPhone app for Windows", 'Cannot connect to Apple Mobile Device Service'],
    // python/device_backup.py when it can't reach Apple's device service. Up to 0.10.0 it said
    // "Cannot connect to Apple Mobile Device Service. …"; later versions "DEVICE_SERVICE_REQUIRED: …".
    match: /DEVICE_SERVICE_REQUIRED:|Cannot connect to Apple Mobile Device Service/,
    when: /on Windows/,
    // Opening Apple Devices doesn't start the part OpenExtract needs; opening it once sets it to
    // start when you sign in, so a restart is what makes it run (tested on Windows 11).
    text: "To find or back up an iPhone, Windows needs Apple Devices, Apple's free app (iTunes works too). Get Apple Devices from the Microsoft Store, open it once, then restart your PC. Then plug in your iPhone, unlock it, and tap Trust if it asks. OpenExtract 0.27.5 and earlier find it once you click Refresh. You don't need it to open backups you already have.",
  },
  {
    id: 'no-backups-found',
    title: 'Choosing the backups folder',
    area: 'open',
    seen: ['No iPhone backups found in'],
    match: /No iPhone backups found/i,
    text: 'Choose the backup\'s own folder (the one with Manifest.db in it) or the folder it\'s in. If the backup came as a .zip file, extract it first. If a backup you were making with OpenExtract didn\'t finish, there\'s nothing to open yet: make the backup again first. On a Mac it\'s Library/Application Support/MobileSync/Backup in your user folder. On Windows it\'s usually Apple/MobileSync/Backup in your user folder, or AppData/Roaming/Apple Computer/MobileSync/Backup.',
  },
  {
    id: 'backup-drive-dropped-out',
    title: 'A backup on a drive that dropped out while it was open',
    area: 'open',
    seen: ['disk I/O error', 'Your computer had trouble reading this backup from its drive'],
    // SQLite's "disk I/O error" reading an open backup (OE-337: Windows, 0.27.0, a backup on another
    // drive that dropped out for a moment). 0.27.0 kept the dead sms.db connection, so every chat and
    // every save of one failed until the backup was opened again (openextract#438 opens it again by
    // itself, and says python/backup.py DRIVE_READ_ERROR when the drive still can't be read), fixed
    // in 0.27.1. No `fixedIn`: 0.27.1 and later still say DRIVE_READ_ERROR when the drive can't be
    // read, and this advice is right for that. Not for a backup being made: that drive's errors are
    // backup-drive-stopped's.
    match: /(?<!backup\.start(?: \(×\d+\))?: )disk I\/O error|had trouble reading this backup from its drive/,
    text: "The drive the backup is on stopped answering for a moment, as can happen when an external drive is unplugged briefly, goes to sleep or is connected through a hub. OpenExtract 0.27.1 and later read the backup again by themselves once the drive is back. Older versions keep saying \"disk I/O error\" until you go back to Your backups and open the backup again, so install the latest version from openextract.app. To keep it from happening, plug the drive straight into the computer, use its own power supply if it has one, and keep the computer awake. If it keeps happening, restart the computer. If it still does, the drive may be failing: copy the backup to another drive and open the copy.",
  },
  {
    id: 'files-missing-from-backup-folder',
    title: "Files missing from the backup's folder",
    area: 'data',
    seen: ["of this backup's files are missing from its folder", "missing from the backup's folder", 'Photo not found'],
    // OE-102: Manifest.db listed the photos, but their files weren't in the backup's folder, so every
    // photo failed with "Photo not found" (python/photos.py) and every video with "File not found"
    // (get_photo_path). After 0.17.0 the app leaves such photos out and says how many files are
    // missing (python/backup_files.py, src/lib/backupFiles.ts); the diagnostics say it too.
    match: /get_photo(?:_thumbnail)?(?: \(×\d+\))?: Photo not found|get_photo_path(?: \(×\d+\))?: File not found|\d+ files? missing from its folder|of this backup's files (?:is|are) missing from its folder/,
    // Files gone from the folder are why, not iCloud.
    hides: ['pictures-only-in-icloud'],
    text: "The backup lists these files, but they aren't in its folder, so OpenExtract can't open them. This usually happens when a backup folder is copied or moved and the copy stops partway, or when another program, such as a cleanup tool or cloud storage, removes files from it. If you copied or moved the backup, copy the whole folder again from where it came from and open the new copy. Otherwise, make a new backup.",
  },
  {
    id: 'whatsapp-chats-not-in-backup',
    title: "WhatsApp's chats aren't in the backup",
    area: 'data',
    seen: ["WhatsApp's chats aren't in this backup", 'No WhatsApp chats in this backup'],
    // With WhatsApp's own end-to-end encrypted chat backup on, WhatsApp keeps its chats out of the
    // iPhone's backup and only in iCloud (WhatsApp-Chat-Exporter issue #84). Up to 0.17.0 the app just
    // showed no WhatsApp section; later versions say so (python/whatsapp.py). People ask for their
    // "encrypted WhatsApp". The diagnostics' "encrypted" (the backup's own) and method names such as
    // list_whatsapp_chats never match: they're on different lines, and \b skips "_whatsapp".
    // "Encrypted" counts only next to WhatsApp, its chats or its backup ("encrypted WhatsApp chats",
    // "WhatsApp's backup is encrypted"), not anywhere on the line: an encrypted iPhone backup
    // mentioned beside WhatsApp is the backup's own password. "Missing" and "not showing" count only
    // for WhatsApp or its chats, not its photos, videos or documents.
    match: new RegExp([
      // WhatsApp's end-to-end encrypted backup, in either order.
      String.raw`(?:end[- ]to[- ]end|\be2ee?\b)[^\n]*${WHATSAPP}`,
      String.raw`${WHATSAPP}[^\n]*(?:end[- ]to[- ]end|\be2ee?\b)`,
      // "encrypted WhatsApp", "encrypted my WhatsApp chats", but not "encrypted backup ... WhatsApp".
      String.raw`\bencrypt\w*${SPACE}(?:(?!(?:backups?|iphones?|itunes|finder|phones?|devices?|local|computers?)\b)\w+${SPACE}){0,2}${WHATSAPP}`,
      // "WhatsApp encrypted backup", "WhatsApp's chats are encrypted".
      String.raw`${WHATSAPP}(?:['’]s)?${SPACE}(?:(?:own|chats?|messages?|backups?|history|data|is|are|was|were|now|still|all)${SPACE}){0,3}encrypt`,
      // WhatsApp, or its chats, missing or not showing: no media word on the way, nor just before it.
      String.raw`(?<!\b${WHATSAPP_MEDIA}${SPACE}(?:in|from|on|of)${SPACE}(?:(?:the|my|a)${SPACE})?)${WHATSAPP}(?:(?!\b${WHATSAPP_MEDIA}\b)[^\n])*?(?:\bmissing\b|\bnot (?:there|showing|shown|appearing)\b|\b(?:isn|aren|doesn|don)['’]?t (?:there|show|appear))`,
      String.raw`${WHATSAPP}(?:['’]s)? chats (?:aren['’]?t|are not) in\b`,
      String.raw`\bno whats ?app?\b(?!${SPACE}${WHATSAPP_MEDIA}\b)`,
    ].join('|'), 'i'),
    text: "OpenExtract reads WhatsApp from encrypted backups as well as ordinary ones: it asks for the backup's password when you open it, and the chats are under WhatsApp. If there's no WhatsApp section, or it says WhatsApp's chats aren't in this backup, WhatsApp's own end-to-end encrypted backup is usually why. With it turned on, WhatsApp keeps its chats only in its iCloud backup, which only WhatsApp can open, and leaves them out of the iPhone's backup. To read them in OpenExtract, turn it off in WhatsApp (Settings > Chats > Chat Backup), then back up the iPhone again.",
  },
  {
    id: 'deleted-whatsapp-messages',
    title: 'Deleted WhatsApp messages',
    area: 'data',
    seen: ['Recover deleted messages', 'This message was deleted'],
    // Recover deleted (python/message_recovery.py) reads Messages' sms.db only. In WhatsApp's store a
    // message deleted for everyone keeps only a row saying so, and one deleted for me leaves no row
    // (ios-backup-core extractors/whatsapp.py), so there's no text to recover.
    match: /\bdelet[^\n]*\bwhats ?app?|\bwhats ?app?[^\n]*\bdelet/i,
    text: "Recover deleted messages looks for deleted iMessages and texts only. WhatsApp doesn't keep the messages you delete, so there's nothing for OpenExtract to find: one deleted for everyone shows in the WhatsApp section as \"This message was deleted\", and one deleted just for you leaves nothing behind. A backup made before the message was deleted still has it, so open that backup in OpenExtract if you have one.",
  },
  {
    id: 'whatsapp-files-not-in-backup',
    title: "WhatsApp photos, videos or documents aren't in the backup",
    area: 'data',
    seen: ['Photo not in this backup', 'Document not in this backup', 'Voice message not in this backup', "of these aren't in this backup"],
    // A backup has a WhatsApp file only if it was on the iPhone: WhatsApp shows a preview of one it
    // hasn't downloaded. The app labels each one "… not in this backup" (python/whatsapp.py,
    // src/lib/whatsapp.ts) and the Media view says how to get it (src/lib/chatMedia.ts). WhatsApp
    // can't always download an old file, and never one deleted in its Manage storage ("You won't be
    // able to redownload it from the chat it was in", faq.whatsapp.com/5503646096388294). Before
    // 0.25.0 the app also missed files WhatsApp keeps in its other folders (fixed then). WhatsApp and
    // one of its media words on one line, with the file missing or not showing; the chats themselves
    // missing are whatsapp-chats-not-in-backup.
    match: new RegExp([
      // "WhatsApp photos are missing", "videos in the WhatsApp group aren't in the backup",
      // "documents are missing in WhatsApp".
      String.raw`${WHATSAPP}[^\n]*?\b${WHATSAPP_MEDIA}\b[^\n]*?${NOT_THERE}`,
      String.raw`\b${WHATSAPP_MEDIA}\b[^\n]*?${WHATSAPP}[^\n]*?${NOT_THERE}`,
      String.raw`\b${WHATSAPP_MEDIA}\b[^\n]*?${NOT_THERE}[^\n]{0,40}?${WHATSAPP}`,
      // "can't find my old WhatsApp documents", "unable to open the videos from WhatsApp".
      String.raw`\b(?:can['’]?t|cannot|could ?n['’]?t|unable to|not able to) (?:find|see|get|open|download|access)\b[^\n]{0,40}?(?:${WHATSAPP}[^\n]{0,30}?\b${WHATSAPP_MEDIA}\b|\b${WHATSAPP_MEDIA}\b[^\n]{0,30}?${WHATSAPP})`,
    ].join('|'), 'i'),
    text: "A backup has a WhatsApp photo, video, voice message or document only if it was on the iPhone when the backup was made. WhatsApp shows a preview of a file it hasn't downloaded, so that file isn't in the backup and OpenExtract says \"not in this backup\" in its place. To get one into a backup, open the chat in WhatsApp on the iPhone and tap the file to download it, then back up the iPhone again. WhatsApp can't always download an older file, and never one that was deleted in WhatsApp to free up space: then ask whoever sent it to send it again. If you use OpenExtract 0.24.0 or earlier, install the latest version first: later versions find WhatsApp files that earlier ones missed.",
  },
  {
    id: 'pictures-only-in-icloud',
    title: "Older photos and videos aren't in the backup",
    area: 'data',
    seen: ["only in iCloud, so this backup doesn't have them", 'Photo not in this backup', 'Video not in this backup'],
    // A library original is in a backup exactly when it was on the iPhone (measured on public iOS
    // 15–17 backups); with Optimize iPhone Storage the rest are only in iCloud, and Shared Albums
    // never are (src/lib/photoCounts.ts). Messages in iCloud keeps only recently opened messages on
    // the iPhone (Apple's iCloud guide), and their pictures with them (OE-274). Saves up to 0.18.0
    // overwrote photos with the same name (OE-131), hence that sentence. Only on a line without
    // WhatsApp: its photos and documents are another problem.
    match: new RegExp(String.raw`^${PERSONS_LINE}(?:${[
      // "some photos are missing", "videos aren't in the backup", "pictures not showing".
      String.raw`\b${MEDIA}\b[^\n]{0,60}?(?:\bmissing\b|\bnot (?:all )?(?:there|showing|shown|appearing|in (?:the|this|my) backup)\b|\b(?:isn|aren|doesn|don|weren|wasn)['’]?t (?:there|show|appear|in (?:the|this|my) backup))`,
      // "missing photos", "not all my photos", "can't find my old videos".
      String.raw`\b(?:missing|not all)(?: of)?(?: (?:my|the|some|our))?(?: old(?:er)?)? ${MEDIA}\b`,
      String.raw`\b(?:can['’]?t|cannot|could ?n['’]?t|unable to|not able to) (?:find|see|get|access|download)(?: (?:all|any|my|the|some|of|old|older)){0,3} ${MEDIA}\b`,
      // "only the recent photos", "pictures only from recent dates", "it only shows pictures from
      // the last month", "how do I get the older photos".
      String.raw`\bonly (?:the )?(?:recent|newer|latest|last few) ${MEDIA}\b`,
      String.raw`\bonly (?:shows?|has|have|see|get|download|save|open)(?: me)? (?:the |my )?${MEDIA}\b[^\n]{0,40}?\b(?:recent|newer|latest|last|past)\b`,
      String.raw`\b(?:get|find|download|see|recover) (?:the |my |any )?older ${MEDIA}\b`,
      String.raw`\b${MEDIA}\b[^\n]{0,80}?\bonly (?:from |for |since )?(?:recent|the last|the past|this year|newer)`,
      // People who know iCloud is involved, and the app's own words pasted in.
      // Not iCloud Drive, iCloud storage or an iCloud backup: those are other questions.
      String.raw`\bicloud photos?\b|\boptimi[sz]e (?:iphone |my )?storage\b`,
      String.raw`\b(?:because of|due to|in|on|from) icloud\b(?! drive| storage| backups?)[^\n]{0,60}?\b${MEDIA}\b`,
      String.raw`\b${MEDIA}\b[^\n]{0,60}?\b(?:in|on|from) icloud\b(?! drive| storage| backups?)`,
      String.raw`\bonly in icloud\b|\b(?:photo|video)s? not in this backup\b`,
    ].join('|')})`, 'im'),
    text: "A backup has a photo or video only if its full-size file was on the iPhone when the backup was made. With iCloud Photos and Optimize iPhone Storage turned on, the iPhone keeps small previews of older photos and videos and leaves the originals in iCloud, so the backup doesn't have them; OpenExtract says how many are only in iCloud. To get them into a backup, set the iPhone to keep the originals: Settings > your name > iCloud > Photos, then Download and Keep Originals (on iOS 27 it's under iPhone Storage there). It needs room on the iPhone for all of them. Wait for them to download, then back up again. Or download them from iCloud.com. Pictures in Messages can be kept only in iCloud too, when Messages in iCloud is on: tap one in the conversation on the iPhone to download it, then back up again. Photos in Shared Albums are never in a backup. If you saved photos with OpenExtract 0.18.0 or earlier, photos with the same name could replace each other: install the latest version and save them again.",
  },
  {
    id: 'heic-photos-wont-open',
    title: "Saved HEIC photos won't open",
    area: 'data',
    // Original files are saved byte for byte as the iPhone stored them (python/photos.py), and the app
    // shows HEIC with its own libheif, so a photo that shows in OpenExtract is a good file. Other
    // apps may have no HEIC support, or too old a libheif for newer iPhones' files (OE-289, Linux).
    match: /\bhei[cf]\b[^\n]{0,80}?(?:\b(?:won['’]?t|can['’]?t|cannot|can not|couldn['’]?t|doesn['’]?t|don['’]?t|aren['’]?t able to|not able to|unable to|fails? to)(?: be)? open|\bnot open(?:ing)?\b|\bopen(?:s|ing)? (?:as )?(?:black|blank|grey|gray)\b|\bcorrupt)|\b(?:can['’]?t|cannot|won['’]?t|unable to) open\b[^\n]{0,60}?\bhei[cf]\b/i,
    text: "Photos from recent iPhones are HEIC files. If a photo shows in OpenExtract but not in another app, the file is fine: that app can't open HEIC, or can't open the kind newer iPhones make. The easiest answer is to save the photos again as JPEGs, which open on any computer: click Save on Photos, or beside Photos & videos in Save to computer, and pick JPEG photos. If you don't see that choice, install the latest version first. Pictures saved from a chat's Media are always the files that were sent. To open the HEIC files themselves, a Mac needs nothing extra. On Windows, install both HEIF Image Extensions (free) and HEVC Video Extensions ($0.99) from the Microsoft Store; the first isn't enough for iPhone photos. On Linux, install or update your distribution's HEIF support (libheif, plus the HEIF plugin for your image viewer, such as heif-gdk-pixbuf for GNOME's), or open them in a recent GIMP.",
  },
  {
    id: 'hidden-photos',
    title: 'Hidden photos and videos',
    area: 'data',
    seen: ['Hidden', 'hidden too'],
    // From 0.16.0 Photos lists hidden photos under Hidden in its sidebar, and All Photos and Favorites
    // leave them out, as the iPhone's Library does (#215; ios-backup-core extractors/photos.py). Save
    // all on Photos saves them too. Hidden photos are in a backup like any other, so iCloud-only
    // originals can be the reason too, which the text says, so that fix isn't shown beside this one.
    // "fotos" as some people write it. Only on a line without WhatsApp.
    match: new RegExp(String.raw`^${PERSONS_LINE}(?:\bhidden\b[^\n]{0,30}?\b(?:${MEDIA}|fotos?|album)\b|\b(?:${MEDIA}|fotos?)\b[^\n]{0,40}?\b(?:i |that i |which i )?hid(?:den)?\b)`, 'im'),
    hides: ['pictures-only-in-icloud'],
    text: "OpenExtract keeps hidden photos and videos where the iPhone does: out of All Photos and Favorites, in their own album. On Photos, click Hidden in the list of albums beside the photos to see them; the Save button then saves only those. With All Photos open, the button that ends in \"hidden too\" saves every photo and video, hidden ones included. If Hidden isn't there, install the latest version. Like any photo, a hidden one is in a backup only if its full-size file was on the iPhone when the backup was made: with iCloud Photos and Optimize iPhone Storage turned on, older ones can be only in iCloud. To get them into a backup, set the iPhone to Download and Keep Originals (Settings > your name > iCloud > Photos), wait for them to download, then back up again.",
  },
  {
    id: 'messages-start-later',
    title: 'Messages start later than expected',
    area: 'data',
    seen: ["This backup's messages start on"],
    // Keep Messages (30 days or 1 year) deletes older messages on the iPhone itself, and Messages in
    // iCloud keeps only recently opened ones there, so a backup can start well after the first
    // message (src/components/year/YearView.tsx says when they start). Settings moved under Apps in
    // iOS 18. Only on a line without WhatsApp, which keeps its own chats.
    match: new RegExp(String.raw`^${PERSONS_LINE}(?:${[
      // "my texts only go back a year", "the chat only from June 8", "the thread only starts in 2025".
      String.raw`\b(?:messages|texts|imessages|sms|chats?|conversations?|threads?)\b[^\n]{0,60}?\bonly (?:go(?:es)? back|start(?:s|ing)?|begin(?:s|ning)?|back to|(?:the )?(?:last|past) (?:year|\d+ days|month)|(?:from|since) (?:${MONTH}|20\d\d|last year|a year ago)\b)`,
      // "I only see messages from March", "it only has texts since 2025".
      String.raw`\bonly (?:see|get|have|got|shows?|has) (?:the )?(?:messages|texts|imessages|chats?) (?:from|since) (?:${MONTH}|20\d\d|last year|a year ago)\b`,
      // "older messages are missing", "messages before 2024 are gone".
      String.raw`\b(?:older|old|earlier) (?:messages|texts|imessages|chats?|conversations?)\b[^\n]{0,40}?(?:\bmissing\b|\bgone\b|\bnot (?:there|showing|in)\b|\b(?:aren|don|weren)['’]?t (?:there|show|in))`,
      String.raw`\b(?:messages|texts|imessages)\b (?:from |before )(?:${MONTH} )?20\d\d\b[^\n]{0,30}?(?:\bmissing\b|\bgone\b|\bnot (?:there|showing)\b|\b(?:aren|don|weren)['’]?t (?:there|show))`,
      String.raw`\bkeep messages\b`,
    ].join('|')})`, 'im'),
    text: "A backup has only the messages that were on the iPhone when it was made. If they start a year or 30 days back, the iPhone is probably set to delete older ones: look in Settings > Apps > Messages > Keep Messages (Settings > Messages before iOS 18). Messages it has already deleted aren't in later backups, but an older backup may still have them, so open that one if you have it. With Messages in iCloud turned on, the iPhone keeps only the messages you've opened recently and leaves the rest in iCloud, and a new or reset iPhone downloads older ones gradually. Open the conversation on the iPhone and scroll back to the oldest messages you need, leave the iPhone charging on Wi-Fi for a while, then back up again.",
  },
  {
    id: 'voicemails-differ-from-iphone',
    title: "Voicemails don't match the iPhone",
    area: 'data',
    seen: ['Voicemails the iPhone put in Spam.', 'Voicemails deleted on the iPhone that are still in this backup.'],
    // 0.17.0 split voicemails into the Phone app's Voicemail, Spam and Deleted lists and read each
    // line's own store (OE-79, OE-85, OE-135). The newest ones missing is most often an older
    // backup opened (OE-291), which the Voicemail screen now dates. Some iPhones list voicemails that no backup holds
    // (OE-79); where they're kept isn't known, so the text doesn't say. Not "voice memos".
    match: new RegExp(String.raw`^${PERSONS_LINE}(?:\bvoice ?mails?\b[^\n]*?(?:\bmissing\b|\bnot (?:all|there|showing|shown|listed|on (?:my|the) (?:iphone|phone))\b|\bonly (?:\d+|one|two|three|some|a few|(?:about |around )?half|part)\b|\bdon['’]?t match\b|\bdifferent\b|\bnot (?:these|the same)\b|\b(?:isn|aren|doesn|don|weren|wasn)['’]?t (?:there|show|appear|in)|\bmore (?:on|in) (?:my|the) (?:iphone|phone)\b)|\b(?:missing|not all|only (?:\d+|one|some|(?:about |around )?half)(?: of)?(?: my)?(?: \w+)?|half of)[^\n]{0,20}?\bvoice ?mails?\b|\b(?:most recent|recent|newest|latest|newer|new) voice ?mails?\b[^\n]*?\b(?:missing|not|no|aren['’]?t|isn['’]?t|don['’]?t|can['’]?t)\b)`, 'im'),
    text: "OpenExtract 0.17.0 and later show voicemails in the same three lists as the Phone app: Voicemail, Spam and Deleted. Earlier versions mixed deleted voicemails in with the rest and could leave some out, so install the latest version first. A backup has only what was on the iPhone when it was made, so a voicemail that came in later needs a new backup. Some iPhones also show voicemails in the Phone app that they don't put in a backup at all. To keep one of those, save it from the iPhone itself: open it in the Phone app, tap Share, then Save to Files, and choose On My iPhone rather than iCloud Drive. Back up the iPhone again, and OpenExtract 0.27.5 or later shows it in the new backup's Files section. You can also send it to yourself from Share.",
  },
  {
    id: 'other-chat-apps',
    title: 'Messenger, Instagram, Telegram and other chat apps',
    area: 'data',
    // OpenExtract reads Messages (sms.db) and WhatsApp only (OE-235 asked about Messenger). "Signal"
    // only as the app, not a USB or phone signal.
    // Instagram only for its messages: its password or photos are another question.
    match: /\b(?:messenger|telegram|snapchat|viber|wechat|signal (?:app|messages?|chats?|conversations?))\b|\b(?:instagram|insta)\b[^\n]{0,40}?\b(?:messages?|chats?|conversations?|dms?)\b|\b(?:messages?|chats?|conversations?|dms?) (?:on|from|in) (?:instagram|insta)\b/i,
    text: "OpenExtract reads Messages (iMessages and texts) and WhatsApp. It doesn't read Facebook Messenger, Instagram, Snapchat, Telegram, Signal or other chat apps. Some of those keep your chats on their own servers rather than on the iPhone, and some leave them out of the iPhone's backup, so a backup often doesn't have them anyway. To keep those chats, use the app's own download or export, where it has one.",
  },
  {
    id: 'put-back-on-iphone',
    title: 'Putting what you saved back on an iPhone',
    area: 'data',
    // OpenExtract never writes to a backup or an iPhone (OE-84 hoped to put a few things back).
    match: /\b(?:put|move|copy|transfer|send|import|load|bring|get) (?:\w+ ){0,4}?back (?:on|onto|to|into) (?:my |the |a |an |another )?(?:new )?(?:iphone|phone|device)\b|\brestor\w* (?:only |just |selected |some |part of |individual )[^\n]{0,30}?\b(?:to|on|onto) (?:my |the |a )?(?:new )?(?:iphone|phone)\b|\bselective(?:ly)? restor/i,
    text: "OpenExtract only reads backups: it never changes them or an iPhone, so it can't put anything back. Finder on a Mac, or Apple Devices or iTunes on Windows, can restore a whole backup to an iPhone, which replaces everything on the iPhone with what's in the backup; none of them can restore just part of one. Some things you've saved can be added back on their own: contacts saved as vCard can be imported at iCloud.com in Contacts, or in the Contacts app on a Mac, and photos and videos can be uploaded at iCloud.com in Photos, or added to the Photos app on a Mac with iCloud Photos on. Messages can't be put back into the Messages app except by restoring a whole backup.",
  },
  {
    id: 'contacts-vcf-first-card-only',
    title: 'Only one contact came out of my saved contacts',
    area: 'data',
    seen: ['Contact cards', 'Save contacts'],
    // A contacts save is one Contacts.vcf with every card in it, or every card the top search box
    // leaves showing (src/components/explore/ContactExplorer.tsx, contactsToVcard in
    // src/lib/saveData.ts). Some programs that open a .vcf with many cards add only the first, so
    // "only one contact" came out though the file has them all. Only on a line about a vCard, or
    // about contacts being saved, exported or imported, and only when what "only" counts is a contact,
    // card or vCard (or "one", or a verb like "came through"). Lines about Messages, chats or one
    // card showing in the Address book are other problems ("saved messages only from one contact").
    match: new RegExp(String.raw`^(?=[^\n]*(?:\bv ?cards?\b|\bvcf\b|\bcontact cards?\b|\b(?:contacts?|address(?:es)?)\b[^\n]*\b(?:sav|export|import|outlook)|\b(?:sav|export|import|outlook)\w*\b[^\n]*\b(?:contacts?|address(?:es)?)\b))(?=[^\n]*\b(?:v ?cards?|vcf)\b|(?![^\n]*\b(?:messages?|chats?|conversations?|texts?|whatsapp)\b))[^\n]*(?<!\b(?:for|from|with|to|by) )\bonly\b(?: (?:has|had|got|gets|imported|imports|exported|exports|saved|saves|added|adds|came|contains|contained|includes|included|kept|keeps|opened|opens|took|takes))? (?:one|1|a single|the first)(?: of(?: my| the| all)?(?: [\d,]+)?)?(?: (?:contacts?|cards?|v ?cards?|address(?:es)?|entr(?:y|ies)|names?|persons?|people|one)\b| (?:was|were|came|got|is|went|made|showed|appeared|imported|exported|saved|added|in)\b|[.,!?]|$)`, 'im'),
    text: "A contacts save puts every card in one file, Contacts.vcf. Some programs, Outlook on Windows among them, add only the first card when you open a file that has many, so it looks as if only one was saved. To add them all, import the file at icloud.com/contacts or contacts.google.com, or open it in the Contacts app on a Mac. To save fewer cards, click the circle on each one you want, or type in the search box at the top first: the Save button then says how many it saves.",
  },
];

module.exports = { KNOWN_FIXES };
