// Stage's sheet: a click on a grid slot (a link marked data-sheet) fetches the post's own page and
// shows its cover, caption, title, facts and opening words on a dark sheet that rises over the grid.
// The address changes to the post's with history.pushState, so it can be shared and Back closes the
// sheet; Escape and the sheet's Back button close it too. The grid is inert while the sheet is open,
// focus moves to the sheet's title and returns to the slot on close.
// Every slot is a plain link to the post, so without this script, with a modifier key or middle
// click, or when the fetch fails, the post opens as a normal page. The motion lives in style.css
// (.stage-sheet), which also handles reduced motion.
(() => {
  const SHEET_STATE = "stageSheet";
  const EXCERPT_WORDS = 60;
  // A paragraph up to this many words shows whole; a longer one is cut at EXCERPT_WORDS.
  const EXCERPT_SLACK = 75;
  // The longest close transition is 320ms; the timer removes the sheet if transitionend never comes.
  const CLOSE_FALLBACK_MS = 400;

  let sheet = null;
  let returnFocusTo = null;
  let titleBeforeOpen = "";
  let pendingUrl = null;

  const pageWrapper = () => document.querySelector(".page");

  /** True for a plain left click that the page may take over. */
  const isPlainClick = (event) => event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey && !event.defaultPrevented;

  /** The opening words of the post: its first paragraph of text, cut near EXCERPT_WORDS. */
  function openingWords(postDocument) {
    const paragraphs = postDocument.querySelectorAll(".entry .prose > p:not(.photo-block)");
    for (const paragraph of paragraphs) {
      const words = paragraph.textContent.trim().split(/\s+/).filter(Boolean);
      if (words.length === 0) continue;
      return words.length > EXCERPT_SLACK ? `${words.slice(0, EXCERPT_WORDS).join(" ")}…` : words.join(" ");
    }
    return "";
  }

  /** A copy of a node from the fetched page, adopted into this document. */
  const adopt = (node) => (node ? document.importNode(node, true) : null);

  /** Marks a copied picture loaded when it arrived before Kaku's frame script could see it. */
  function settlePicture(image) {
    image.loading = "eager";
    image.removeAttribute("fetchpriority");
    if (image.complete && image.naturalWidth > 0) image.classList.add("loaded");
  }

  /** Builds the sheet's content from the post page, or returns null when the page is not a post. */
  function buildSheet(postDocument, url) {
    const title = postDocument.querySelector(".entry-title");
    if (!title) return null;
    const element = document.createElement("section");
    element.className = "stage-sheet";
    element.setAttribute("role", "dialog");
    element.setAttribute("aria-modal", "true");
    element.setAttribute("aria-labelledby", "stage-sheet-title");

    const split = document.createElement("div");
    split.className = "stage-sheet-split";
    const cover = adopt(postDocument.querySelector(".entry-cover"));
    if (cover) {
      cover.className = "stage-sheet-cover";
      cover.querySelectorAll("img").forEach(settlePicture);
      split.append(cover);
    }

    const text = document.createElement("div");
    text.className = "stage-sheet-text";
    const bar = document.createElement("div");
    bar.className = "entry-bar";
    const kicker = adopt(postDocument.querySelector(".entry-kicker"));
    if (kicker) bar.append(kicker);
    const back = document.createElement("button");
    back.type = "button";
    back.className = "stage-sheet-back";
    back.innerHTML = '<span aria-hidden="true">↩</span>Back';
    back.addEventListener("click", requestClose);
    bar.append(back);

    const heading = document.createElement("h2");
    heading.id = "stage-sheet-title";
    heading.className = "stage-sheet-title";
    heading.tabIndex = -1;
    heading.textContent = title.textContent.trim();
    text.append(bar, heading);

    const words = openingWords(postDocument);
    if (words) {
      const excerpt = document.createElement("p");
      excerpt.className = "stage-sheet-excerpt";
      excerpt.textContent = words;
      text.append(excerpt);
    }
    const facts = adopt(postDocument.querySelector(".entry-facts"));
    if (facts) text.append(facts);
    const more = document.createElement("a");
    more.className = "stage-sheet-more";
    more.href = url;
    more.textContent = "Read the full post";
    text.append(more);

    split.append(text);
    element.append(split);
    return { element, documentTitle: postDocument.title };
  }

  function show(built, link) {
    returnFocusTo = link;
    titleBeforeOpen = document.title;
    if (built.documentTitle) document.title = built.documentTitle;
    sheet = built.element;
    document.body.append(sheet);
    pageWrapper()?.setAttribute("inert", "");
    document.documentElement.classList.add("stage-sheet-shown");
    // Reading the layout commits the start position, so the class change below animates the rise.
    sheet.getBoundingClientRect();
    sheet.classList.add("is-open");
    sheet.querySelector(".stage-sheet-title").focus({ preventScroll: true });
  }

  /** Drops the sheet and puts the page back as it was. Called once history has moved back. */
  function close() {
    if (!sheet) return;
    const closing = sheet;
    sheet = null;
    closing.classList.remove("is-open");
    closing.classList.add("is-closing");
    const remove = () => closing.remove();
    closing.addEventListener("transitionend", remove, { once: true });
    setTimeout(remove, CLOSE_FALLBACK_MS);
    pageWrapper()?.removeAttribute("inert");
    document.documentElement.classList.remove("stage-sheet-shown");
    document.title = titleBeforeOpen;
    returnFocusTo?.focus({ preventScroll: true });
    returnFocusTo = null;
  }

  /** Back, Escape and the Back button all go back in history; popstate then closes the sheet. */
  function requestClose() {
    if (history.state && history.state[SHEET_STATE]) history.back();
    else close();
  }

  async function open(link) {
    const url = link.href;
    pendingUrl = url;
    try {
      const response = await fetch(url, { credentials: "same-origin", headers: { Accept: "text/html" } });
      if (!response.ok) throw new Error(`The post answered ${response.status}.`);
      const postDocument = new DOMParser().parseFromString(await response.text(), "text/html");
      // A second click while the first page loads wins; the first result is dropped.
      if (pendingUrl !== url) return;
      const built = buildSheet(postDocument, url);
      if (!built) throw new Error("The page holds no post.");
      history.pushState({ [SHEET_STATE]: url }, "", url);
      show(built, link);
    } catch {
      // The sheet is an extra; when it cannot be drawn the visitor still gets the post as a page.
      if (pendingUrl === url) window.location.assign(url);
    } finally {
      if (pendingUrl === url) pendingUrl = null;
    }
  }

  document.addEventListener("click", (event) => {
    const link = event.target instanceof Element ? event.target.closest("a[data-sheet]") : null;
    if (!link || sheet || !isPlainClick(event) || link.origin !== window.location.origin) return;
    event.preventDefault();
    open(link);
  });

  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && sheet) {
      event.preventDefault();
      requestClose();
    }
  });

  window.addEventListener("popstate", (event) => {
    if (sheet) close();
    // Forward after a close lands on the post's address over the grid; loading it shows the post.
    else if (event.state && event.state[SHEET_STATE]) window.location.reload();
  });
})();
