const MASK = (1n << 64n) - 1n;

// Percentile bootstrap interval over per-task success rates (2000 seeded resamples)
export function clusterInterval(rates: number[]): [number, number] | null {
  if (rates.length < 2) return null;
  let seed = 42n;
  const means: number[] = [];
  for (let i = 0; i < 2000; i++) {
    let total = 0;
    for (let j = 0; j < rates.length; j++) {
      seed = (seed * 6364136223846793005n + 1n) & MASK;
      total += rates[Number((seed >> 32n) % BigInt(rates.length))];
    }
    means.push(total / rates.length);
  }
  means.sort((a, b) => a - b);
  return [means[50], means[1949]];
}

// Percentile bootstrap interval of the mean per-task difference b - a (2000 seeded resamples)
export function pairedInterval(a: number[], b: number[]): [number, number] | null {
  return clusterInterval(a.map((x, i) => b[i] - x));
}

// Tasks that passed in a but not in b (lost), and the reverse (gained); rates above 0.5 count as passing
export function flips(tasks: string[], a: number[], b: number[]): { lost: string[]; gained: string[] } {
  const lost: string[] = [];
  const gained: string[] = [];
  tasks.forEach((t, i) => {
    if (a[i] > 0.5 && b[i] <= 0.5) lost.push(t);
    if (a[i] <= 0.5 && b[i] > 0.5) gained.push(t);
  });
  return { lost, gained };
}
