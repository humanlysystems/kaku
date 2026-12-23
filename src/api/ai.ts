// Write with AI in the editor, and whether it is available. The provider gets only what the author
// asks plus the title and text of the entry they are writing (docs/design.md, "AI models").

import { readSettings } from "../db/settings";
import type { ApiContext } from "./context";
import { requireCapability, requireSession } from "./context";
import { assertMayEdit } from "./entries";
import { activeConnection } from "../ai/config";
import { completeChat, type ModelConnection } from "../ai/client";
import { ProviderError } from "../ai/http";
import { EM_DASH, shapeWriteReply, type WriteMode, withoutEmDashes, writeRequest } from "../ai/prompts";
import { PROVIDERS } from "../ai/providers";
import { bodyText, readBody } from "../content/body";
import { getEntry } from "../content/entries";
import { rateLimit } from "../limiter";
import { HttpError, json, notFound, readJson, tooMany } from "../http/respond";
import type { Router } from "../http/router";
import { asBody, oneOf, text } from "../http/validate";

const WRITE_MODES = ["draft", "excerpt", "title"] as const satisfies readonly WriteMode[];
const PROMPT_MAX_CHARS = 2_000;
const WRITE_BODY_BYTES = 8_000;
async function aiStatus(context: ApiContext): Promise<Response> {
  requireSession(context);
  const connection = await activeConnection(context.env);
  // Every writer may add a Support block, so the editor learns from here whether a support link is
  // on and whose it is; the link itself and the rest of Integrations stay owner-only.
  const support = (await readSettings(context.env.DB, "integrations")).support;
  return json({
    configured: connection !== null,
    provider: connection?.provider ?? null,
    providerLabel: connection ? PROVIDERS[connection.provider].label : null,
    model: connection?.model ?? null,
    supportProvider: support?.enabled ? support.provider : null,
  });
}

/** Asks once and, if the reply uses an em dash, once more; a second em dash is replaced rather than shown. */
async function plainReply(env: Env, connection: ModelConnection, mode: WriteMode, prompt: string, title: string, body: string): Promise<string> {
  const first = shapeWriteReply(mode, await completeChat(env, connection, writeRequest(mode, prompt, title, body)));
  if (!first.includes(EM_DASH)) return first;
  const second = shapeWriteReply(mode, await completeChat(env, connection, writeRequest(mode, prompt, title, body)));
  return withoutEmDashes(second);
}

async function writeWithAi(context: ApiContext): Promise<Response> {
  const session = requireCapability(context, "write_own");
  const body = asBody(await readJson(context.request, WRITE_BODY_BYTES));
  const entryId = text(body, "entryId", { max: 64, min: 1 });
  const prompt = text(body, "prompt", { max: PROMPT_MAX_CHARS, min: 1 });
  const mode = oneOf(body, "mode", WRITE_MODES);
  const entry = await getEntry(context.env.DB, entryId);
  if (!entry) throw notFound();
  assertMayEdit(session, entry);
  const connection = await activeConnection(context.env);
  if (!connection) throw new HttpError(404, "ai_not_configured", "No AI model is set up. An owner can set one up under Integrations › AI models.");
  if (!(await rateLimit(context.env, "aiWrite", [{ user: session.user.id }]))) throw tooMany();
  try {
    return json({ text: await plainReply(context.env, connection, mode, prompt, entry.title, bodyText(readBody(entry.body_json))) });
  } catch (error) {
    if (error instanceof ProviderError) throw new HttpError(502, "provider_unreachable", `The AI model did not answer. ${error.message}`);
    throw error;
  }
}

export function aiRoutes(router: Router<ApiContext>): void {
  router.get("/ai/status", aiStatus);
  router.post("/ai/write", writeWithAi);
}
