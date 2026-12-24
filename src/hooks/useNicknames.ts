import { useEffect, useState } from 'react';
import { currentNicknames, nicknameOf, watchNicknames } from '../lib/nicknames';

/** Looks up an iPhone's nickname by its ID, and has the screen redrawn when one changes. */
export function useNicknames(): (udid: string | null | undefined) => string | undefined {
  const [names, setNames] = useState(currentNicknames);
  useEffect(() => {
    const update = () => setNames(currentNicknames());
    const stop = watchNicknames(update);
    update();
    return stop;
  }, []);
  return udid => nicknameOf(names, udid);
}
