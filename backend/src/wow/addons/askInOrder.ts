/**
 * Asking sources in order without waiting out a silent one (#543). What one
 * source answers can decide what the next is asked (the scan asks only
 * about folders no source has claimed), so they go one after another. Once
 * one leaves us waiting for HEAD_START_MS, all the sources after it are
 * asked as well, as if it will have nothing to say.
 */

import type { Clock } from "../utils/clock";

/** The three sources together answer in under 2 s on the Deck's Wi-Fi (checkRequests.ts). */
export const HEAD_START_MS = 3_000;

export interface SourceQuestions<Source, Item, Answer> {
  /** What to ask the source about, given the answers taken so far. */
  about: (source: Source) => Item[];
  /** Ask it. Never rejects. */
  ask: (source: Source, items: Item[]) => Promise<Answer>;
  /** The source whose answer is waited for now. */
  waiting?: (source: Source) => void;
  /** Its answer, taken in the sources' order whichever came first. */
  take: (source: Source, items: Item[], answer: Answer) => void;
}

/**
 * Ask every source and take the answers in order. The answers taken are the
 * ones asking one by one would have given: a source asked early about other
 * items than it turns out to be its turn for is asked again.
 */
export async function askInOrder<Source, Item, Answer>(
  sources: readonly Source[],
  clock: Clock,
  { about, ask, waiting, take }: SourceQuestions<Source, Item, Answer>,
): Promise<void> {
  const early = new Map<Source, { items: Item[]; answer: Promise<Answer> }>();
  const start = (source: Source, items: Item[]) => ({ items, answer: ask(source, items) });
  for (const [index, source] of sources.entries()) {
    waiting?.(source);
    const items = about(source);
    const asked = early.get(source);
    const { answer } = asked && sameItems(asked.items, items) ? asked : start(source, items);
    const headStart = clock.setTimeout(() => {
      for (const later of sources.slice(index + 1)) {
        if (!early.has(later)) early.set(later, start(later, about(later)));
      }
    }, HEAD_START_MS);
    try {
      take(source, items, await answer);
    } finally {
      clock.clearTimeout(headStart);
    }
  }
}

function sameItems<Item>(a: Item[], b: Item[]): boolean {
  return a.length === b.length && a.every((item, i) => item === b[i]);
}
