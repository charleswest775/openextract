export {};

import type { AppStateData, RecentSession } from './lib/appState';

declare global {
  interface Window {
    openextract: {
      call: (method: string, params?: any) => Promise<{ success: boolean; data?: any; error?: string }>;
      /**
       * Save an engine export as PDF; same params as the method's own save minus format.
       * `count` is the engine's count of records (notes, calls, page visits) when it gives one;
       * `media` how many of a person's photos and files it copied or couldn't, `errors` the parts
       * it couldn't read.
       */
      exportPdf: (
        method: 'export_conversation' | 'export_conversations' | 'export_whatsapp_chat' | 'export_whatsapp_chats'
          | 'export_person' | 'export_notes' | 'export_calls' | 'export_browser_history' | 'export_recovered_messages',
        params: any,
      ) => Promise<{ success: boolean; data?: import('./lib/ipc').PdfExportResult; error?: string }>;
      /** Print a page the window built (the Timeline) to `<outputDir>/<baseName>.pdf`, never overwriting a file. */
      exportHtmlPdf: (html: string, outputDir: string, baseName: string) => Promise<{ success: boolean; data?: { file: string }; error?: string }>;
      selectFolder: () => Promise<string | null>;
      saveFolder: (options?: { title?: string; startIn?: string }) => Promise<string | null>;
      /** "OneDrive", "iCloud Drive", "Dropbox", … when the folder is in one, else null (electron/syncedFolder.ts). */
      syncedFolder: (folder: string) => Promise<string | null>;
      /** Where a backup goes and the room there; without a folder, the one Back up my iPhone starts on (electron/backupPlace.ts). */
      backupPlace: (folder?: string) => Promise<import('./lib/backupSetup').BackupPlace>;
      saveFile: (options: { title?: string; defaultPath?: string; filters?: { name: string; extensions: string[] }[] }) => Promise<string | null>;
      writeFile: (filePath: string, content: string) => Promise<void>;
      /** Never replaces a file: resolves to the path written, "<baseName> (2).<extension>" if the name was taken. */
      writeNewFile: (folder: string, baseName: string, extension: string, content: string) => Promise<string>;
      /** Save everything's folder, the page in it to start from, and its line in the activity log (electron/everything.ts). */
      everything: {
        /** A new folder in `parent`, "<name> (2)" if the name was taken; resolves to its path. */
        folder: (parent: string, name: string) => Promise<string>;
        /** "Start here.html" in a folder made by `folder`, replacing the one there. */
        page: (folder: string, html: string) => Promise<string>;
        done: (counts: { ok: boolean; ms: number; selected: number; saved: number; failed: number }) => void;
      };
      openExternal: (url: string) => void;
      openPath: (filePath: string) => Promise<string>;
      /** Reveal a file or folder in Finder / Explorer. */
      showInFolder: (filePath: string) => Promise<void>;
      /** Show what a save wrote: a file picked out in its folder, or a folder opened (electron/showSaved.ts). */
      showSaved: (path: string) => Promise<void>;
      /**
       * Move one of backup.list_older's backups to the Trash (Recycle Bin on Windows), after the
       * engine's checks and the main process's own question. Never deletes.
       */
      trashOlderBackup: (udid: string, backupDir: string) => Promise<
        { status: 'moved' } | { status: 'cancelled' } | { status: 'refused' | 'failed'; message: string }
      >;
      /**
       * Move any backup on the home screen's list to the Trash (the Recycle Bin on Windows),
       * after the engine's checks and the main process's own question, which says first when
       * it may be the only copy. Never deletes.
       */
      trashBackup: (backupDir: string) => Promise<
        { status: 'moved' } | { status: 'cancelled' } | { status: 'refused' | 'failed'; message: string }
      >;
      /**
       * A poster frame (JPEG data: URL, at most `size` px on its longer side) for a video the
       * engine copied out with as_file. Null on Linux, for any other path, or when it can't be drawn.
       */
      mediaThumbnail: (filePath: string, size?: number) => Promise<string | null>;
      platform: 'darwin' | 'win32' | 'linux' | string;
      /**
       * Shows or hides the Mac's close, minimise and zoom buttons, which sit inside the window's
       * content there. Hidden while a photo or video viewer is open, so the red one isn't taken
       * for the viewer's Close. Does nothing on Windows and Linux, whose buttons are outside it.
       */
      showWindowButtons?: (visible: boolean) => void;
      textSize: {
        get: () => Promise<TextSize>;
        set: (size: TextSize) => Promise<void>;
      };
      relaunch: () => Promise<void>;
      /** Subscribe to JSON-RPC notifications from the Python sidecar (e.g. backup.progress). Returns a cleanup function. */
      onNotification: (callback: (notification: { method: string; params: Record<string, any> }) => void) => () => void;
      getVersion: () => Promise<string>;
      /**
       * The conversations of backup `udid` whose reading ran out of time with this version, by
       * chat_id: the background read leaves them out (electron/slowReads.ts, OE-354).
       */
      slowReads: (udid: string) => Promise<{ message: number[]; whatsapp: number[] }>;
      updates: {
        getState: () => Promise<UpdatesState>;
        setAutoCheck: (enabled: boolean) => Promise<void>;
        /** "Not now": leave the setting unanswered and ask again after a save a week or more from now. */
        askLater: () => Promise<void>;
        check: () => Promise<void>;
        download: () => Promise<void>;
        install: () => Promise<void>;
        /** Subscribe to update status changes. Returns a cleanup function. */
        onStatus: (callback: (status: UpdateStatus) => void) => () => void;
        /** The "check automatically?" question was answered, on its card or in Settings: read getState
         *  again. Returns a cleanup function. */
        onChanged: (callback: () => void) => () => void;
      };
      /** App state persistence */
      getAppState: () => Promise<AppStateData>;
      setFirstLaunchCompleted: () => Promise<void>;
      /** `movedFrom`: the folder this same backup was in before, when it was found somewhere else. */
      addSession: (session: RecentSession, movedFrom?: string) => Promise<void>;
      /** Takes one backup off the list: that iPhone's in `backupDir`. */
      removeSession: (id: string, backupDir?: string) => Promise<void>;
      /** Nicknames for iPhones, by ID, kept on this computer; src/lib/nicknames.ts reads and sets them. */
      nicknames: {
        get: () => Promise<Record<string, string>>;
        /** An empty name takes it off. Returns them all. */
        set: (udid: string, name: string) => Promise<Record<string, string>>;
      };
      getRecentSessions: () => Promise<RecentSession[]>;
      /** `area` (e.g. 'calls') labels the follow-up "did it come out right?" card. */
      incrementExportCount: (area?: string) => Promise<number>;
      /** Shows the "Pay it forward" card after an export; `intro` the first time. Returns a cleanup function. */
      onSharePrompt: (callback: (area?: string, intro?: boolean) => void) => () => void;
      /** The "Pay it forward" ask. Kept on this computer; the app never sees payments. */
      support: {
        /** `paid`: the person said they paid. `thanksSent`: a thank-you went out from this computer.
         *  `snoozed`: an ask was already shown or dismissed in this run (the price step or the card). */
        status: () => Promise<{ paid: boolean; thanksSent: boolean; snoozed: boolean }>;
        /** An ask was dismissed (the card's × or Say thanks) or the Save window's price step was shown: no more asks until the app is opened again. */
        snooze: () => Promise<void>;
        /** "I've paid" / "Already paid? Stop asking": no more asks after exports, ever. */
        markPaid: () => Promise<void>;
        /** Whether the share card may show now: at most once a month, and a yes counts as showing it.
         *  `shown`: the share buttons just showed on the thank-you screen, so the month starts again. */
        offerShare: (shown?: boolean) => Promise<boolean>;
        /** After a save that brought no other card (the ask is over, and the export check came already
         *  or is turned off): the share card may come, if offerShare agrees. Returns a cleanup function. */
        onOfferShare: (callback: () => void) => () => void;
        /** "Don't show this again" on the share card. */
        optOutOfShareCard: () => Promise<void>;
        /** "Using it for paid work?": what the person answered. Kept on this computer. */
        answerBusiness: (answer: 'work' | 'personal') => Promise<void>;
      };
      /** "Using it for paid work?" after saving from many different iPhones (`devices` in the past year). Shows once. Returns a cleanup function. */
      onBusinessCard: (callback: (devices: number) => void) => () => void;
      feedback: {
        /** Scrubbed facts for the feedback form (no backup content, paths or names). */
        getDiagnostics: (reportedError?: string) => Promise<FeedbackDiagnostics>;
        /** Sends the report to openextract.app. Only ever called from the form's Send button. */
        send: (input: FeedbackSendInput) => Promise<FeedbackSendResult>;
        /** The email typed last time, kept on this computer to fill in the form. */
        savedEmail: () => Promise<string>;
        /** Reports found to be fixed that the user hasn't been told about yet. */
        fixedReports: () => Promise<FixedReport[]>;
        markAnnounced: (reference: string) => Promise<void>;
        /** A follow-up check found a fix. Returns a cleanup function. */
        onFixed: (callback: () => void) => () => void;
        /** 'app', 'window' or 'engine' if OpenExtract closed unexpectedly the time before (this version), else null. */
        lastTimeCrashed: () => Promise<'app' | 'window' | 'engine' | null>;
        /** Notes an error in the window for a later report. Nothing is sent. */
        windowError: (message: string) => void;
        optOutOfExportCheck: () => Promise<void>;
        /**
         * Shown at most once per run after an export. `offerAsk` says whether
         * "Looks right" leads to the "Pay it forward" card (if not, it only closes).
         * Returns a cleanup function.
         */
        onExportCheck: (callback: (area?: string, offerAsk?: boolean) => void) => () => void;
      };
      /** The activity log: actions and counts only, kept on this computer (electron/activityLog.ts). */
      activity: {
        /** The screen now showing, and the list tab opened on it (Voicemail's Deleted). */
        screen: (screen: ActivityScreen, list?: ActivityList) => void;
        get: () => Promise<ActivityState>;
        /** Turning it off also clears it. */
        setEnabled: (on: boolean) => Promise<void>;
        clear: () => Promise<void>;
      };
      /** Copy text to the system clipboard. */
      copyText: (text: string) => Promise<void>;
      /**
       * Ask AI (electron/askAi.ts), only in builds made with OPENEXTRACT_AI_INDEX_URL. In every
       * other build state() is { enabled: false } and the rest answer that it's off.
       */
      askAi: {
        state: () => Promise<import('./lib/askAi').AskAiState>;
        /** The add-on's `--status`: free questions left, or whose key it has. */
        status: () => Promise<{ ok: true; status: import('./lib/askAi').AddonStatus } | { ok: false; error: string }>;
        /** Downloads the add-on, checks it and unpacks it. Progress comes through onProgress. */
        install: () => Promise<import('./lib/askAi').AskAiResult>;
        /** Installs if needed, then opens the add-on in Claude (desktop), which asks to install it. */
        connectClaude: () => Promise<import('./lib/askAi').AskAiResult>;
        /** Only after the person's OK: installs if needed, then adds the entry to ChatGPT's settings file. */
        connectChatGpt: (consent: boolean) => Promise<import('./lib/askAi').AskAiResult>;
        /** "Don't show this again" (true), or Settings turning it back on (false). */
        setHidden: (hidden: boolean) => Promise<void>;
        /** The "New" note on Home has done its job. */
        noteSeen: () => Promise<void>;
        /** Opens System Settings at Full Disk Access (macOS). Main opens only that fixed address. */
        openFullDiskAccess: () => Promise<import('./lib/askAi').AskAiResult>;
        onProgress: (callback: (progress: import('./lib/askAi').InstallProgress) => void) => () => void;
      };
      /** Ask about the open backup (builds that carry the ask server). */
      ask?: import('./lib/ask').AskApi;
    };
  }
}

export type TextSize = 'default' | 'large' | 'larger';

// ─── Feedback types (mirror electron/feedback.ts) ────────────────────────────

export interface FeedbackDiagnostics {
  appVersion: string;
  os: string;
  environment?: {
    memoryGB?: number; freeGBBackupDrive?: number; freeGBAppDrive?: number; backupLocation?: string;
  };
  slowCalls?: { method: string; ms: number; count: number; area?: string }[];
  backup: {
    model?: string; iosVersion?: string; encrypted?: boolean; sizeGB?: number | null; unfinished?: boolean;
    missingFiles?: number;
    /** How the backup keeps voicemail, counts only (electron/feedback.ts VoicemailFacts). */
    voicemail?: {
      lists: { voicemail: number; spam: number; deleted: number };
      noRecording: { voicemail: number; spam: number; deleted: number };
      recordings: number; stores: number; unlistedStores: number; deletedTable: number;
      recordingOnly: number; recordingOnlyNamed: number;
      otherFiles: Record<string, number>;
    };
  } | null;
  loaded: string[];
  failed: string[];
  /** loaded/failed as the parts of the app people see ("Photos"), each once. */
  loadedAreas?: string[];
  failedAreas?: string[];
  recentErrors: { at: string; method: string; message: string; count: number; area?: string }[];
  logExcerpt: string;
  reportedError?: string;
}

// ─── Activity log (mirror electron/activityLog.ts) ───────────────────────────

export type ActivityScreen =
  | 'backups' | 'create_backup'
  | 'home' | 'dashboard' | 'people' | 'timeline' | 'year' | 'messages' | 'whatsapp' | 'photos' | 'contacts' | 'calls'
  | 'notes' | 'voicemail' | 'podcasts' | 'voice_memos' | 'calendar' | 'files' | 'browser_history' | 'record_recovery' | 'export';

/** Voicemail's list tabs (electron/activityLog.ts LISTS). */
export type ActivityList = 'voicemail' | 'spam' | 'deleted';

/** One entry of the activity log, as a sentence (electron/activityLog.ts ActivityItem). */
export interface ActivityItem {
  t: number;
  text: string;
  /** Something went wrong here. */
  trouble?: boolean;
}

/** The log added up for a thank-you: over how many days, and a line per kind of thing done. */
export interface ActivitySummary {
  days: number;
  lines: string[];
}

export interface ActivityState {
  enabled: boolean;
  keepDays: number;
  entries: number;
  /** Every entry (Settings). */
  all: ActivityItem[];
  /** The latest entries, for a report. */
  recent: ActivityItem[];
  /** Added up with no times, for a thank-you. */
  summary: ActivitySummary;
}

// ─── Feedback reports (mirror electron/feedbackReports.ts) ───────────────────

export interface FeedbackSendInput {
  kind: string;
  area: string;
  details: string;
  diagnostics: string;
  email?: string;
  token: string;
  /** Thank-yous only: OK to quote on openextract.app, without the sender's name. */
  quote?: boolean;
  /** Thank-yous only: what OpenExtract was used for, from the activity log, when the sender included it. */
  activity?: string;
  /** False for answers with nothing to fix ("Was Ask useful?"): the app doesn't check on them afterwards. */
  followUp?: boolean;
}

export interface KnownFix {
  id: string;
  title: string;
  text: string;
  url?: string;
}

export type FeedbackSendResult =
  | { ok: true; reference: string; knownFixes: KnownFix[] }
  | { ok: false; error: string };

export interface FixedReport {
  reference: string;
  summary: string;
  sentAt: string;
  fixedIn?: string;
  inThisVersion: boolean;
}

// ─── Auto-update types (mirror electron/updater.ts) ──────────────────────────

export type UpdateState =
  | 'idle'
  | 'checking'
  | 'available'
  | 'not-available'
  | 'downloading'
  | 'downloaded'
  | 'error';

export interface UpdateStatus {
  state: UpdateState;
  version?: string;
  percent?: number;
  error?: string;
  checkedAt?: string;
}

export interface UpdatesState {
  /** False in development and for installs that can't update themselves (e.g. an extracted AppImage). */
  supported: boolean;
  /** Running as a Flatpak, which Flathub keeps up to date. */
  flatpak?: boolean;
  /** null until the user has answered the "check automatically?" question. */
  autoCheck: boolean | null;
  /** "Not now" was picked on that question recently, so don't ask it yet. */
  askLater: boolean;
  currentVersion: string;
  releasesUrl: string;
  status: UpdateStatus;
}

// ─── Photo types ─────────────────────────────────────────────────────────────

export interface PhotoAsset {
  uuid: string;
  filename: string;
  file_hash: string;
  kind: 'photo' | 'video' | 'live_photo' | 'screenshot' | 'burst' | 'selfie' | 'portrait' | 'panorama' | 'unknown';
  date_created: string | null;
  date_modified: string | null;
  width: number;
  height: number;
  duration: number;        // seconds; 0 for photos
  favorite: boolean;
  hidden: boolean;
  has_adjustments: boolean;
  /** Edited on the iPhone, and listed as it looks there (`file_hash`, `filename`): what it was made from, when the backup has it. */
  original?: { file_hash: string; filename: string };
  /** Edited on the iPhone, but listed as it was taken: the backup hasn't got the edit. */
  edit_missing?: true;
  burst_uuid: string | null;
  latitude: number | null;
  longitude: number | null;
  album_ids: string[];
  // Only present on get_photo_metadata response
  album_names?: string[];
}

export interface PhotoAlbum {
  id: string;
  title: string;
  asset_count: number;
  kind: 'user' | 'smart' | 'shared';
}

export interface ExportOptions {
  include_videos: boolean;
  /** 'jpeg': HEIC photos made into JPEGs, everything else copied as it is. */
  format: 'original' | 'jpeg';
  jpeg_quality: number;          // 60–100
  folder_structure: 'flat' | 'by_date' | 'by_album';
  /** The name of the folder of its own it goes in (src/lib/photoFolder.ts); none by year and month. */
  folder?: string;
  /** Goes on by year and month instead where an earlier save put the library that way. */
  keep_months?: boolean;
  /** Saves of the whole library: each edited photo's original too, as "IMG_0042 (original).HEIC" beside it (a JPEG too when the rest are). */
  export_originals_if_edited: boolean;
  include_metadata_sidecar: boolean;
}

export interface FullPhotoResult {
  data: string;                  // base64
  mime_type: string;
  filename: string;
  converted?: boolean;
  error?: string;
}
