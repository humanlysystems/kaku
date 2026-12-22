// The script behind the cookie notice and Google Analytics. A page loads it only when one of the two
// is on. With the notice on, Google Analytics starts only once this browser holds "accepted"; with
// the notice off it starts at once. The answer stays in localStorage, so the notice shows once.

/** The parts of the browser the script touches, named so a test can stand in for them. */
export interface VisitorElement {
  hidden: boolean;
  dataset: Record<string, string | undefined>;
  addEventListener(type: "click", listener: () => void): void;
  focus(): void;
}

export interface VisitorPage {
  document: {
    currentScript: VisitorElement | null;
    cookie: string;
    head: { append(element: unknown): void };
    querySelector(selector: string): VisitorElement | null;
    querySelectorAll(selector: string): Iterable<VisitorElement>;
    createElement(name: "script"): { src: string; async: boolean };
  };
  location: { hostname: string; reload(): void };
  localStorage: { getItem(key: string): string | null; setItem(key: string, value: string): void };
  addEventListener(type: "pageshow" | "storage", listener: () => void): void;
  dataLayer?: unknown[];
  [disableFlag: `ga-disable-${string}`]: boolean;
}

/**
 * VISITOR_SCRIPT sends this function's own source to the browser, so it uses no import and no name
 * from outside itself.
 */
export function runVisitorScript(page: VisitorPage): void {
  const { document } = page;
  const storageKey = "kaku-cookie-choice";
  const measurementId = document.currentScript?.dataset.analytics ?? "";
  const notice = document.querySelector("[data-cookie-notice]");
  let analyticsRuns = false;
  // Holds the answer for this page when the browser refuses storage, so the notice still closes.
  let answerHere: string | null = null;
  let openedFrom: VisitorElement | null = null;

  const readAnswer = (): string | null => {
    try {
      return page.localStorage.getItem(storageKey) ?? answerHere;
    } catch {
      return answerHere;
    }
  };

  const startAnalytics = (): void => {
    if (!measurementId || analyticsRuns) return;
    analyticsRuns = true;
    // An earlier Decline on this page switched Google Analytics off; Accept switches it back on.
    page[`ga-disable-${measurementId}`] = false;
    const queue = (page.dataLayer ??= []);
    // gtag.js reads each command as an Arguments object, so a plain array would be ignored.
    const gtag = function (..._command: unknown[]): void {
      // eslint-disable-next-line prefer-rest-params
      queue.push(arguments);
    };
    gtag("js", new Date());
    // The advertising features stay off: the policy page promises visit counts, and the pages'
    // Content-Security-Policy allows no advertising host.
    gtag("config", measurementId, { allow_google_signals: false, allow_ad_personalization_signals: false });
    const loader = document.createElement("script");
    loader.async = true;
    loader.src = `https://www.googletagmanager.com/gtag/js?id=${encodeURIComponent(measurementId)}`;
    document.head.append(loader);
  };

  /** Ends Google Analytics after a change of mind: no more hits, its cookies removed, a clean page. */
  const stopAnalytics = (): void => {
    if (measurementId) page[`ga-disable-${measurementId}`] = true;
    // The cookies sit on the widest domain the browser allowed, so each parent domain is tried.
    const labels = page.location.hostname.split(".");
    const domains = ["", ...labels.map((_label, index) => `; domain=${labels.slice(index).join(".")}`)];
    for (const cookie of document.cookie.split("; ")) {
      const name = cookie.split("=")[0] ?? "";
      if (name === "_ga" || name.startsWith("_ga_")) for (const domain of domains) document.cookie = `${name}=; Max-Age=0; path=/${domain}`;
    }
    // A loaded gtag.js cannot be unloaded; a reload drops it.
    if (analyticsRuns) page.location.reload();
  };

  if (!notice) {
    startAnalytics();
    return;
  }

  const applyAnswer = (): void => {
    const answer = readAnswer();
    notice.hidden = answer === "accepted" || answer === "declined";
    if (answer === "accepted") startAnalytics();
    if (answer === "declined") stopAnalytics();
  };

  for (const button of document.querySelectorAll("[data-cookie-answer]")) {
    button.addEventListener("click", () => {
      answerHere = button.dataset.cookieAnswer ?? null;
      try {
        if (answerHere) page.localStorage.setItem(storageKey, answerHere);
      } catch {
        // Storage is refused: the answer holds for this page only, and the next page asks again.
      }
      applyAnswer();
      openedFrom?.focus();
      openedFrom = null;
    });
  }
  for (const button of document.querySelectorAll("[data-cookie-change]")) {
    button.hidden = false;
    button.addEventListener("click", () => {
      openedFrom = button;
      notice.hidden = false;
      notice.focus();
    });
  }
  applyAnswer();
  // A page kept by the Back button, or open in another tab, follows an answer given elsewhere.
  page.addEventListener("pageshow", applyAnswer);
  page.addEventListener("storage", applyAnswer);
}

/**
 * The file the browser loads. The Worker's bundler wraps inner functions in a `__name` helper to keep
 * their names, and that helper does not exist in the browser, so the script brings a stand-in.
 */
export const VISITOR_SCRIPT = `(() => {
const __name = (value) => value;
(${runVisitorScript.toString()})(window);
})();
`;
