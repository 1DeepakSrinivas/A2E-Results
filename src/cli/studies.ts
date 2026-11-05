import type { Client } from "./client";
import { parseJson, type Row } from "./util";

export interface StudyInfo {
  id: string;
  createdAt: string;
  device: string;
  deviceLabel: string;
  suite: string;
  split: string;
  models: string[];
  runtimeVersion: string;
  attempts: number;
  scored: number;
  pending: number;
  passes: number;
  successRate: number | null;
}

export interface StudyFilter {
  device?: string;
  suite?: string;
  split?: string;
  model?: string;
}

const DEVICE_LABELS: Record<string, string> = { pi3bplus: "Raspberry Pi 3B+", mac: "Mac" };
const DEVICE_ALIASES: Record<string, string> = { rpi: "pi3bplus", pi: "pi3bplus", raspberrypi: "pi3bplus" };

export const deviceLabel = (device: string) => DEVICE_LABELS[device] ?? (device || "unknown");

// Lower-cases a device name and maps aliases such as rpi to the id stored in the study
export function normalizeDevice(device?: string): string | undefined {
  if (!device) return undefined;
  const key = device.trim().toLowerCase();
  return DEVICE_ALIASES[key] ?? key;
}

// One record per study with its attempt counts, newest study first
export function buildStudies(studies: Row[], categoryRows: Row[]): StudyInfo[] {
  const counts = new Map<string, { attempts: number; scored: number; pending: number; passes: number }>();
  for (const row of categoryRows) {
    const c = counts.get(row.study) ?? { attempts: 0, scored: 0, pending: 0, passes: 0 };
    c.attempts += row.attempts ?? 0;
    c.scored += row.scored ?? 0;
    c.pending += row.pending ?? 0;
    c.passes += row.passes ?? 0;
    counts.set(row.study, c);
  }
  return studies
    .map((s): StudyInfo => {
      const definition = parseJson(s.definition) ?? {};
      const c = counts.get(s.id) ?? { attempts: 0, scored: 0, pending: 0, passes: 0 };
      const device = typeof definition.device === "string" ? definition.device : "";
      const models: unknown[] = definition.suite?.models ?? [];
      return {
        id: s.id,
        createdAt: s.created_at ?? "",
        device,
        deviceLabel: deviceLabel(device),
        suite: definition.suite?.name ?? "",
        split: definition.suite?.split ?? "",
        models: models.filter((m): m is string => typeof m === "string"),
        runtimeVersion: definition.runtime_version ?? "",
        ...c,
        successRate: c.scored > 0 ? c.passes / c.scored : null,
      };
    })
    .sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0));
}

export async function listStudies(client: Client): Promise<StudyInfo[]> {
  const [studies, categories] = await Promise.all([
    client.all("/v1/studies"),
    client.all("/v1/views/v_category_success"),
  ]);
  return buildStudies(studies, categories);
}

export function filterStudies(list: StudyInfo[], filter: StudyFilter): StudyInfo[] {
  const device = normalizeDevice(filter.device);
  return list.filter(
    (s) =>
      (!device || s.device === device) &&
      (!filter.suite || s.suite === filter.suite) &&
      (!filter.split || s.split === filter.split) &&
      (!filter.model || s.models.includes(filter.model)),
  );
}

// The distinct values of a study field in the list, sorted
export const distinct = (list: StudyInfo[], pick: (s: StudyInfo) => string | string[]): string[] =>
  [...new Set(list.flatMap((s) => [pick(s)].flat()).filter(Boolean))].sort();
