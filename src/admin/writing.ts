// The public cache always contains anonymous HTML. Add controls only to a
// private navigation response after checking the same permissions as the editor.
import { OWNER_PASSKEY_GRACE_MS, SESSION } from "../config";
import { readSession, mustAddPasskey } from "../auth/sessions";
import { can } from "../auth/permissions";
import { matchPath } from "../publisher/serve";
import { html } from "../lib/html";

export const toolsPath = "/_kaku/writing.css";
export const toolsStyle = () => new Response(`
#kaku-writing { all: initial; position:fixed; z-index:2147483000; right:max(18px,env(safe-area-inset-right)); bottom:calc(18px + env(safe-area-inset-bottom)); display:flex; align-items:center; padding:4px; border-radius:32px; background:#1d1d1f; box-shadow:0 3px 18px #0003; border:1px solid #ffffff40; }
#kaku-writing a { all:unset; cursor:pointer; color:white; padding:0 15px; font:600 14px/40px system-ui,sans-serif; border-radius:24px; }
#kaku-writing a:hover, #kaku-writing a:focus-visible { background:white; color:#1d1d1f; }
#kaku-writing a:focus-visible { outline:3px solid #4086dc; }
/* Let the last line scroll above the 50px toolbar, its 18px offset and an 8px gap. */
@media screen {
  body:has(> #kaku-writing)::after { content:""; display:block; height:calc(76px + env(safe-area-inset-bottom, 0px)); }
}
@media print { #kaku-writing {display:none} }`, { headers: { "Content-Type": "text/css; charset=utf-8", "Cache-Control": "public, max-age=3600" } });

export function mayShowTools(request: Request) {
  return request.method === "GET" && request.headers.get("Accept")?.includes("text/html") && request.headers.get("Cookie")?.includes(SESSION.cookieName + "=");
}

export async function withWritingTools(request: Request, env: Env, page: Response, path: string, admin: string, versionId: string | null, publishedId?: string | null): Promise<Response> {
  if (page.status !== 200 || !page.headers.get("Content-Type")?.startsWith("text/html")) return page;
  const who = await readSession(env.DB, request);
  if (!who || mustAddPasskey(who, OWNER_PASSKEY_GRACE_MS) || !can(who.user.role, "write_own")) return page;
  const id = publishedId ?? (versionId && (await matchPath(env, versionId, path))?.object?.page?.editableId);
  const row = id ? await env.DB.prepare(`SELECT id, type, created_by FROM entries
    WHERE id = ? AND deleted_at IS NULL AND status = 'published' AND type IN ('page','post')`)
    .bind(id).first<{ id: string; type: string; created_by: string }>() : null;
  const allowed = row && (row.type === "post" || can(who.user.role, "pages_projects")) && (who.user.id === row.created_by || can(who.user.role, "edit_others"));
  const edit = allowed ? html`<a href="${admin}/${row.type}s/${row.id}?view=site">Edit</a>` : "";
  const tools = html`<nav id="kaku-writing" aria-label="Writing">${edit}<a href="${admin}/posts/new">+ Write</a><a href="${admin}" aria-label="Dashboard">•••</a></nav>`;
  const result = new HTMLRewriter()
    .on("head", { element: (element) => { element.append(`<link rel="stylesheet" href="${toolsPath}?v=2">`, { html: true }); } })
    .on("body", { element: (element) => { element.append(String(tools), { html: true }); } }).transform(page);
  result.headers.delete("ETag");
  result.headers.delete("Content-Length");
  result.headers.set("Cache-Control", "private, no-store");
  return result;
}
