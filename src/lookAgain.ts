/** Time between two looks. A timer, not a frame of some window (guide G7). */
const LOOK_MS = 50;
/** How long to go on looking. */
const GIVE_UP_MS = 2000;

/**
 * Call `look` every 50 ms until it says it's done, for two seconds: Steam
 * shows a control, or gives a window the controller, some time after the
 * change that leads to it, and doesn't tell. Returns the cancel.
 */
export function lookAgain(look: () => boolean): () => void {
  let left = GIVE_UP_MS / LOOK_MS;
  const timer = setInterval(() => {
    if (look() || --left === 0) clearInterval(timer);
  }, LOOK_MS);
  return () => clearInterval(timer);
}
