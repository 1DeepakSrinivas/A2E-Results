import { expect, test } from "bun:test";
import { loadNumber } from "../../src/cli/report/model";

test("load ids sort by their counter, not as text", () => {
  const ids = ["abc-load-10", "abc-load-2", "abc-load-1"];
  expect(ids.sort((a, b) => loadNumber(a) - loadNumber(b))).toEqual(["abc-load-1", "abc-load-2", "abc-load-10"]);
});
