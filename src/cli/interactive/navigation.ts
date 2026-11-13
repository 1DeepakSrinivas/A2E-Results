export const BACK = "__back__";
export class Back extends Error {}

// Returning to a step preserves its answer; changing it clears dependent answers.
export async function wizard<T>(
  steps: ((saved: T | undefined, answers: T[]) => Promise<T>)[],
): Promise<T[] | undefined> {
  const answers: T[] = [];
  let index = 0;
  while (index < steps.length) {
    try {
      const next = await steps[index](answers[index], answers);
      if (next !== answers[index]) answers.splice(index + 1);
      answers[index] = next;
      index++;
    } catch (error) {
      if (!(error instanceof Back)) throw error;
      if (index === 0) return undefined;
      index--;
    }
  }
  return answers;
}
