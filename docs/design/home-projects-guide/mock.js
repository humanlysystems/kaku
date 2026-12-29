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


const say = (button, action) => button.addEventListener("click", action);

/* 1. The row shows while the home page differs from the one the theme sets out. */
function readingMock() {
  const card = $(".set-choices").parentElement, list = $(".sort-list"), mix = $("input[value=mix]");
  const row = el("div", "set-theme-home", `<span class="set-label"><span>Minimal’s own home page</span><span class="set-hint">Intro, Latest from Blog, Projects</span></span><button type="button" class="btn2">Use it</button>`);
  card.append(row);
  const block = (name, hint) => {
    const item = $("li", list).cloneNode(true);
    $(".set-block .set-label", item).innerHTML = `<span>${name}</span><span class="set-hint">${hint}</span>`;
    return item;
  };
  const pick = (input) => {
    input.checked = true;
    for (const one of $$(".set-choice")) $(".set-choice-panel", one).hidden = !$("input", one).checked;
  };
  for (const input of $$("input[name=home-shows]")) input.onchange = () => pick(input);
  say($("button", row), () => {
    const before = [...list.children], chosen = $("input[name=home-shows]:checked");
    list.replaceChildren(block("Intro", "Your name and a line about you"), block("Latest from Blog", "The 5 newest posts, pinned posts first"), block("Projects", "Your active projects, in your order"));
    pick(mix);
    row.hidden = true;
    mix.focus();
    toast("Your home page now follows Minimal. Save changes to put it on your site.", () => { list.replaceChildren(...before); pick(chosen); row.hidden = false; });
  });
  say($(".page-actions .btn"), () => toast("Saved. Your site is up to date."));
}

/* 2. Whether each project is on the site, apart from Active, Paused and Archived. */
function projectsMock() {
  const off = new Set(["Pocket Atlas", "Quiet Hours"]);
  for (const card of $$(".lists-project")) {
    const name = $(".lists-project-title", card).textContent, state = el("span");
    $(".lists-project-line", card).after(state);
    const draw = () => {
      state.className = `lists-project-live${off.has(name) ? " lists-project-off" : ""}`;
      state.textContent = off.has(name) ? "Draft, not on your site" : "Published";
    };
    draw();
    const dots = $(".row-dots", card);
    say(dots, () => {
      const menu = el("div", "row-menu"), close = () => menu.remove();
      menu.popover = "auto";
      menu.setAttribute("role", "menu");
      const add = (label, action, danger) => {
        const item = el("button", `row-menu-item${danger ? " row-menu-danger" : ""}`, label);
        item.type = "button";
        item.setAttribute("role", "menuitem");
        item.onclick = () => (close(), action?.());
        menu.append(item);
      };
      add("Edit");
      if (off.has(name)) add("Publish", () => (off.delete(name), draw(), toast("Published. It is on your site.")));
      else {
        add("View on site");
        add("Unpublish", () => (off.add(name), draw(), toast("Unpublished. It is off your site.")));
      }
      add("Move to trash", null, true);
      dots.after(menu);
      menu.showPopover();
      const at = dots.getBoundingClientRect();
      menu.style.top = `${Math.min(at.bottom + 4, innerHeight - menu.offsetHeight - 80)}px`;
      menu.style.left = `${Math.max(4, at.right - menu.offsetWidth)}px`;
      $(".row-menu-item", menu).focus();
    });
  }
}

/* 3. The guide ticks a step when it has happened, and goes when every step has. */
function guideMock() {
  const steps = [
    ["Name your site", "The name goes in your header and in search results.", "Open settings"],
    ["Pick a theme", "Change it whenever you like. Your posts stay as they are.", "See themes"],
    ["Publish a post", "It is on your site a moment after you publish.", "Write a post"],
    ["Add an About page", "Tell visitors who you are, then put it in your menu.", "Write the page"],
  ];
  const tick = '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m5 12.5 4.5 4.5L19 7.5"/></svg>';
  const done = new Set([0]);
  const guide = el("section", "panel dash-card guide", `<div class="dash-card-head"><h2 class="dash-title" id="guide-title">Set up your site<span class="dash-sub guide-count"></span></h2><button type="button" class="guide-hide">Hide this</button></div><ol class="guide-steps"></ol>`);
  guide.setAttribute("aria-labelledby", "guide-title");
  $(".page-head").after(guide);
  const draw = () => {
    const next = steps.findIndex((_, index) => !done.has(index));
    $(".guide-count", guide).textContent = `${done.size} of ${steps.length} done`;
    $(".guide-steps", guide).replaceChildren(...steps.map(([title, text, action], index) => {
      const isDone = done.has(index);
      const step = el("li", `guide-step${isDone ? " guide-done" : ""}`, `<span class="guide-mark">${tick}</span><b>${title}${isDone ? '<span class="vh">, done</span>' : ""}</b><p>${text}</p>`);
      if (isDone) return step;
      const go = el("button", index === next ? "btn" : "btn2", action);
      go.type = "button";
      go.onclick = () => {
        done.add(index);
        if (done.size < steps.length) return draw();
        guide.hidden = true;
        toast("Your site is set up.");
      };
      step.append(go);
      return step;
    }));
  };
  say($(".guide-hide", guide), () => {
    guide.hidden = true;
    toast("Guide hidden.", () => (guide.hidden = false));
  });
  draw();
}

({ reading: readingMock, projects: projectsMock, dashboard: guideMock })[document.body.dataset.mock]();
