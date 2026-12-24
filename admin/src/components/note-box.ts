// The Notes screen's quick box (Notes, NotesWriting and NotesOverLimit mockups): the note, its
// counter, tags, Set a date, Save draft and Publish now. Editing a note opens it in the same box,
// with its pin switch (docs/design.md, "Notes").

import { api } from "../api";
import { h, replace, s, uid } from "../dom";
import { can } from "../session";
import { refreshRail } from "../shell";
import { noteCounter } from "./format";
import { createNoteEditor } from "./note-editor";
import { tagField, tagNames } from "./editor-publish-fields";
import { scheduleZone, zonedInputs, zonedToIso } from "./editor-schedule";
import { busy, button, switchRow, toast } from "./ui";

type NoteStatus = "draft" | "scheduled" | "published";

/** The note open in the box; null while the box writes a new one. */
interface OpenNote {
  id: string;
  version: number;
  status: NoteStatus;
  pinned: boolean;
  publishedAt: string | null;
  scheduledFor: string | null;
}

interface LoadedNote {
  entry: { id: string; version: number; status: NoteStatus; pinned: number; body_json: string; published_at: string | null; scheduled_for: string | null };
  tags: string[];
}

export interface NoteBox {
  element: HTMLElement;
  /** Opens a note in the box for editing. */
  edit(id: string): Promise<void>;
}

const calendarIcon = () =>
  s("svg", { width: 16, height: 16, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", "stroke-width": 1.8, "aria-hidden": "true" }, s("rect", { x: 3.5, y: 5, width: 17, height: 15, rx: 2.5 }), s("path", { d: "M3.5 10h17M8 3v4M16 3v4" }));

/** "Europe/London" → "London time", as NotesWriting names the zone. */
const zoneWords = (zone: string): string => `${(zone.split("/").pop() ?? zone).replace(/_/g, " ")} time`;

export function noteBox(options: { onChanged: () => void }): NoteBox {
  const labelId = uid("note-label");
  const countId = uid("note-count");
  const errorId = uid("note-error");
  let zone = scheduleZone();
  // Each opening of the date row gets a ticket, so a slow zone read never fills in another note's date,
  // and Publish waits until the row is filled.
  let dateTicket = 0;
  let dateLoading = false;
  const suggestions = tagNames();
  let open: OpenNote | null = null;
  let tags: string[] = [];
  let dateShown = false;

  const label = h("span", { class: "note-label", id: labelId }, "New note");
  const counter = h("span", { class: "note-count", id: countId, "aria-live": "polite" });
  const error = h("p", { class: "note-error", id: errorId, hidden: true });
  const editor = createNoteEditor({ labelId, describedBy: `${countId} ${errorId}`, onChange: () => refresh() });
  const tagsHolder = h("div");
  const pinHolder = h("div");
  const dateHolder = h("div", { class: "note-when" });
  const hint = h("p", { class: "note-hint", hidden: true }, "A past date publishes now with that date. A future date schedules the note.");
  const dateInput = h("input", { class: ["inp", "note-date"], type: "date", "aria-label": "Date" });
  const timeInput = h("input", { class: ["inp", "note-time"], type: "time", "aria-label": "Time" });
  const zoneLabel = h("span", { class: "note-zone" });
  void zone.then((found) => (zoneLabel.textContent = zoneWords(found.zone)));

  const saveDraft = button("Save draft", () => void busy(saveDraft, () => finish("draft")), { kind: "btn2" });
  const publish = button("Publish now", () => void busy(publish, () => finish("publish")));
  const cancel = button("Cancel", () => reset(), { kind: "btn-quiet" });

  const refresh = () => {
    const { text, state } = noteCounter(editor.length());
    counter.textContent = text;
    counter.dataset.state = state;
    const over = state === "over";
    // noteProblem covers the length too (NotesOverLimit's message) and every other rule the server checks.
    const problem = editor.problem();
    editor.element.classList.toggle("note-ed-over", over);
    editor.element.querySelector(".note-prose")?.setAttribute("aria-invalid", String(problem !== null));
    error.hidden = problem === null;
    error.textContent = problem ?? "";
    const published = open?.status === "published";
    saveDraft.hidden = published;
    saveDraft.disabled = problem !== null;
    publish.disabled = problem !== null || dateLoading;
    publish.textContent = published ? "Publish changes" : dateShown ? "Publish" : "Publish now";
    cancel.hidden = !open;
    label.textContent = open ? "Edit note" : "New note";
  };

  const showDate = (shown: boolean, iso: string | null = null) => {
    dateShown = shown;
    hint.hidden = !shown;
    if (shown) {
      // Read the zone again as the date opens: it may have changed in Settings since this box was drawn.
      zone = scheduleZone();
      const ticket = ++dateTicket;
      dateLoading = true;
      void zone.then((found) => {
        if (ticket !== dateTicket) return;
        dateLoading = false;
        zoneLabel.textContent = zoneWords(found.zone);
        const values = zonedInputs(iso ?? new Date().toISOString(), found.zone);
        dateInput.value = values.date;
        timeInput.value = values.time;
        refresh();
      });
      replace(
        dateHolder,
        h("div", { class: "note-date-group", role: "group", "aria-labelledby": `${labelId}-date` }, h("span", { class: "note-date-label", id: `${labelId}-date` }, calendarIcon(), "Date"), dateInput, timeInput, zoneLabel, h("button", { type: "button", class: "note-act", "aria-label": "Clear the date", onclick: () => showDate(false) }, "Clear")),
      );
    } else {
      dateTicket += 1;
      dateLoading = false;
      replace(dateHolder, h("button", { type: "button", class: "note-set-date", onclick: () => showDate(true, open?.publishedAt ?? open?.scheduledFor ?? null) }, calendarIcon(), "Set a date"));
    }
    refresh();
  };

  const drawTags = () => replace(tagsHolder, tagField(tags, suggestions, (next) => (tags = next)));

  /** The pin switch shows while a note is open, for the people who may pin. */
  const pinSwitch = switchRow("Pin to the top of the notes page", false);
  const drawPin = () => {
    pinSwitch.input.checked = open?.pinned ?? false;
    replace(pinHolder, open && can("editOthers") ? pinSwitch.element : null);
  };

  const reset = () => {
    open = null;
    tags = [];
    editor.load("");
    drawTags();
    drawPin();
    showDate(false);
  };

  /** The chosen date as a UTC time, null at Publish now, or undefined when the inputs hold no valid time. */
  const chosenDate = async (): Promise<string | null | undefined> => {
    if (!dateShown) return null;
    // The zone is awaited before the inputs are read, so they hold this note's date, not a stale one.
    const { zone: found } = await zone;
    return zonedToIso(dateInput.value, timeInput.value, found) ?? undefined;
  };

  /** Saves the box into its note, making the note first when the box holds a new one. */
  const save = async (): Promise<OpenNote> => {
    const note = open ?? { id: (await api.post<{ id: string }>("/entries", { type: "note" })).id, version: 1, status: "draft" as NoteStatus, pinned: false, publishedAt: null, scheduledFor: null };
    open = note;
    const pinned = can("editOthers") ? { pinned: pinSwitch.input.checked } : {};
    const saved = await api.put<{ version: number }>(`/entries/${note.id}`, { version: note.version, body_json: editor.body(), tags, ...pinned });
    note.version = saved.version;
    return note;
  };

  const finish = async (action: "draft" | "publish"): Promise<void> => {
    if (editor.isEmpty()) {
      editor.focus();
      return toast("Write the note first.", "error");
    }
    const date = action === "publish" ? await chosenDate() : null;
    if (date === undefined) return toast("Pick a valid date and time.", "error");
    const note = await save();
    if (action === "draft") toast("Note saved");
    else {
      const result = await api.post<{ status: NoteStatus }>(`/entries/${note.id}/publish`, { version: note.version, ...(date ? { publishedAt: date } : {}) });
      toast(result.status === "scheduled" ? "Note scheduled" : "Note published");
    }
    reset();
    options.onChanged();
    void refreshRail();
  };

  const edit = async (id: string): Promise<void> => {
    const loaded = await api.get<LoadedNote>(`/entries/${encodeURIComponent(id)}`);
    const { entry } = loaded;
    open = { id: entry.id, version: entry.version, status: entry.status, pinned: entry.pinned === 1, publishedAt: entry.published_at, scheduledFor: entry.scheduled_for };
    tags = loaded.tags;
    editor.load(entry.body_json);
    drawTags();
    drawPin();
    showDate(entry.status === "scheduled", entry.scheduled_for);
    element.scrollIntoView({ block: "start" });
    editor.focus();
  };

  const element = h(
    "section",
    { class: ["panel", "note-box"], "aria-label": "Write a note" },
    h("div", { class: "note-write" }, h("span", { class: "note-head" }, label, counter), editor.element, error),
    tagsHolder,
    pinHolder,
    h("div", { class: "note-actions" }, dateHolder, h("div", { class: "note-buttons" }, cancel, saveDraft, publish)),
    hint,
  );
  reset();
  return { element, edit };
}
