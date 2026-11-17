import { HttpError } from "./http";

export type Scope = "write" | "read";

export interface Env {
  DB: D1Database;
  WRITE_TOKEN: string;
  READ_TOKEN: string;
}

async function digest(text: string): Promise<ArrayBuffer> {
  return crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
}

async function same(a: string, b: string): Promise<boolean> {
  const [x, y] = await Promise.all([digest(a), digest(b)]);
  const bx = new Uint8Array(x);
  const by = new Uint8Array(y);
  let diff = 0;
  for (let i = 0; i < bx.length; i++) diff |= bx[i] ^ by[i];
  return diff === 0;
}

// Bearer token check for the route's scope; both tokens must be configured
export async function authorize(request: Request, env: Env, scope: Scope): Promise<void> {
  const expected = scope === "write" ? env.WRITE_TOKEN : env.READ_TOKEN;
  if (!expected) throw new HttpError(500, "unconfigured", `${scope} token is not configured`);
  const header = request.headers.get("authorization") ?? "";
  const given = header.startsWith("Bearer ") ? header.slice(7) : "";
  if (!given) throw new HttpError(401, "unauthorized", "bearer token required");
  if (!(await same(given, expected))) throw new HttpError(403, "forbidden", "token not accepted");
}
