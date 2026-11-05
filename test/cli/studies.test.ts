import { expect, test } from "bun:test";
import { buildStudies, filterStudies, normalizeDevice } from "../../src/cli/studies";

const study = (id: string, createdAt: string, device: string, suite: string, split: string, models: string[]) => ({
  id,
  created_at: createdAt,
  definition: JSON.stringify({ device, suite: { name: suite, split, models }, runtime_version: "1" }),
});

const studies = [
  study("aaa", "2026-11-01 10:00:00", "mac", "core", "heldout", ["m1", "m2"]),
  study("bbb", "2026-11-03 10:00:00", "pi3bplus", "core", "heldout", ["m1"]),
  study("ccc", "2026-11-02 10:00:00", "mac", "web", "dev", ["m3"]),
  study("ddd", "2026-11-04 10:00:00", "mac", "core", "dev", ["m1"]),
];
const categories = [
  { study: "aaa", attempts: 4, scored: 3, passes: 2, pending: 1 },
  { study: "aaa", attempts: 2, scored: 2, passes: 1, pending: 0 },
  { study: "bbb", attempts: 5, scored: 5, passes: 5, pending: 0 },
];
const list = buildStudies(studies, categories);

test("studies are newest first and counts add up across categories", () => {
  expect(list.map((s) => s.id)).toEqual(["ddd", "bbb", "ccc", "aaa"]);
  const a = list.find((s) => s.id === "aaa")!;
  expect([a.attempts, a.scored, a.pending, a.passes]).toEqual([6, 5, 1, 3]);
  expect(a.successRate).toBeCloseTo(0.6);
  expect(a.deviceLabel).toBe("Mac");
});

test("a study without attempts has no success rate", () => {
  const d = list.find((s) => s.id === "ddd")!;
  expect(d.attempts).toBe(0);
  expect(d.successRate).toBeNull();
});

test("rpi is an alias of the Raspberry Pi id", () => {
  expect(normalizeDevice("RPi")).toBe("pi3bplus");
  expect(normalizeDevice("mac")).toBe("mac");
  expect(normalizeDevice(undefined)).toBeUndefined();
  expect(filterStudies(list, { device: "rpi" }).map((s) => s.id)).toEqual(["bbb"]);
});

test("filters combine device, suite, split and model", () => {
  expect(filterStudies(list, { device: "mac" }).map((s) => s.id)).toEqual(["ddd", "ccc", "aaa"]);
  expect(filterStudies(list, { device: "mac", suite: "core" }).map((s) => s.id)).toEqual(["ddd", "aaa"]);
  expect(filterStudies(list, { suite: "core", split: "heldout" }).map((s) => s.id)).toEqual(["bbb", "aaa"]);
  expect(filterStudies(list, { model: "m2" }).map((s) => s.id)).toEqual(["aaa"]);
  expect(filterStudies(list, { device: "rpi", model: "m3" })).toEqual([]);
});
