const { contextBridge, ipcRenderer } = require('electron');

// What a handler threw reaches the window as "Error invoking remote method 'fs:writeFile':
// Error: There isn't enough space…": keep only what the handler said, for the window to show.
const handlerSaid = (err: any) => {
  throw new Error(String(err?.message ?? err).replace(/^Error invoking remote method '[^']*': (?:[A-Za-z]*Error: )?/, ''));
};

contextBridge.exposeInMainWorld('openextract', {
  // Call Python sidecar methods
  call: (method: string, params?: any) =>
    ipcRenderer.invoke('sidecar:call', method, params || {}),

  // Save an engine export as PDF (printed by the main process from the engine's print-ready page)
  exportPdf: (
    method: 'export_conversation' | 'export_conversations' | 'export_whatsapp_chat' | 'export_whatsapp_chats'
      | 'export_person' | 'export_notes' | 'export_calls' | 'export_browser_history' | 'export_recovered_messages',
    params: any,
  ) => ipcRenderer.invoke('export:pdf', method, params),

  // Print a page the window built (the Timeline) to <outputDir>/<baseName>.pdf, never overwriting
  exportHtmlPdf: (html: string, outputDir: string, baseName: string) =>
    ipcRenderer.invoke('export:pdf-html', html, outputDir, baseName),

  // Native dialogs
  selectFolder: () => ipcRenderer.invoke('dialog:selectFolder'),
  saveFolder: (options?: { title?: string; startIn?: string }) => ipcRenderer.invoke('dialog:saveFolder', options),
  // "OneDrive", "iCloud Drive", … when a chosen folder is in one, else null
  syncedFolder: (folder: string) => ipcRenderer.invoke('folder:syncedService', folder),
  // The room where a backup would go; without a folder, the one Back up my iPhone starts on
  backupPlace: (folder?: string) => ipcRenderer.invoke('backup:place', folder),
  saveFile: (options: { title?: string; defaultPath?: string; filters?: { name: string; extensions: string[] }[] }) =>
    ipcRenderer.invoke('dialog:saveFile', options),
  writeFile: (filePath: string, content: string) =>
    ipcRenderer.invoke('fs:writeFile', filePath, content).catch(handlerSaid),
  // Save text as <folder>/<baseName>.<extension>, never overwriting; resolves to the path written
  writeNewFile: (folder: string, baseName: string, extension: string, content: string) =>
    ipcRenderer.invoke('fs:writeNewFile', folder, baseName, extension, content).catch(handlerSaid),

  // Save everything: its folder, the page in it to start from, and a line of counts for the activity log
  everything: {
    folder: (parent: string, name: string) => ipcRenderer.invoke('everything:folder', parent, name).catch(handlerSaid),
    page: (folder: string, html: string) => ipcRenderer.invoke('everything:page', folder, html).catch(handlerSaid),
    done: (counts: { ok: boolean; ms: number; selected: number; saved: number; failed: number }) =>
      ipcRenderer.send('everything:done', counts),
  },

  // Open URL in system browser
  openExternal: (url: string) => ipcRenderer.invoke('shell:openExternal', url),

  // Quit and reopen the app (e.g. after granting macOS Full Disk Access)
  relaunch: () => ipcRenderer.invoke('app:relaunch'),

  // Open a local file in the system default app (e.g. video player)
  openPath: (filePath: string) => ipcRenderer.invoke('shell:openPath', filePath),

  // Reveal a saved file or folder in Finder / Explorer
  showInFolder: (filePath: string) => ipcRenderer.invoke('shell:showItemInFolder', filePath),
  // Show what a save wrote: a file in its folder, or the folder itself, opened
  showSaved: (path: string) => ipcRenderer.invoke('shell:showSaved', path),

  // Ask to move an older backup to the Trash; the main process checks, asks and does it
  trashOlderBackup: (udid: string, backupDir: string) => ipcRenderer.invoke('backup:trashOlder', udid, backupDir),
  // Ask to move any backup on the home screen's list to the Trash; the main process checks, asks and does it
  trashBackup: (backupDir: string) => ipcRenderer.invoke('backup:trash', backupDir),

  // A video's poster frame from a copy the engine made: a data: URL, or null (Linux, or it can't be drawn)
  mediaThumbnail: (filePath: string, size?: number) => ipcRenderer.invoke('media:thumbnail', filePath, size),

  // 'darwin', 'win32' or 'linux', for platform-specific window chrome
  platform: process.platform,
  // Hide the Mac's window buttons while a photo viewer is open, so they aren't taken for its Close
  showWindowButtons: (visible: boolean) => ipcRenderer.send('window:buttons', visible),

  // Text size (Settings): scales the whole window, like the View menu's zoom
  textSize: {
    get: () => ipcRenderer.invoke('text-size:get'),
    set: (size: 'default' | 'large' | 'larger') => ipcRenderer.invoke('text-size:set', size),
  },

  // Subscribe to JSON-RPC notifications pushed by the Python sidecar.
  onNotification: (callback: (notification: any) => void) => {
    const listener = (_event: any, notification: any) => callback(notification);
    ipcRenderer.on('sidecar:notification', listener);
    return () => ipcRenderer.removeListener('sidecar:notification', listener);
  },

  // App version (the packaged one, not a hard-coded string)
  getVersion: () => ipcRenderer.invoke('app:get-version'),

  // Conversations of a backup whose reading ran out of time before, by kind ('message', 'whatsapp')
  slowReads: (udid: string) => ipcRenderer.invoke('slow-reads:get', udid),

  // Auto-update. Nothing is checked until the user allows it (setAutoCheck) or clicks Check.
  updates: {
    getState: () => ipcRenderer.invoke('updates:get-state'),
    setAutoCheck: (enabled: boolean) => ipcRenderer.invoke('updates:set-auto-check', enabled),
    askLater: () => ipcRenderer.invoke('updates:ask-later'),
    check: () => ipcRenderer.invoke('updates:check'),
    download: () => ipcRenderer.invoke('updates:download'),
    install: () => ipcRenderer.invoke('updates:install'),
    onStatus: (callback: (status: any) => void) => {
      const listener = (_event: any, status: any) => callback(status);
      ipcRenderer.on('updates:status', listener);
      return () => ipcRenderer.removeListener('updates:status', listener);
    },
    // The "check automatically?" question was answered, on its card or in Settings: read getState again.
    onChanged: (callback: () => void) => {
      const listener = () => callback();
      ipcRenderer.on('updates:changed', listener);
      return () => ipcRenderer.removeListener('updates:changed', listener);
    },
  },

  // App state persistence
  getAppState: () => ipcRenderer.invoke('get-app-state'),
  setFirstLaunchCompleted: () => ipcRenderer.invoke('set-first-launch-completed'),
  addSession: (session: any, movedFrom?: string) => ipcRenderer.invoke('add-session', session, movedFrom),
  removeSession: (id: string, backupDir?: string) => ipcRenderer.invoke('remove-session', id, backupDir),
  // Nicknames for iPhones, kept on this computer (electron/nicknames.ts)
  nicknames: {
    get: () => ipcRenderer.invoke('nicknames:get'),
    set: (udid: string, name: string) => ipcRenderer.invoke('nicknames:set', udid, name),
  },
  getRecentSessions: () => ipcRenderer.invoke('get-recent-sessions'),
  // `area` (e.g. 'calls') only labels the follow-up "did it come out right?" card.
  incrementExportCount: (area?: string) => ipcRenderer.invoke('increment-export-count', area),

  // "Pay it forward" card after an export (`intro` the first time). The main process decides when.
  onSharePrompt: (callback: (area?: string, intro?: boolean) => void) => {
    const listener = (_event: any, area?: string, intro?: boolean) => callback(area, intro);
    ipcRenderer.on('share-prompt:show', listener);
    return () => ipcRenderer.removeListener('share-prompt:show', listener);
  },

  // The "Pay it forward" ask. Remembered on this computer only; the app never sees payments.
  support: {
    status: () => ipcRenderer.invoke('support:status'),
    snooze: () => ipcRenderer.invoke('support:snooze'),
    markPaid: () => ipcRenderer.invoke('support:paid'),
    // May the share card show now? At most once a month. `shown`: the share buttons just showed elsewhere.
    offerShare: (shown?: boolean) => ipcRenderer.invoke('support:offer-share', shown),
    // A save that brought no other card: the share card may come, if offerShare agrees.
    onOfferShare: (callback: () => void) => {
      const listener = () => callback();
      ipcRenderer.on('share-card:offer', listener);
      return () => ipcRenderer.removeListener('share-card:offer', listener);
    },
    optOutOfShareCard: () => ipcRenderer.invoke('support:share-opt-out'),
    // "Using it for paid work?": 'work' or 'personal'.
    answerBusiness: (answer: 'work' | 'personal') => ipcRenderer.invoke('support:business-answer', answer),
  },

  // "Using it for paid work?" after a save from many different iPhones (`devices` in the past year). Once.
  onBusinessCard: (callback: (devices: number) => void) => {
    const listener = (_event: any, devices: number) => callback(devices);
    ipcRenderer.on('business-card:show', listener);
    return () => ipcRenderer.removeListener('business-card:show', listener);
  },

  // In-app feedback. A report is sent only when the user clicks Send in the form.
  feedback: {
    getDiagnostics: (reportedError?: string) => ipcRenderer.invoke('feedback:get-diagnostics', reportedError),
    send: (input: any) => ipcRenderer.invoke('feedback:send', input),
    savedEmail: () => ipcRenderer.invoke('feedback:saved-email'),
    fixedReports: () => ipcRenderer.invoke('feedback:fixed-reports'),
    markAnnounced: (reference: string) => ipcRenderer.invoke('feedback:mark-announced', reference),
    onFixed: (callback: () => void) => {
      const listener = () => callback();
      ipcRenderer.on('feedback:fixed', listener);
      return () => ipcRenderer.removeListener('feedback:fixed', listener);
    },
    // 'app' | 'window' | 'engine' if OpenExtract closed unexpectedly the time before, else null.
    lastTimeCrashed: () => ipcRenderer.invoke('feedback:last-time-crashed'),
    // An error in the window, for the report's list and the log (never sent by itself).
    windowError: (message: string) => ipcRenderer.send('app:window-error', String(message ?? '')),
    optOutOfExportCheck: () => ipcRenderer.invoke('feedback:export-check-opt-out'),
    onExportCheck: (callback: (area?: string, offerAsk?: boolean) => void) => {
      const listener = (_event: any, area?: string, offerAsk?: boolean) => callback(area, offerAsk);
      ipcRenderer.on('export-check:show', listener);
      return () => ipcRenderer.removeListener('export-check:show', listener);
    },
  },

  // The activity log: actions and counts only, kept on this computer (electron/activityLog.ts).
  // Sent only inside a report or a thank-you, when the person includes it.
  activity: {
    screen: (screen: string, list?: string) => ipcRenderer.send('activity:screen', screen, list),
    get: () => ipcRenderer.invoke('activity:get'),
    setEnabled: (on: boolean) => ipcRenderer.invoke('activity:set-enabled', on),
    clear: () => ipcRenderer.invoke('activity:clear'),
  },

  // Clipboard (used by the share buttons and the feedback form)
  copyText: (text: string) => ipcRenderer.invoke('clipboard:writeText', text),

  // Ask AI (electron/askAi.ts). Only builds made with OPENEXTRACT_AI_INDEX_URL have it; in every
  // other build state() is { enabled: false } and the rest answer that it's off, doing nothing.
  askAi: {
    state: () => ipcRenderer.invoke('ask-ai:state'),
    status: () => ipcRenderer.invoke('ask-ai:status'),
    install: () => ipcRenderer.invoke('ask-ai:install'),
    connectClaude: () => ipcRenderer.invoke('ask-ai:connect-claude'),
    // `consent`: the person said OK to one entry being added to ChatGPT's settings file.
    connectChatGpt: (consent: boolean) => ipcRenderer.invoke('ask-ai:connect-chatgpt', consent),
    setHidden: (hidden: boolean) => ipcRenderer.invoke('ask-ai:set-hidden', hidden),
    noteSeen: () => ipcRenderer.invoke('ask-ai:note-seen'),
    // "Open Settings" on the Full Disk Access step (macOS): main opens its one fixed address.
    openFullDiskAccess: () => ipcRenderer.invoke('ask-ai:open-full-disk-access'),
    onProgress: (callback: (progress: any) => void) => {
      const listener = (_event: any, progress: any) => callback(progress);
      ipcRenderer.on('ask-ai:progress', listener);
      return () => ipcRenderer.removeListener('ask-ai:progress', listener);
    },
  },

  // Ask about the open backup (builds that carry the ask server; available() is false in the rest)
  ask: {
    available: () => ipcRenderer.invoke('ask:available'),
    panelOpen: () => ipcRenderer.invoke('ask:panel-open'),
    setPanelOpen: (open: boolean) => ipcRenderer.invoke('ask:set-panel-open', open),
    intro: (udid: string, backupDir?: string) => ipcRenderer.invoke('ask:intro', udid, backupDir),
    start: (udid: string, backupDir?: string) => ipcRenderer.invoke('ask:start', udid, backupDir).catch(handlerSaid),
    send: (id: string, text: string) => ipcRenderer.invoke('ask:send', id, text).catch(handlerSaid),
    standing: (id: string) => ipcRenderer.invoke('ask:standing', id).catch(handlerSaid),
    addKey: (id: string, text: string) => ipcRenderer.invoke('ask:add-key', id, text).catch(handlerSaid),
    readNotice: () => ipcRenderer.invoke('ask:read-notice'),
    endSurvey: (how: 'sent' | 'dismissed') => ipcRenderer.invoke('ask:end-survey', how),
    cancel: (id: string) => ipcRenderer.invoke('ask:cancel', id),
    stop: (id: string) => ipcRenderer.invoke('ask:stop', id),
    onEvent: (callback: (id: string, event: any) => void) => {
      const listener = (_event: any, id: string, event: any) => callback(id, event);
      ipcRenderer.on('ask:event', listener);
      return () => ipcRenderer.removeListener('ask:event', listener);
    },
  },
});
