import { authorize, type Env, type Scope } from "./auth";
import { errorResponse, HttpError } from "./http";
import { getJudgment, postJudgeCalls, postJudgment, putJudgeConfig } from "./routes/judge";
import { getStudy, listTable, listView, pendingJudge } from "./routes/read";
import { postLoad, postLoadSamples, postRun, postRunSamples, putStudy } from "./routes/write";

type Handler = (request: Request, env: Env, params: string[], url: URL) => Promise<Response>;

interface Route {
  method: string;
  pattern: RegExp;
  scope: Scope;
  handler: Handler;
}

const route = (method: string, path: string, scope: Scope, handler: Handler): Route => ({
  method,
  pattern: new RegExp(`^${path.replace(/:\w+/g, "([^/]+)")}$`),
  scope,
  handler,
});

const ROUTES: Route[] = [
  route("PUT", "/v1/studies/:id", "write", (req, env, [id]) => putStudy(req, env.DB, id)),
  route("POST", "/v1/loads", "write", (req, env) => postLoad(req, env.DB)),
  route("POST", "/v1/loads/:id/samples", "write", (req, env, [id]) => postLoadSamples(req, env.DB, id)),
  route("POST", "/v1/runs", "write", (req, env) => postRun(req, env.DB)),
  route("POST", "/v1/runs/:id/samples", "write", (req, env, [id]) => postRunSamples(req, env.DB, id)),

  route("GET", "/v1/studies/:id", "read", (_req, env, [id]) => getStudy(env.DB, id)),
  route("GET", "/v1/views/:name", "read", (_req, env, [name], url) => listView(env.DB, name, url)),
  route("GET", "/v1/judge/pending", "read", (_req, env, _p, url) => pendingJudge(env.DB, url)),
  route("GET", "/v1/judgments/:key", "read", (_req, env, [key]) => getJudgment(env.DB, key)),
  route("POST", "/v1/judgments", "write", (req, env) => postJudgment(req, env.DB)),
  route("POST", "/v1/judge_calls", "write", (req, env) => postJudgeCalls(req, env.DB)),
  route("PUT", "/v1/studies/:id/judge_config", "write", (req, env, [id]) => putJudgeConfig(req, env.DB, id)),
  route("GET", "/v1/:table", "read", (_req, env, [table], url) => listTable(env.DB, table, url)),
];

async function handle(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  let methodMismatch = false;
  for (const r of ROUTES) {
    const match = r.pattern.exec(url.pathname);
    if (!match) continue;
    if (r.method !== request.method) {
      methodMismatch = true;
      continue;
    }
    await authorize(request, env, r.scope);
    return r.handler(request, env, match.slice(1).map(decodeURIComponent), url);
  }
  if (methodMismatch) throw new HttpError(405, "method_not_allowed", "method not allowed");
  throw new HttpError(404, "not_found", "no such route");
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    try {
      return await handle(request, env);
    } catch (error) {
      return errorResponse(error);
    }
  },
};
