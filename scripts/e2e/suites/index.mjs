// The end-to-end suites, in the order a run takes them. `needs` names backups from the
// backups file (scripts/e2e/backups.py); `default: false` suites run only when asked for.
import firstRun from './first-run.mjs';
import open from './open.mjs';
import screens from './screens.mjs';
import stream from './stream.mjs';
import thread from './thread.mjs';
import goToDate from './go-to-date.mjs';
import search from './search.mjs';
import searchSave from './search-save.mjs';
import exportsSuite from './exports.mjs';
import everything from './everything.mjs';
import empty from './empty.mjs';
import damaged from './damaged.mjs';
import podcasts from './podcasts.mjs';
import files from './files.mjs';
import photoPeople from './photo-people.mjs';
import photoEdits from './photo-edits.mjs';
import photoGrid from './photo-grid.mjs';
import duringSave from './during-save.mjs';
import updateQuestion from './update-question.mjs';
import keyboard from './keyboard.mjs';
import ipc from './ipc.mjs';
import network from './network.mjs';
import hickman from './hickman.mjs';
import smoke from './smoke.mjs';

export const SUITES = [firstRun, open, screens, stream, thread, goToDate, search, searchSave, exportsSuite, everything, empty, damaged, podcasts, files, photoPeople, photoEdits, photoGrid, duringSave, updateQuestion, keyboard, ipc, network, hickman, smoke];
