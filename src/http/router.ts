// A small method-and-path router. Patterns use `:name` for one path segment; nothing else is special,
// so a route never matches more than its author meant.

export type Params = Record<string, string>;
export type Handler<Context> = (context: Context, params: Params) => Promise<Response> | Response;

interface Route<Context> {
  method: string;
  segments: string[];
  handler: Handler<Context>;
}

export class Router<Context> {
  private readonly routes: Route<Context>[] = [];

  on(method: string, pattern: string, handler: Handler<Context>): this {
    this.routes.push({ method, segments: pattern.split("/").filter(Boolean), handler });
    return this;
  }

  get = (pattern: string, handler: Handler<Context>) => this.on("GET", pattern, handler);
  post = (pattern: string, handler: Handler<Context>) => this.on("POST", pattern, handler);
  put = (pattern: string, handler: Handler<Context>) => this.on("PUT", pattern, handler);
  delete = (pattern: string, handler: Handler<Context>) => this.on("DELETE", pattern, handler);

  /** Returns the handler and its params, `method_not_allowed` when only the method differs, or null. */
  match(method: string, path: string): { handler: Handler<Context>; params: Params } | "method_not_allowed" | null {
    const parts = path.split("/").filter(Boolean);
    let pathMatched = false;
    for (const route of this.routes) {
      const params = matchSegments(route.segments, parts);
      if (!params) continue;
      pathMatched = true;
      if (route.method === method || (method === "HEAD" && route.method === "GET")) return { handler: route.handler, params };
    }
    return pathMatched ? "method_not_allowed" : null;
  }
}

function matchSegments(pattern: string[], parts: string[]): Params | null {
  if (pattern.length !== parts.length) return null;
  const params: Params = {};
  for (let index = 0; index < pattern.length; index++) {
    const expected = pattern[index] as string;
    const actual = parts[index] as string;
    if (!expected.startsWith(":")) {
      if (expected !== actual) return null;
      continue;
    }
    try {
      params[expected.slice(1)] = decodeURIComponent(actual);
    } catch {
      return null; // A broken percent-escape matches no route rather than throwing.
    }
  }
  return params;
}
