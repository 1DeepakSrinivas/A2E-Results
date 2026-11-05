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
