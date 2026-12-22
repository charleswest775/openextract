/**
 * OpenExtract Ask Preview's own relay (scripts/ask-preview/relay.js): the test build answers Ask's questions
 * through a copy of openextract.app's relay that runs inside the app, so other AI models can be tried on a real
 * backup without openextract.app. scripts/package-ask-preview.mjs puts it in that build's resources/ask-relay/.
 *
 * Only that build loads it: the flavour is sealed in the packaged app's package.json, and a regular release or
 * the Ask edition, which have no such flavour, never look at the folder even if it's there.
 */
const fs = require('fs');
const path = require('path');
import type { TestRelay } from './ask';

export const PREVIEW_FLAVOR = 'ask-preview';

/** The test relay's file for this build, or null: `flavor` is package.json's openextractFlavor. In development
 *  the preview (OPENEXTRACT_ASK_PREVIEW=1) takes the folder OPENEXTRACT_ASK_RELAY_FOLDER names. */
export function testRelayFile({ flavor, isDev, resourcesPath, env = process.env }: {
  flavor: unknown; isDev: boolean; resourcesPath: string; env?: Record<string, string | undefined>;
}): string | null {
  let folder: string | undefined;
  if (isDev) folder = env.OPENEXTRACT_ASK_PREVIEW === '1' ? env.OPENEXTRACT_ASK_RELAY_FOLDER : undefined;
  else if (flavor === PREVIEW_FLAVOR) folder = path.join(resourcesPath, 'ask-relay');
  if (!folder) return null;
  const file = path.join(folder, 'relay.js');
  return fs.existsSync(file) ? file : null;
}

/** The test relay, not started yet, or null in every other build. */
export function loadTestRelay(where: Parameters<typeof testRelayFile>[0], log: (line: string) => void): TestRelay | null {
  const file = testRelayFile(where);
  if (!file) return null;
  try {
    return require(file).createRelay({ log });
  } catch (err: any) {
    log(`[Ask] the test build's relay didn't load: ${err?.message ?? err}`);
    return null;
  }
}
