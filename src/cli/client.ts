import type { Row } from "./util";

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(`${status} ${code}: ${message}`);
  }
}

type Params = Record<string, string | number | undefined>;

export class Client {
  constructor(
    private readonly base: string,
    private readonly token: string,
    private readonly writeToken?: string,
  ) {}

  static fromEnv(scope: "read" | "write" = "read"): Client {
    const url = process.env.WORKER_URL;
    const token = process.env[scope === "read" ? "READ_TOKEN" : "WRITE_TOKEN"];
    if (!url) throw new Error("WORKER_URL is missing");
    if (!token) throw new Error(`${scope === "read" ? "READ_TOKEN" : "WRITE_TOKEN"} is missing`);
    return new Client(url, token, scope === "read" ? process.env.WRITE_TOKEN : token);
  }

  private async request(method: string, path: string, params?: Params, body?: unknown): Promise<any> {
    const token = method === "GET" ? this.token : this.writeToken;
    if (!token) throw new Error("WRITE_TOKEN is missing");
    const url = new URL(path, this.base);
    for (const [key, value] of Object.entries(params ?? {})) {
      if (value !== undefined) url.searchParams.set(key, String(value));
    }
    const response = await fetch(url, {
      method,
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      const error = (data as any).error ?? {};
      throw new ApiError(response.status, error.code ?? "http", error.message ?? response.statusText);
    }
    return data;
  }

  get(path: string, params?: Params) {
    return this.request("GET", path, params);
  }
  post(path: string, body: unknown) {
    return this.request("POST", path, undefined, body);
  }
  put(path: string, body: unknown) {
    return this.request("PUT", path, undefined, body);
  }

  // Follows `next` cursors until the listing is exhausted
  async all(path: string, params: Params = {}): Promise<Row[]> {
    const rows: Row[] = [];
    let after: string | undefined;
    do {
      const page = await this.get(path, { ...params, limit: 500, after });
      rows.push(...page.rows);
      const next: string | undefined = page.next ?? undefined;
      if (next !== undefined && next === after) throw new Error(`${path} returned the same cursor twice`);
      after = next;
    } while (after);
    return rows;
  }
}
