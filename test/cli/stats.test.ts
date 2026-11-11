import { expect, test } from "bun:test";
import { clusterInterval, flips, pairedInterval } from "../../src/cli/stats";

test("bootstrap matches the Rust implementation", () => {
  expect(clusterInterval([1, 0, 1, 1, 0.5])).toEqual([0.3, 1]);
  expect(clusterInterval([1, 0])).toEqual([0, 1]);
  const [lo, hi] = clusterInterval([0.2, 0.4, 0.6, 0.8, 1, 0, 0.5])!;
  expect(lo).toBeCloseTo(0.2571428571428572, 12);
  expect(hi).toBeCloseTo(0.7285714285714285, 12);
});

test("needs two tasks", () => {
  expect(clusterInterval([1])).toBeNull();
});

test("paired interval is the bootstrap of per-task differences", () => {
  expect(pairedInterval([0, 1, 0, 1, 1], [1, 1, 1, 0, 1])).toEqual(clusterInterval([1, 0, 1, -1, 0]));
  expect(pairedInterval([1], [0])).toBeNull();
});

test("flips list tasks lost and gained", () => {
  expect(flips(["a", "b", "c", "d"], [1, 1, 0, 0], [0, 1, 1, 0])).toEqual({ lost: ["a"], gained: ["c"] });
});
