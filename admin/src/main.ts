// Starts the admin: reads the admin address, loads the site and the signed-in person, and draws the
// screen for the current address. Signed-out visitors go to the sign-in screen.

import "./styles/app.css";
import "./styles/screens/pins-feeds-redirects.css";
import "./styles/screens/import.css";
import "./styles/screens/theme-upload.css";
import { SESSION_CHANNEL } from "../../src/config";
import { api, apiConfig } from "./api";
import { h, replace } from "./dom";
import { freeHolds } from "./holds";
import { isAway, lastEditAt, typedUnwarned, watchIdle, whoNow } from "./idle";
import { phoneLayout } from "./components/rail-menus";
import { adminPath, endKept, interceptLinks, leaveForOtherPerson, leaveForSignIn, mayLeave, navigate, openPasskeyStep, render, route, router, showsKeptWork, signInPath } from "./router";
import { otherPersonHandler, signedOutHandler } from "./signed-out";
import { applyTheme, currentTheme, loadConfig, loadCounts, loadMe, PASSKEY_STEP_PATH, passkeySetupPath, session } from "./session";
import { confirmDialog, toast } from "./components/ui";
import { loadMaintenance } from "./components/maintenance";
import { mountScreen, redrawRail, refreshMaintenanceNotice } from "./shell";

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
  // A page kept for copying has no session to add it to, and going to the step would lose the work.
  if (!session.me || session.mustAddPasskey) return;
  session.mustAddPasskey = true;
  await loadMe();
  await openPasskeyStep();
}

/** One poll per tab, even when a writer saves several times in succession.
 * A background check never extends an idle session or follows another user. */
let follow = 0;
function followPublication(job: string, published = false) {
  const owner = session.me;
  if (!owner) return;
  const turn = ++follow;
  const current = () => turn === follow && session.me?.id === owner.id;
  const check = async (attempt: number) => {
    if (!current()) return;
    try {
      const { stage, replaced, version } = await api.get<{ stage: string; replaced?: boolean; version?: string }>(`/update-stage?job=${encodeURIComponent(job)}`, { background: true, timeoutMs: 8000 });
      if (!current()) return;
      if (replaced) return toast("A newer update replaced this change.");
      if (stage === "live") return toast(published && version ? "Published." : "Your changes are live.");
      if (stage === "failed") return toast("Site update failed. Open Dashboard to retry.", "error");
    } catch { /* Keep the pending state until the server answers. */ }
    if (current()) window.setTimeout(() => void check(attempt + 1), Math.min(6000, 200 * 2 ** Math.min(5, attempt)));
  };
  window.setTimeout(() => void check(0), 100);
}

async function start(): Promise<void> {
  const app = document.getElementById("app");
  if (!app) return;
  router.base = document.querySelector<HTMLMetaElement>('meta[name="kaku-admin-path"]')?.content || "/ctrl";
  apiConfig.base = `${router.base}/api`;
  const onPublicScreen = () => PUBLIC_PATHS.includes(adminPath());
  const forget = () => {
    session.me = null;
    endKept();
  };
  /** Clears the page, also one the person kept open to copy from after their session ended. */
  const toSignIn = () => {
    // It needs nobody signed in, and may hold an emailed link that is no longer in the address bar.
    if (onPublicScreen()) return forget();
    void leaveForSignIn(signInPath());
  };
  /** Starts the admin afresh for whoever is signed in now, so nothing the first person left waiting, such as a delayed save, goes on. */
  const toOtherPerson = (path = "/") => leaveForOtherPerson(path);
  apiConfig.onOtherPerson = otherPersonHandler({ isPublic: onPublicScreen, forget, toOtherPerson });
  const onSignedOut = signedOutHandler({
    whoNow,
    person: () => session.me?.id ?? null,
    isKept: () => session.keptToCopy,
    lastEditAt,
    screen: () => router.opened,
    isAway,
    isPublic: onPublicScreen,
    forget,
    mayLeave: () => (router.current?.leaveWarning?.() || !typedUnwarned() ? mayLeave() : confirmDialog({ title: "Unsaved changes", text: "You have unsaved changes. Leave without saving?", confirm: "Leave", danger: true })),
    stay: () => {
      session.me = null;
      session.keptToCopy = true;
      freeHolds();
    },
    toSignIn,
    toOtherPerson,
  });
  // Set before the first request that needs a session, as another tab may end it at any moment. The
  // check for a session itself is quiet: a signed-out visitor goes to sign in by way of the router, with the
  // whole address to come back to.
  apiConfig.onSignedOut = onSignedOut;
  apiConfig.onPublishing = followPublication;
  // A log-out in another tab was the person's choice, perhaps on a shared computer: nothing stays on screen.
  new BroadcastChannel(SESSION_CHANNEL).onmessage = toSignIn;
  // Without an answer the next screen the person opens is the step.
  apiConfig.onNeedsPasskey = () => void askForPasskey().catch(() => undefined);
  apiConfig.onMaintenance = () => void loadMaintenance().then(refreshMaintenanceNotice);
  applyTheme("auto");
  // Remove any pending address left by an earlier version.
  try {
    sessionStorage.removeItem("kaku-sign-in-code");
  } catch {
    // Storage is disabled in this browser.
  }
  interceptLinks(app);

  router.clear = () => replace(app);
  router.mount = async (screen, context) => {
    const isPublic = onPublicScreen();
    if (!session.me && showsKeptWork(screen)) return mountScreen(app, screen, context);
    // Also a page kept for copying that has just been left: it is cleared even if the sign-in screen cannot load.
    if (!isPublic && !session.me) return void leaveForSignIn(`/login?next=${encodeURIComponent(adminPath() + location.search)}`);
    endKept();
    if (session.mustAddPasskey && !isPublic && adminPath() !== PASSKEY_STEP_PATH) return void navigate(passkeySetupPath(adminPath() + location.search), { replace: true });
    if (!session.mustAddPasskey && adminPath() === PASSKEY_STEP_PATH) return void navigate("/", { replace: true });
    await mountScreen(app, screen, context);
  };
  router.notFound = async (context) => {
    endKept();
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
  // Turning a phone or resizing the window can swap the rail and its two bars, which open differently.
  phoneLayout().addEventListener("change", redrawRail);
  window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => applyTheme(currentTheme()));
  watchIdle(toSignIn);
  await render();
}

void start();
