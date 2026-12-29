// Draws the new parts into still copies of the real screens. Nothing here is Kaku's own code.
const mode = new URLSearchParams(location.search).get("mode"); if (mode) document.documentElement.dataset.theme = mode;
const h = (tag, attrs = {}, ...kids) => { const e = document.createElement(tag); for (const [k, v] of Object.entries(attrs)) if (k.startsWith("on")) e.addEventListener(k.slice(2), v); else if (v === true) e.setAttribute(k, ""); else if (v !== false && v != null) e.setAttribute(k, v); e.append(...kids.flat().filter((x) => x != null)); return e; };
const svg = (d, size = 14) => { const t = document.createElement("template"); t.innerHTML = `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`; return t.content.firstChild; };
const warnIcon = () => svg('<path d="M12 4 2.8 19.5h18.4z"/><path d="M12 10v4M12 17h.01"/>');
const toast = (text) => { let host = document.querySelector(".toasts"); if (!host) document.body.append((host = h("div", { class: "toasts" }))); host.replaceChildren(h("div", { class: "toast toast-row" }, text, h("button", { type: "button", class: "toast-undo" }, "Undo"))); };
document.addEventListener("click", (e) => { if (e.target.closest("a")) e.preventDefault(); });

const pages = {
  media() {
    const total = 128, holder = h("section", { class: "panel media-check", "aria-label": "Older pictures" });
    document.querySelector(".media-filters").before(holder);
    let done = 0, timer = null;
    const text = (title, ...rest) => h("div", { class: "media-check-text", role: "status" }, h("strong", {}, title), ...rest);
    const hint = (words) => h("span", { class: "hint" }, words);
    const start = () => { timer = setInterval(() => { done = Math.min(total, done + 5); if (done === total) { clearInterval(timer); timer = null; } draw(); }, 350); draw(); };
    const stop = () => { clearInterval(timer); timer = null; draw(); };
    function draw() {
      if (done === total) return holder.replaceChildren(text("128 pictures checked", hint("6 upright photos have their right shape again. 19 photos no longer say where they were taken; you can still download the files as you uploaded them. Someone who has already opened a photo may keep the old copy in their browser.")), h("button", { type: "button", class: "btn2", onclick: () => holder.remove() }, "Done"));
      if (timer) { const bar = h("span", { class: "imp-bar-fill" }); bar.style.width = `${(done / total) * 100}%`; return holder.replaceChildren(text(`Checking pictures: ${done} of ${total}`, h("div", { class: "imp-bar imp-bar-small", role: "progressbar", "aria-label": "Pictures checked", "aria-valuemin": 0, "aria-valuemax": total, "aria-valuenow": done }, bar), hint("You can leave this page. The rest wait until you come back.")), h("button", { type: "button", class: "btn2", onclick: stop }, "Stop")); }
      const left = total - done;
      holder.replaceChildren(text(done ? `${left} older pictures left to check` : `${left} older pictures to check`, hint("Pictures added before this version of Kaku can say where they were taken, and upright phone photos can have the wrong shape. Checking puts both right. Addresses stay the same, and the files as you uploaded them are kept.")), h("button", { type: "button", class: "btn2", onclick: start }, done ? "Continue" : "Check pictures"));
    }
    if (location.hash === "#running") { done = 45; start(); clearInterval(timer); draw(); } else if (location.hash === "#done") { done = total; draw(); } else draw();
    const fields = document.querySelectorAll(".media-detail .media-field");
    fields[fields.length - 1].after(h("div", { class: "media-original" }, h("button", { type: "button", class: "media-copy" }, "Download original"), h("span", { class: "hint" }, "The original says where the photo was taken. The picture on your site does not.")));
  },
  menus() {
    const list = document.querySelector(".ap-menu"), status = h("p", { class: "vh", role: "status" });
    let rows = [{ label: "Blog", url: "/blog" }, { label: "About", url: "/about", problem: "“About” is in the trash, so this link opens a “not found” page.", fixes: ["Choose another page"] }, { label: "Contact", url: "/contact", problem: "“Contact” is a draft again, so this link opens a “not found” page.", fixes: ["Choose another page"] }, { label: "Studio", url: "/studio", problem: "“Studio” moved to /workshop. Visitors are sent there from the old address.", fixes: ["Use /workshop"], quiet: true }, { label: "Shop", url: "https://shop.example" }];
    const button = (d, label, disabled) => h("button", { type: "button", class: "ap-move", "aria-label": label, disabled }, svg(d));
    const act = (row, fix) => { if (fix === "Choose another page") return toast("Opens the same list of pages as Add menu item."); else { row.url = fix.slice(4); delete row.problem; } draw(); };
    function draw() {
      list.replaceChildren(...rows.map((row, i) => h("li", { class: "ap-row ap-menu-row" }, h("span", { class: "ap-menu-item" }, h("button", { type: "button", class: "ap-grip", "aria-label": `Move ${row.label}` }, (() => { const t = document.createElement("template"); t.innerHTML = '<svg width="12" height="16" viewBox="0 0 12 16" fill="currentColor" aria-hidden="true">' + [3, 9].flatMap((x) => [3, 8, 13].map((y) => `<circle cx="${x}" cy="${y}" r="1.5"/>`)).join("") + "</svg>"; return t.content.firstChild; })()),
        h("span", { class: "ap-row-text" }, row.label, h("span", { class: "ap-row-hint" }, `${row.url} · ${i + 1} of ${rows.length}`), row.problem ? h("span", { class: row.quiet ? "ap-row-hint" : "ap-menu-problem" }, row.quiet ? null : warnIcon(), row.problem) : null, row.problem ? h("span", { class: "ap-menu-fix" }, row.fixes.map((fix) => h("button", { type: "button", class: "set-row-btn", onclick: () => act(row, fix) }, fix))) : null)),
        h("span", { class: "ap-menu-actions" }, button('<path d="m6 15 6-6 6 6"/>', "Move up", i === 0), button('<path d="m6 9 6 6 6-6"/>', "Move down", i === rows.length - 1), button('<path d="M6 6l12 12M18 6 6 18"/>', `Remove ${row.label}`)))));
    }
    document.querySelector(".ap-menus-warning").replaceChildren();
    draw(); list.after(status);
  },
  pages() { document.querySelector(".empty strong").textContent = "No pages yet"; toast("“About” moved to trash. The header menu still links to it."); },
  live() {
    const dialog = document.querySelector("dialog"); dialog.querySelector(".set-dialog-text").textContent = "Visitors will see the site as it was on 27 Dec at 18:20."; const [changes] = dialog.querySelectorAll(".set-dialog-list"), li = (words) => h("li", {}, words), heading = (words) => h("h3", { class: "set-dialog-subtitle" }, words);
    changes.replaceChildren(li("“Notes on slow mornings” goes back to its 27 Dec text."), li("The header menu goes back to the one from 27 Dec."), li("12 other pages and files change with them, such as lists, tag pages and feeds."), li("Other changes that were waiting to publish before now are replaced by this version and are not published."));
    changes.previousElementSibling.before(heading("Becomes a draft"), h("ul", { class: "set-dialog-list" }, li("“A walk before breakfast”"), li("“Winter light”")), h("p", { class: "hint set-dialog-more" }, "They were not published yet in v3. Their text is kept, and you can publish them again."));
    changes.after(heading("Settings that go back"), h("ul", { class: "set-dialog-list" }, li("Site title: “Paper Boats” becomes “My site”."), li("Theme: Journal becomes Minimal, with the colours and fonts it had."), li("Home page: the page “Welcome” becomes your latest posts.")));
    const stays = [...dialog.querySelectorAll(".set-dialog-list")].at(-1);
    stays.prepend(li("Privacy, analytics, spam checks, translation and the redirects you added."));
    dialog.removeAttribute("open"); dialog.showModal(); dialog.querySelector(".btn2").blur(); dialog.scrollTop = 0; dialog.querySelector(".dialog-body").scrollTop = 0;
  },
  import() {
    const found = document.querySelector(".imp-main .set-group");
    const row = (title, info, link, where) => h("tr", {}, h("td", {}, h("span", { class: "set-label imp-match" }, h("span", {}, title), h("span", { class: "set-hint" }, info), h("span", { class: "set-hint" }, "On your site: ", h("a", { href: "#" }, link), where))), h("td", { class: "imp-right" }, h("select", { class: "inp set-select", "aria-label": `What to do with ${title}` }, h("option", {}, "Import it too"), h("option", {}, "Leave it out"))));
    found.after(h("section", { class: "set-group" }, h("h2", { class: "set-group-title" }, "May already be here"), h("div", { class: "set-card" }, h("table", { class: "tbl imp-table imp-matches" }, h("thead", {}, h("tr", {}, h("th", { scope: "col" }, "In the file"), h("th", { scope: "col", class: "imp-right" }, "What to do"))), h("tbody", {}, row("Notes on slow mornings", "Draft from 14 March 2024", "Notes on slow mornings", ", a draft from an import on 2 December"), row("Packing list", "Draft from 9 June 2024", "Packing list", ", a draft from an import on 2 December")))), h("p", { class: "set-note" }, "These have the same title as something an earlier import added, but Kaku can’t be sure they are the same. Whatever you choose, what is on your site stays as it is.")));
  },
};
pages[document.body.dataset.mock]?.();
