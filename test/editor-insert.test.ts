// A picture that arrives in the text some time after it was asked for (admin/src/components/editor-insert.ts).

import { EditorState, TextSelection } from "prosemirror-state";
import { describe, expect, it } from "vitest";
import { FakeElement, installFakeDocument } from "./fake-dom";
import { bodySchema } from "#admin/components/editor-document";
import { insertAtPlace, insertPlugin, notePlace, placeOf } from "#admin/components/editor-insert";

const { body } = installFakeDocument();
const page = (globalThis as unknown as { document: { activeElement: FakeElement | null } }).document;

const line = (text = "") => bodySchema.node("paragraph", null, text ? [bodySchema.text(text)] : []);
const picture = () => [bodySchema.node("image", { src: "/media/a.jpg", alt: "" }), line()];
const start = (...texts: string[]) => EditorState.create({ doc: bodySchema.node("doc", null, texts.map(line)), plugins: [insertPlugin({})] });
const shown = (state: EditorState) => state.doc.children.map((block) => (block.type.name === "image" ? "[picture]" : block.textContent));
const FIRST_LINE_END = 7;

describe("a picture on its way into the text", () => {
  it("goes to the empty line it was asked for, which has moved meanwhile", () => {
    const insertion = {};
    let state = start("First", "", "Last");
    state = state.apply(notePlace(state, insertion, FIRST_LINE_END));
    state = state.apply(state.tr.insertText("The very ", 1));
    state = state.apply(insertAtPlace(state, placeOf(state, insertion)!, picture()));
    expect(shown(state)).toEqual(["The very First", "[picture]", "", "Last"]);
  });

  it("replaces neither text typed on that line nor text selected elsewhere", () => {
    const insertion = {};
    let state = start("First", "", "Last");
    state = state.apply(notePlace(state, insertion, FIRST_LINE_END));
    state = state.apply(state.tr.insertText("Typed", FIRST_LINE_END + 1));
    state = state.apply(state.tr.setSelection(TextSelection.create(state.doc, 1, 6)));
    state = state.apply(insertAtPlace(state, placeOf(state, insertion)!, picture()));
    expect(shown(state)).toEqual(["First", "Typed", "[picture]", "", "Last"]);
    expect(state.doc.textBetween(state.selection.from, state.selection.to)).toBe("First");
  });

  it("goes to the end when nothing is left after its place, and is forgotten once it is in", () => {
    const insertion = {};
    let state = start("First", "");
    state = state.apply(notePlace(state, insertion, FIRST_LINE_END));
    state = state.apply(state.tr.delete(FIRST_LINE_END, FIRST_LINE_END + 2));
    state = state.apply(insertAtPlace(state, placeOf(state, insertion)!, picture()));
    expect(shown(state)).toEqual(["First", "[picture]", ""]);
    state = state.apply(notePlace(state, insertion, null));
    expect(placeOf(state, insertion)).toBeNull();
  });

  it("goes between the blocks around its line when that line was deleted, and stays with a line that became another kind", () => {
    const insertion = {};
    const noted = (state: EditorState) => state.apply(notePlace(state, insertion, FIRST_LINE_END));
    const arrives = (state: EditorState) => shown(state.apply(insertAtPlace(state, placeOf(state, insertion)!, picture())));
    const between = noted(start("First", "", "Second", "Third"));
    expect(arrives(between.apply(between.tr.delete(FIRST_LINE_END, FIRST_LINE_END + 2)))).toEqual(["First", "[picture]", "", "Second", "Third"]);
    const typed = noted(start("First", "", "Second"));
    const heading = typed.apply(typed.tr.insertText("Typed", FIRST_LINE_END + 1).setBlockType(FIRST_LINE_END + 1, FIRST_LINE_END + 1, bodySchema.nodes.heading!, { level: 2 }));
    expect(arrives(heading)).toEqual(["First", "Typed", "[picture]", "", "Second"]);
  });

  it("takes the cursor along only for someone who waited on that line", () => {
    const waiting = start("First", "");
    const here = waiting.apply(waiting.tr.setSelection(TextSelection.create(waiting.doc, FIRST_LINE_END + 1)));
    expect(insertAtPlace(here, { at: FIRST_LINE_END, isGap: false }, picture()).selection.$from.parent.textContent).toBe("");
    const away = waiting.apply(waiting.tr.setSelection(TextSelection.create(waiting.doc, 3)));
    expect(insertAtPlace(away, { at: FIRST_LINE_END, isGap: false }, picture()).selection.from).toBe(3);
  });

  it("leaves the focus in another field and a video link being typed", async () => {
    let arrive: (item: object) => void = () => undefined;
    const plugin = insertPlugin({ upload: () => new Promise((resolve) => (arrive = resolve)) });
    let state = EditorState.create({ doc: bodySchema.node("doc", null, [line("First"), line()]), plugins: [plugin] });
    state = state.apply(state.tr.setSelection(TextSelection.create(state.doc, FIRST_LINE_END + 1)));
    const [holder, prose, title] = [new FakeElement("div"), new FakeElement("div"), new FakeElement("input")];
    holder.append(prose);
    body.append(holder, title);
    let focused = 0;
    let menu: { update: () => void } | null = null;
    const view = {
      get state() {
        return state;
      },
      dispatch: (tr: Parameters<EditorState["apply"]>[0]) => {
        state = state.apply(tr);
        menu?.update();
      },
      dom: Object.assign(prose, { parentElement: holder }),
      hasFocus: () => page.activeElement === prose,
      focus: () => (focused += 1),
      isDestroyed: false,
      coordsAtPos: () => ({ top: 0, bottom: 10 }),
    };
    page.activeElement = prose;
    menu = (plugin.spec as unknown as { view: (view: object) => { update: () => void } }).view(view);
    const button = (label: string) => holder.querySelectorAll("button").find((one) => one.getAttribute("aria-label") === label)!;
    const form = holder.querySelector(".ed-ins-embed")!;
    const upload = async (meanwhile: () => void) => {
      button("Insert").click();
      button("Upload a file").click();
      meanwhile();
      arrive({ url: "/media/a.jpg", alt: "", mime: "image/jpeg", filename: "a.jpg" });
      await new Promise((resolve) => setTimeout(resolve, 5));
    };
    await upload(() => (page.activeElement = title));
    expect([shown(state).includes("[picture]"), focused]).toEqual([true, 0]);

    page.activeElement = prose;
    await upload(() => button("Embed a video link").click());
    expect(form.hidden).toBe(false);
    button("Close insert menu").click();
    // Someone typing the link keeps the focus.
    focused = 0;
    await upload(() => {
      button("Embed a video link").click();
      page.activeElement = form.querySelector("input");
    });
    expect([form.hidden, focused]).toEqual([false, 0]);
    page.activeElement = prose;
    button("Close insert menu").click();

    // Another copy of the text was loaded meanwhile: the file belongs to the one it replaced.
    await upload(() => (state = EditorState.create({ doc: bodySchema.node("doc", null, [line("Earlier")]), plugins: [plugin] })));
    expect(shown(state)).toEqual(["Earlier"]);

    state = EditorState.create({ doc: bodySchema.node("doc", null, [line("First"), line()]), plugins: [plugin] });
    state = state.apply(state.tr.setSelection(TextSelection.create(state.doc, FIRST_LINE_END + 1)));
    menu.update();
    await upload(() => undefined);
    expect([focused > 0, button("Insert") !== undefined]).toEqual([true, true]);
  });
});
