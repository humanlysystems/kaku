// Shared behaviour of the three mocks. Nothing here talks to a server.
const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
const el = (tag, cls, html = "") => Object.assign(document.createElement(tag), { className: cls, innerHTML: html });
const root = document.documentElement;
root.dataset.theme = new URLSearchParams(location.search).get("mode") ?? "light";

addEventListener("click", (event) => { if (event.target.closest("a")?.getAttribute("href")?.startsWith("/")) event.preventDefault(); }, true);
$(".rail-mode-now")?.addEventListener("click", () => (root.dataset.theme = root.dataset.theme === "dark" ? "light" : "dark"));

function toast(text, undo) {
  $(".toasts")?.remove();
  const host = el("div", "toasts"), item = el("div", "toast toast-row");
  host.setAttribute("role", "status");
  item.append(text);
  if (undo) {
    const back = el("button", "toast-undo", "Undo");
    back.onclick = () => { host.remove(); undo(); };
    item.append(back);
  }
  host.append(item);
  document.body.append(host);
  setTimeout(() => host.remove(), undo ? 8000 : 4000);
}

function ask(title, text, yes, done) {
  const dialog = el("dialog", "dialog", `<div class="dialog-body"><h2 class="dialog-title">${title}</h2><div class="dialog-text">${text}</div><div class="dialog-actions"><button class="btn2">Cancel</button><button class="btn-danger">${yes}</button></div></div>`);
  const [no, ok] = $$("button", dialog);
  no.onclick = () => dialog.close();
  ok.onclick = () => { dialog.close(); done(); };
  dialog.onclose = () => dialog.remove();
  document.body.append(dialog);
  dialog.showModal();
}

function themes() {
  document.addEventListener("load", (event) => event.target.tagName === "IMG" && event.target.classList.add("loaded"), true);
  document.addEventListener("error", (event) => { const frame = event.target.tagName === "IMG" && event.target.closest(".shot"); if (frame) frame.dataset.failed = event.target.alt; }, true);
  let live = "minimal", picked = "minimal", chip = "All", words = "";

  const cards = $$(".ap-theme").map((card) => {
    const id = $(".ap-tile", card).className.match(/ap-face-(\S+)/)[1], name = $(".ap-theme-name", card).textContent;
    const picture = el("span", "shot");
    $(".ap-tile", card).replaceWith(picture);
    picture.innerHTML = `<img alt="${name} home page" width="1280" height="800" loading="lazy" decoding="async" src="shots/${id}.jpg">`;
    const more = el("details", "g-more", "<summary>What it offers</summary>");
    more.append($(".ap-facts", card));
    $(".ap-theme-body", card).append(more);
    const actions = $(".ap-theme-actions", card), use = el("button", "btn2 ap-small-button", "Use this theme"), pill = el("span", "pill");
    actions.replaceChildren($("a", actions), use, pill);
    use.onclick = () => { picked = id; draw(); };
    return { id, name, hint: $(".ap-row-hint", card).textContent, card, use, pill, kinds: KINDS[id] ?? [] };
  });
  const named = (id) => cards.find((one) => one.id === id).name;

  const filter = $(".ap-filter"), tools = el("div", "g-tools");
  const box = el("label", "search", `${SEARCH}<span class="vh">Search themes</span><input type="search" placeholder="Search themes" autocomplete="off">`);
  filter.replaceWith(tools);
  tools.append(filter, box);
  const empty = el("p", "g-empty");
  $(".ap-themes").after(empty);
  const bar = el("div", "g-bar", '<p role="status"></p><span><button class="btn2">Undo</button><button class="btn">Save changes</button></span>');
  document.body.append(bar);

  const save = () => { if (picked === live) return; live = picked; draw(); toast(`Saved. Your site now uses ${named(live)}.`); };
  $(".page-actions .btn").onclick = $(".btn", bar).onclick = save;
  $(".btn2", bar).onclick = () => { picked = live; draw(); };
  for (const one of $$(".chip", filter)) one.onclick = () => { chip = one.firstChild.textContent; draw(); };
  $("input", box).oninput = (event) => { words = event.target.value.trim().toLowerCase(); draw(); };

  function draw() {
    for (const one of $$(".chip", filter)) one.setAttribute("aria-pressed", String(one.firstChild.textContent === chip));
    let seen = 0;
    for (const { id, name, hint, card, use, pill, kinds } of cards) {
      const show = (chip === "All" || kinds.includes(chip)) && `${name} ${hint} ${kinds.join(" ")}`.toLowerCase().includes(words);
      seen += show;
      card.hidden = !show;
      card.style.order = id === live ? -1 : 0;
      card.classList.toggle("ap-theme-chosen", id === picked);
      const label = id === live ? "Active" : id === picked ? "Not saved" : "";
      use.hidden = !!label;
      pill.hidden = !label;
      pill.textContent = label;
      pill.className = `pill ${id === live ? "pill-ok" : "pill-warn"}`;
    }
    empty.hidden = seen > 0;
    empty.textContent = words ? `No theme matches “${words}”. Try a word such as photo, dark or magazine.` : "You have not uploaded a theme yet.";
    bar.inert = picked === live;
    if (picked !== live) $("p", bar).innerHTML = `<b>${named(picked)} is not saved yet</b><small>Your site still uses ${named(live)}.</small>`;
  }
  if (location.hash === "#picked") picked = "night";
  draw();
}

function posts() {
  const chips = $(".chips"), table = $(".tbl"), screen = $(".lists-screen"), search = $(".toolbar-group");
  const panel = [...screen.children].find((part) => part.contains(table)), note = screen.lastElementChild;
  const trash = [
    { title: "Trip ideas for spring", path: "/trip-ideas-for-spring", was: "a draft", when: "Moved 26 Dec", left: 28 },
    { title: "Old opening hours", path: "/old-opening-hours", was: "published", when: "Moved 9 Dec", left: 11 },
  ];
  $("thead tr", table).append(el("th", "t-cell", '<span class="vh">Actions</span>'));
  const bin = el("a", "chip");
  bin.href = "/ctrl/posts?status=trash";
  chips.append(bin);
  const view = el("div", "t-view");
  view.hidden = true;
  panel.after(view);
  const menu = el("div", "t-menu");
  menu.popover = "auto";
  menu.setAttribute("role", "menu");
  document.body.append(menu);

  const rows = () => $$("tbody tr", table), statusOf = (row) => $(".pill", row).textContent;
  function count() {
    const totals = { All: rows().length, Published: rows().filter((row) => statusOf(row) === "Published").length, Drafts: rows().filter((row) => statusOf(row) === "Draft").length };
    for (const chip of $$(".chip", chips)) if (chip.firstChild?.textContent in totals) $("b", chip).textContent = totals[chip.firstChild.textContent];
    bin.innerHTML = `Trash<b>${trash.length}</b>`;
  }
  function addMenu(row) {
    const cell = el("td", "t-cell", `<button class="t-dots" aria-haspopup="menu" aria-expanded="false" aria-label="Actions for ${$(".lists-title", row).textContent}"><svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="5" cy="12" r="1.8"/><circle cx="12" cy="12" r="1.8"/><circle cx="19" cy="12" r="1.8"/></svg></button>`);
    const dots = $("button", cell);
    row.append(cell);
    dots.onclick = () => {
      const isLive = statusOf(row) === "Published", at = dots.getBoundingClientRect();
      menu.innerHTML = `<button role="menuitem">Edit</button>${isLive ? '<button role="menuitem">View on site</button>' : ""}<button role="menuitem" class="bad">Move to trash</button>`;
      for (const item of $$("button", menu)) item.onclick = () => menu.hidePopover();
      $(".bad", menu).onclick = () => { menu.hidePopover(); moveToTrash(row, isLive); };
      menu.showPopover();
      menu.style.inset = `${Math.min(at.bottom + 4, innerHeight - menu.offsetHeight - 80)}px auto auto ${at.right - menu.offsetWidth}px`;
      dots.setAttribute("aria-expanded", "true");
      $("button", menu).focus({ focusVisible: false });
      menu.addEventListener("toggle", (event) => event.newState === "closed" && dots.setAttribute("aria-expanded", "false"));
    };
  }
  function moveToTrash(row, isLive) {
    const next = row.nextSibling, body = row.parentNode;
    const item = { title: $(".lists-title", row).textContent, path: $(".lists-path", row).textContent, was: isLive ? "published" : "a draft", when: "Moved today", left: 30, row };
    row.remove();
    trash.unshift(item);
    count();
    toast(isLive ? "Moved to trash. It is off your site." : "Moved to trash.", () => {
      trash.splice(trash.indexOf(item), 1);
      body.insertBefore(row, next);
      count();
      draw();
      toast(isLive ? "Back in Posts, and on your site again." : "Back in Posts.");
    });
  }
  function restore(item) {
    trash.splice(trash.indexOf(item), 1);
    const row = item.row ?? rows()[0].cloneNode(true);
    if (!item.row) {
      $(".lists-title", row).textContent = item.title;
      $(".lists-path", row).textContent = item.path;
      $(".t-cell", row).remove();
      addMenu(row);
    }
    Object.assign($(".pill", row), { className: "pill pill-draft", textContent: "Draft" });
    $("tbody", table).prepend(row);
    count();
    draw();
    toast(`“${item.title}” is back in Posts as a draft.`);
  }
  function draw() {
    view.replaceChildren();
    if (!trash.length) return void view.append(el("div", "t-list t-empty", "The trash is empty."));
    const top = el("div", "t-note", '<span>Posts in the trash are deleted for good after 30 days.</span><button class="btn2">Empty trash</button>'), list = el("ul", "t-list");
    $("button", top).onclick = () => ask("Empty the trash?", `${trash.length === 1 ? "1 post" : `${trash.length} posts`} will be deleted for good. You can’t undo this.`, "Empty trash", () => { trash.length = 0; count(); draw(); toast("Trash emptied."); });
    view.append(top, list);
    for (const item of trash) {
      const line = el("li", "", `<div class="t-what"><b>${item.title}</b>${item.path}</div><div class="t-what">${item.when}, was ${item.was}<br>${item.left} days left</div><div class="t-acts"><button class="btn2">Restore</button><button class="t-del">Delete for good</button></div>`);
      const [back, remove] = $$("button", line);
      back.onclick = () => restore(item);
      remove.onclick = () => ask("Delete this post for good?", `“${item.title}” will be deleted for good. You can’t undo this.`, "Delete for good", () => { trash.splice(trash.indexOf(item), 1); count(); draw(); toast("Deleted for good."); });
      list.append(line);
    }
  }
  function show(chip) {
    const inTrash = chip === bin, wanted = { Published: "Published", Drafts: "Draft", Scheduled: "Scheduled", Pinned: "none" }[chip.firstChild.textContent];
    for (const one of $$(".chip", chips)) one === chip ? one.setAttribute("aria-current", "page") : one.removeAttribute("aria-current");
    view.hidden = !inTrash;
    panel.hidden = note.hidden = search.hidden = inTrash;
    if (inTrash) draw();
    else for (const row of rows()) row.hidden = !!wanted && statusOf(row) !== wanted;
  }
  for (const chip of $$(".chip", chips)) chip.addEventListener("click", () => show(chip));
  for (const row of rows()) {
    $(".lists-path", row).after(el("span", "t-date", $(".lists-date", row).textContent));
    addMenu(row);
  }
  count();
  if (location.hash === "#trash") show(bin);
}

function publish() {
  const settings = $(".ed-pub-settings"), field = (label) => $$(".fld").find((one) => $("label", one)?.textContent.trim().startsWith(label));
  const cover = $(".ed-cover"), go = $(".ed-pub-main");
  $("img", cover).src = "shots/cover.jpg";
  for (const choice of $$(".seg")) $("input", choice).checked = true;
  $("input", field("Preview title")).value = "Packing for a week away";
  $("textarea", field("Excerpt")).value = "One bag, and what I left at home.";
  $("input", field("Address")).value = "packing-for-a-week-away";
  $("input", field("Search title")).value = "Packing for a week away · My site";
  $("textarea", field("Search description")).value = "One bag, and what I left at home.";
  go.onclick = () => {
    go.disabled = true;
    go.textContent = "Publishing…";
    setTimeout(() => { go.textContent = "Published"; toast("Published. Your post is live."); }, 600);
  };
  if (location.hash === "#now" || !matchMedia("(max-width: 760px)").matches) return;

  const area = $(".ed-pub-actions-area"), old = $("details", settings);
  const [head, time, ...others] = [...settings.children].filter((part) => part !== area && part !== old);
  const fold = el("details", "p-fold", "<summary><span>Search and sharing<small>Address, search result and link preview</small></span></summary>"), inside = el("div", "p-in");
  fold.append(inside);
  inside.append(field("Preview title"), field("Preview description"), ...[...old.children].filter((part) => part.tagName !== "SUMMARY"));
  const one = el("div", "p-one"), bar = el("div", "p-bar");
  one.append(head, time, cover, field("Cover caption"), field("Excerpt"), ...others, fold);
  $(".ed-pub-cols").replaceWith(one);
  // The close button at the top already goes back to editing.
  $(".ed-pub-actions", area).lastElementChild.remove();
  bar.append(area);
  $(".ed-pub").append(bar);
}

({ themes, posts, publish })[document.body.dataset.mock]();
