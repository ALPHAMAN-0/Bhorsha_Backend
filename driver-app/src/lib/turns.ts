/**
 * Lets an answer through only if no later question has been answered already, so a slow old
 * answer never replaces a newer one on the screen.
 *
 *   const isNewest = turns.take();
 *   const answer = await ask();
 *   if (isNewest()) show(answer);
 */
export function createTurns() {
  let asked = 0;
  let shown = 0;
  return {
    take(): () => boolean {
      const turn = ++asked;
      return () => {
        if (turn < shown) {
          return false;
        }
        shown = turn;
        return true;
      };
    },
  };
}
