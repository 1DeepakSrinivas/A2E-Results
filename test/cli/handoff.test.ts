import { expect, test } from "bun:test";
import { inflate, packet } from "../../src/cli/handoff";

const testCase = (handoff: string[], extra: Record<string, unknown> = {}) => ({
  id: "h-1",
  scope: { prompt: "Summarise the page." },
  fixtures: { files: { "keep.txt": "same", "edit.txt": "old" }, devices: {}, kv: {}, notes: [], todos: [] },
  output: { files: [] as string[] },
  judge: { handoff, required_facts: ["fact one"] },
  ...extra,
});

const row = {
  answer: "done",
  evidence: [{ source_id: "s1" }],
  calls: [{ tool: "write_file", ok: true }],
  final_state: {
    files: { "keep.txt": "same", "edit.txt": "new", "out.txt": "fresh" },
    kv: { a: "1" }, devices: {}, notes: [], todos: [],
  },
};

test("only the listed fields are handed over", () => {
  expect(Object.keys(packet(testCase(["prompt", "answer"]), row)).sort()).toEqual(["answer", "prompt"]);
  const p = packet(testCase(["required_facts", "evidence", "calls"]), row);
  expect(p.required_facts).toEqual(["fact one"]);
  expect(p.evidence[0].source_id).toBe("s1");
  expect(p.calls[0].tool).toBe("write_file");
  expect(p.answer).toBeUndefined();
});

test("files default to what the run wrote or changed", () => {
  expect(packet(testCase(["files"]), row).files).toEqual({ "edit.txt": "new", "out.txt": "fresh" });
  const named = testCase(["files"]);
  named.output.files = ["out.txt"];
  expect(packet(named, row).files).toEqual({ "out.txt": "fresh" });
});

test("state diff lists only changed leaves", () => {
  const d = packet(testCase(["state_diff"]), row).state_diff;
  expect(d.files["edit.txt"]).toEqual({ before: "old", after: "new" });
  expect(d.files["out.txt"]).toEqual({ before: null, after: "fresh" });
  expect(d.files["keep.txt"]).toBeUndefined();
  expect(d.kv.a).toEqual({ before: null, after: "1" });
});

test("pending rows from the Worker are parsed", () => {
  const parsed = inflate({
    id: "r1", study: "s", answer: "a", evidence: '[{"source_id":"s1"}]', final_state: '{"files":{}}',
    case: '{"id":"c"}', calls: '[{"tool":"t","arguments":"{\\"x\\":1}","ok":1}]',
  });
  expect(parsed.calls).toEqual([{ tool: "t", arguments: { x: 1 }, ok: true }]);
  expect(parsed.case.id).toBe("c");
});
