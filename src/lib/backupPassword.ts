// What to say when a backup's password doesn't work or isn't known (PasswordDialog, Back up my iPhone).
/** Said when a backup asks for its password: few people know they ever set one (OE-154, OE-292). */
export const PASSWORD_HINT =
  "This backup is locked with a password. It may have been set years ago, in iTunes, Finder, Apple Devices or OpenExtract. It isn't the iPhone's passcode or your Apple Account password.";

export const WRONG_PASSWORD = "That password didn't open this backup. Check for capital letters, or try others you may have used.";

/** The engine's words for a refused password, made plain; any other error as it is. */
export function passwordErrorMessage(message: string): string {
  return /incorrect pass(?:word|phrase)/i.test(message) ? WRONG_PASSWORD : message;
}

export const RESET_STEPS = 'Settings > General > Transfer or Reset iPhone > Reset > Reset All Settings';
/** What that costs, from Apple's pages 126643 and 108313. Nothing on the iPhone is deleted. */
export const RESET_KEEPS =
  "Your photos, messages and apps stay. You'll set up Wi-Fi, Bluetooth, Apple Pay cards, the Home Screen and wallpaper again.";

/** The two things people need before any steps: it can't be recovered, and nothing is erased by getting past it. */
export const FORGOT_LEAD = "Nobody can recover it, not even Apple. But if you still have the iPhone, you can clear it and make a new backup that opens. Your photos, messages and apps won't be erased.";

/**
 * The steps, in the order that works. A new backup alone doesn't help: the iPhone locks every
 * backup with the same password until it's reset.
 */
export const FORGOT_STEPS = [
  // Its neighbour on that screen wipes the phone.
  `On the iPhone, open ${RESET_STEPS}. Not Erase All Content and Settings: that one wipes the iPhone. You'll set up Wi-Fi, Bluetooth, Apple Pay cards, the Home Screen and wallpaper again.`,
  "Back here, make a new backup. Without step 1 first, it gets the same password again.",
];
export const FORGOT_ALSO = 'Keep this backup too, in case the password comes back to you.';
