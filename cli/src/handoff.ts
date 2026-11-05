import { equal, parseJson, textLimit, type Row } from "./util";

const FILE_BYTES = 4000;
const DOMAINS = ["files", "devices", "kv", "notes", "todos"] as const;

const isObject = (v: unknown): v is Row => !!v && typeof v === "object" && !Array.isArray(v);

// Changed leaves as {before, after}; objects recurse, anything else is replaced whole
function diff(before: unknown, after: unknown): unknown {
  if (equal(before, after)) return undefined;
  if (isObject(before) && isObject(after)) {
    const out: Row = {};
    for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
      const d = diff(before[key] ?? null, after[key] ?? null);
      if (d !== undefined) out[key] = d;
    }
    return out;
  }
  return { before: before ?? null, after: after ?? null };
}

function domains(state: unknown): Row {
  const out: Row = {};
  for (const key of DOMAINS) out[key] = isObject(state) ? (state[key] ?? null) : null;
  return out;
}

// Output files when the case names them, otherwise every file the run added or changed
function writtenFiles(testCase: Row, before: Row, after: Row): Row {
  const out: Row = {};
  const named: string[] = testCase.output?.files ?? [];
  const beforeFiles = isObject(before.files) ? before.files : {};
  if (!isObject(after.files)) return out;
  for (const [path, body] of Object.entries(after.files)) {
    const wanted = named.length === 0 ? !equal(beforeFiles[path], body) : named.includes(path);
    if (wanted) out[path] = textLimit(typeof body === "string" ? body : "", FILE_BYTES);
  }
  return out;
}

// Parsed material for one pending attempt from the Worker's /judge/pending rows
export function inflate(row: Row): Row {
  const calls = (parseJson(row.calls) ?? []).map((c: Row) => ({
    tool: c.tool,
    arguments: parseJson(c.arguments),
    ok: c.ok === 1,
  }));
  return {
    id: row.id,
    study: row.study,
    answer: row.answer ?? null,
    evidence: parseJson(row.evidence),
    final_state: parseJson(row.final_state),
    case: parseJson(row.case),
    calls,
  };
}

// Packet for one attempt; only fields the case lists in judge.handoff
export function packet(testCase: Row, row: Row): Row {
  const before = domains(testCase.fixtures ?? null);
  const after = domains(row.final_state);
  const out: Row = {};
  for (const field of testCase.judge?.handoff ?? []) {
    switch (field) {
      case "prompt":
        out.prompt = testCase.scope?.prompt ?? null;
        break;
      case "answer":
        out.answer = row.answer ?? null;
        break;
      case "calls":
        out.calls = row.calls ?? null;
        break;
      case "evidence":
        out.evidence = row.evidence ?? null;
        break;
      case "files":
        out.files = writtenFiles(testCase, before, after);
        break;
      case "state_diff":
        out.state_diff = diff(before, after) ?? {};
        break;
      case "required_facts":
        out.required_facts = testCase.judge?.required_facts ?? [];
        break;
    }
  }
  return out;
}
