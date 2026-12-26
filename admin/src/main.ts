// Starts the admin: reads the admin address, loads the site and the signed-in person, and draws the
// screen for the current address. Signed-out visitors go to the sign-in screen.

import "./styles/app.css";
import "./styles/screens/pins-feeds-redirects.css";
import "./styles/screens/import.css";
import "./styles/screens/theme-upload.css";
import { apiConfig } from "./api";
import { h, replace } from "./dom";
import { adminPath, interceptLinks, navigate, render, route, router } from "./router";
import { applyTheme, loadConfig, loadCounts, loadMe, PASSKEY_STEP_PATH, passkeySetupPath, session } from "./session";
import { loadMaintenance } from "./components/maintenance";
import { pendingCode } from "./components/pending-code";
import { mountScreen, refreshMaintenanceNotice, SESSION_CHANNEL } from "./shell";

const PUBLIC_PATHS = ["/login", "/login/code", "/invite", "/confirm-email"];

route("/login", () => import("./screens/signin"));
route("/login/code", () => import("./screens/signin-code"));
route("/invite", () => import("./screens/invite"));
route("/confirm-email", () => import("./screens/confirm-email"));
route("/passkey", () => import("./screens/passkey-step"));
route("/", () => import("./screens/dashboard"));
route("/posts", () => import("./screens/posts"));
route("/posts/:id", () => import("./screens/editor"));
route("/notes", () => import("./screens/notes"));
route("/pages", () => import("./screens/pages"));
route("/pages/:id", () => import("./screens/editor"));
route("/projects", () => import("./screens/projects"));
route("/projects/:id", () => import("./screens/project-editor"));
route("/media", () => import("./screens/media"));
route("/messages", () => import("./screens/messages"));
route("/appearance", () => import("./screens/appearance"));
route("/appearance/:tab", () => import("./screens/appearance"));
route("/appearance/preview/:theme", () => import("./screens/theme-preview"));
route("/appearance/themes/upload", () => import("./screens/theme-upload"));
route("/appearance/themes/upload/:version", () => import("./screens/theme-upload"));
route("/appearance/themes/:id", () => import("./screens/theme-detail"));
route("/integrations", () => import("./screens/integrations"));
route("/tools", () => import("./screens/tools"));
route("/tools/:tab", () => import("./screens/tools"));
route("/tools/import/:source", () => import("./screens/import"));
route("/tools/import/:source/:id", () => import("./screens/import"));
// Import's earlier address under Integrations, kept so a bookmarked import still opens.
route("/integrations/import/:source", () => import("./screens/import"));
route("/integrations/import/:source/:id", () => import("./screens/import"));
route("/integrations/ai/:provider", () => import("./screens/integration"));
route("/integrations/support/:provider", () => import("./screens/integration"));
route("/integrations/spam-ai", () => import("./screens/integration"));
route("/integrations/akismet", () => import("./screens/integration"));
route("/integrations/web-analytics", () => import("./screens/integration"));
route("/integrations/google-analytics", () => import("./screens/integration"));
route("/integrations/newsletter", () => import("./screens/integration"));
route("/integrations/cloudflare-usage", () => import("./screens/integration"));
route("/settings", () => import("./screens/settings"));
route("/settings/:tab", () => import("./screens/settings"));
route("/users", () => import("./screens/users"));
route("/users/:id", () => import("./screens/user"));
route("/account", () => import("./screens/account"));
route("/account/security", () => import("./screens/account-security"));

/**
 * The server asked for a passkey while a screen was open: an owner has just made them a rule, or an owner’s first 7 days ended. The person
 * is taken to add one once; if they stay to copy unsaved work, the next screen they open is that step.
 */
async function askForPasskey(): Promise<void> {
  if (session.mustAddPasskey) return;
  session.mustAddPasskey = true;
  await loadMe();
  if (session.mustAddPasskey) await navigate(passkeySetupPath(adminPath() + location.search), { replace: true });
}

async function start(): Promise<void> {
  const app = document.getElementById("app");
  if (!app) return;
  router.base = document.querySelector<HTMLMetaElement>('meta[name="kaku-admin-path"]')?.content || "/ctrl";
  apiConfig.base = `${router.base}/api`;
  // Only a session that ends while the admin is open sends the person back to sign in; the first
  // check for a session at start-up is expected to fail for signed-out visitors.
  const onPublicScreen = () => PUBLIC_PATHS.includes(adminPath());
  const signedOut = (leave: boolean) => {
    // A tab whose session ran out may still show the work the person stayed to copy; a log-out clears that too.
    if (!session.me && (!leave || onPublicScreen())) return;
    session.me = null;
    void navigate(`/login?next=${encodeURIComponent(adminPath())}`, { replace: true, leave });
  };
  // A session that ran out may leave unsaved work, so the person can stay to copy it. Logging out in
  // another tab was their choice, perhaps on a shared computer, so nothing stays on screen.
  apiConfig.onSignedOut = () => signedOut(false);
  new BroadcastChannel(SESSION_CHANNEL).onmessage = () => signedOut(true);
  apiConfig.onNeedsPasskey = () => void askForPasskey();
  apiConfig.onMaintenance = () => void loadMaintenance().then(refreshMaintenanceNotice);
  applyTheme("auto");
  pendingCode();
  interceptLinks(app);

  router.mount = async (screen, context) => {
    const isPublic = onPublicScreen();
    if (!isPublic && !session.me) return void navigate(`/login?next=${encodeURIComponent(adminPath() + location.search)}`, { replace: true });
    if (session.mustAddPasskey && !isPublic && adminPath() !== PASSKEY_STEP_PATH) return void navigate(passkeySetupPath(adminPath() + location.search), { replace: true });
    if (!session.mustAddPasskey && adminPath() === PASSKEY_STEP_PATH) return void navigate("/", { replace: true });
    await mountScreen(app, screen, context);
  };
  router.notFound = async (context) => {
    const screen = (await import("./screens/notfound")).default;
    await mountScreen(app, session.me ? screen : { ...screen, bare: true }, context);
  };

  try {
    await loadConfig();
    const me = await loadMe();
    if (me) {
      applyTheme(me.adminTheme);
      // Someone who must add a passkey first is refused both, and each refusal goes in the audit log.
      if (!session.mustAddPasskey) await Promise.all([loadCounts().catch(() => undefined), loadMaintenance()]);
    }
  } catch {
    replace(app, h("p", { class: "screen" }, "The admin could not reach the server. Reload the page to try again."));
    return;
  }
  window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => applyTheme(session.me?.adminTheme ?? "auto"));
  await render();
}

void start();
