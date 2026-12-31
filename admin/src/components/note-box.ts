// The Notes screen's quick box (Notes, NotesWriting and NotesOverLimit mockups): the note, its
// counter, tags, Set a date, Save draft and Publish now. Editing a note opens it in the same box,
// with its pin switch (docs/design.md, "Notes").

import { api } from "../api";
import { h, replace, s, uid } from "../dom";
import { hold } from "../holds";
import { markEdited, markSaved } from "../idle";
import { can, session } from "../session";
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

const MINUTE_MS = 60_000;
/** The date inputs hold no seconds. */
const sameMinute = (one: string, other: string): boolean => Math.floor(Date.parse(one) / MINUTE_MS) === Math.floor(Date.parse(other) / MINUTE_MS);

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
  /** The save on its way; true once it is stored. The box takes no input and no second save meanwhile. */
  let saving: Promise<boolean> | null = null;

  const label = h("span", { class: "note-label", id: labelId }, "New note");
  const counter = h("span", { class: "note-count", id: countId, "aria-live": "polite" });
  const error = h("p", { class: "note-error", id: errorId, hidden: true });
  const editor = createNoteEditor({ labelId, describedBy: `${countId} ${errorId}`, onChange: () => (markEdited(), refresh()) });
  const tagsHolder = h("div");
  const pinHolder = h("div");
  const dateHolder = h("div", { class: "note-when" });
  const hint = h("p", { class: "note-hint", hidden: true }, "A past date publishes now with that date. A future date schedules the note.");
  const dateInput = h("input", { class: ["inp", "note-date"], type: "date", "aria-label": "Date" });
  const timeInput = h("input", { class: ["inp", "note-time"], type: "time", "aria-label": "Time" });
  const zoneLabel = h("span", { class: "note-zone" });
  void zone.then((found) => (zoneLabel.textContent = zoneWords(found.zone)));

  const saveDraft = button("Save draft", () => void busy(saveDraft, () => finishOnce("draft")), { kind: "btn2" });
  const publish = button("Publish now", () => void busy(publish, () => finishOnce("publish")));
  const cancel = button("Cancel", () => void (saving || reset()), { kind: "btn-quiet" });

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
    // The note's own date takes their place as soon as the site's time zone is known.
    dateInput.disabled = timeInput.disabled = dateLoading;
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
        h("div", { class: "note-date-group", role: "group", "aria-labelledby": `${labelId}-date` }, h("span", { class: "note-date-label", id: `${labelId}-date` }, calendarIcon(), "Date"), dateInput, timeInput, zoneLabel, h("button", { type: "button", class: "note-act", "aria-label": "Clear the date", onclick: () => (showDate(false), markEdited()) }, "Clear")),
      );
    } else {
      dateTicket += 1;
      dateLoading = false;
      replace(dateHolder, h("button", { type: "button", class: "note-set-date", onclick: () => (showDate(true, open?.scheduledFor ?? open?.publishedAt ?? null), markEdited()) }, calendarIcon(), "Set a date"));
    }
    refresh();
  };

  const drawTags = () => replace(tagsHolder, tagField(tags, suggestions, (next) => ((tags = next), markEdited())));

  /** The pin switch shows while a note is open, for the people who may pin. */
  const pinSwitch = switchRow("Pin to the top of the notes page", false);
  const drawPin = () => {
    pinSwitch.input.checked = open?.pinned ?? false;
    replace(pinHolder, open && can("editOthers") ? pinSwitch.element : null);
  };

  /** A save can end after the person has gone to another screen, whose work is not this box's to forget. */
  const boxHoldsNoWork = () => {
    if (element.isConnected) markSaved();
  };

  const reset = () => {
    open = null;
    tags = [];
    editor.load("");
    drawTags();
    drawPin();
    showDate(false);
    boxHoldsNoWork();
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

  /** Returns whether the note was stored. */
  const finish = async (action: "draft" | "publish"): Promise<boolean> => {
    const date = action === "publish" ? await chosenDate() : null;
    if (date === undefined) {
      toast("Pick a valid date and time.", "error");
      return false;
    }
    const note = await save();
    if (action === "draft") toast("Note saved");
    else {
      const isToCome = date !== null && Date.parse(date) > Date.now();
      // It can go live, or off the site, while it is open here: its scheduled time and Make live leave the version alone.
      if (date !== null) {
        const { entry } = await api.get<LoadedNote>(`/entries/${encodeURIComponent(note.id)}`);
        Object.assign(note, { status: entry.status, publishedAt: entry.published_at });
      }
      const isLive = note.status === "published";
      // A note that has been live keeps its date: a time to come is when its changes go out, and one that came meanwhile is no date someone chose.
      // One that still waits to go up again takes the date it waits for, as it does when its time comes.
      const isOldSchedule = note.status !== "scheduled" && note.publishedAt !== null && !isToCome && date !== null && note.scheduledFor !== null && sameMinute(date, note.scheduledFor);
      const when = date === null || isOldSchedule ? {} : isLive && isToCome ? { scheduledFor: date } : { publishedAt: date };
      const result = await api.post<{ scheduledFor: string | null; live: boolean }>(`/entries/${note.id}/publish`, { version: note.version, ...when });
      toast(result.scheduledFor ? "Note scheduled" : result.live ? "Note published" : "Note saved. Updating site…");
    }
    // Someone who stayed to copy after their session ended may be copying from the box.
    if (!session.keptToCopy) reset();
    options.onChanged();
    void refreshRail();
    return true;
  };

  /** The box empties after a save, so an edit made meanwhile would be lost, and a second save of a new note would make it twice. */
  const finishOnce = async (action: "draft" | "publish"): Promise<void> => {
    if (saving || element.inert) return;
    if (editor.isEmpty()) {
      editor.focus();
      return toast("Write the note first.", "error");
    }
    const free = hold([editor.element, tagsHolder, pinHolder, dateHolder]);
    const running = finish(action);
    saving = running.catch(() => false);
    try {
      await running;
    } finally {
      saving = null;
      free();
    }
  };

  /** The last note asked for is the one that opens. */
  let opening = 0;
  let freeBox = () => undefined as void;
  /** Ends the wait for the note asked for last: one asked for since takes its place, whether or not it is ever read. */
  let endOpening: () => void = () => undefined;
  const edit = (id: string): Promise<void> => {
    endOpening();
    return Promise.race([openNote(id), new Promise<void>((resolve) => (endOpening = resolve))]);
  };

  const openNote = async (id: string): Promise<void> => {
    const asked = ++opening;
    // A note whose save failed stays in the box; its error is on the screen.
    if (saving && !(await saving)) return;
    if (asked !== opening) return;
    // The loaded note replaces what the box holds, so nothing can be written or saved in it meanwhile.
    // Only the load that counts holds the box: an earlier one may never be answered.
    freeBox();
    const free = (freeBox = hold([element]));
    let loaded: LoadedNote;
    try {
      loaded = await api.get<LoadedNote>(`/entries/${encodeURIComponent(id)}`);
    } catch (error) {
      if (asked !== opening) return;
      throw error;
    } finally {
      free();
    }
    // On a page kept for copying the person may have typed since.
    if (asked !== opening || session.keptToCopy) return;
    const { entry } = loaded;
    open = { id: entry.id, version: entry.version, status: entry.status, pinned: entry.pinned === 1, publishedAt: entry.published_at, scheduledFor: entry.scheduled_for };
    tags = loaded.tags;
    editor.load(entry.body_json);
    drawTags();
    drawPin();
    // Changes to a live note can wait for a time too.
    showDate(entry.scheduled_for !== null, entry.scheduled_for);
    boxHoldsNoWork();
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
