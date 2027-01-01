// Addresses typed for a link or a video while another text takes the place of the one they were for. ProseMirror's
// view needs a browser, so a plain stand-in holds the state and draws the plugins' own parts.

import { type EditorState, type Plugin, TextSelection } from "prosemirror-state";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { FakeElement, FakeEvent, installFakeDocument } from "./fake-dom";
import { plain } from "./body";

const { body } = installFakeDocument();
Object.assign((globalThis as unknown as { document: object }).document, { querySelector: () => null, querySelectorAll: () => [], activeElement: null });
Object.assign(globalThis, { HTMLElement: FakeElement, window: globalThis, ResizeObserver: class { observe() {} disconnect() {} } });

/** What the stand-in shares with the tests. */
interface View {
  state: EditorState;
  updateState(state: EditorState): void;
}
const views: View[] = [];
vi.mock("prosemirror-view", async (original) => ({
  ...(await original<object>()),
  EditorView: class {
    state: EditorState;
    dom = new FakeElement("div");
    private readonly drawn: { update?(view: unknown, before: EditorState): void }[];
    constructor(mount: FakeElement, props: { state: EditorState }) {
      this.state = props.state;
      mount.appendChild(this.dom);
      Object.assign(this.dom, { parentElement: mount });
      views.push(this);
      this.drawn = this.state.plugins.flatMap((plugin: Plugin) => (plugin.spec.view ? [plugin.spec.view(this as never)] : []));
    }
    dispatch = () => undefined;
    updateState(state: EditorState): void {
      const before = this.state;
      this.state = state;
      for (const one of this.drawn ?? []) one.update?.(this, before);
    }
    hasFocus = () => false;
    focus = () => undefined;
    coordsAtPos = () => ({ top: 0, bottom: 0, left: 0, right: 0 });
  },
}));

const labelled = (root: FakeElement, label: string) => root.querySelectorAll("button").find((one) => one.getAttribute("aria-label") === label)!;
const selectAll = (view: View) => view.updateState(view.state.apply(view.state.tr.setSelection(TextSelection.create(view.state.doc, 1, 5))));

beforeEach(() => {
  views.length = 0;
  Object.assign(FakeElement.prototype, { getBoundingClientRect: () => ({ top: 0, left: 0, width: 0 }) });
});

describe("an address being typed", () => {
  it("goes with the note it was for", async () => {
    const { createNoteEditor } = await import("#admin/components/note-editor");
    const editor = createNoteEditor({ labelId: "a", describedBy: "b", onChange: () => undefined });
    const element = editor.element as FakeElement;
    editor.load(plain("The first note"));
    selectAll(views[0]!);
    labelled(element, "Link").click();
    const form = element.querySelector("form")!;
    const field = form.querySelector("input")!;
    field.value = "https://old.example";
    field.dispatchEvent(new FakeEvent("input"));
    expect([form.hidden, "unsent" in field.dataset]).toEqual([false, true]);
    editor.load(plain("Another note"));
    expect([form.hidden, "unsent" in field.dataset, element.querySelector(".note-toolbar")!.hidden]).toEqual([true, false, false]);
  });

  it("goes with the post it was for, for a link and for a video", async () => {
    const { createProseEditor } = await import("#admin/components/editor-prosemirror");
    const { bubbleFor } = await import("#admin/components/editor-bubble");
    const mount = new FakeElement("div");
    body.appendChild(mount);
    const editor = createProseEditor({ mount, body: plain("The first text"), label: "Text", sources: {}, onChange: () => undefined });
    selectAll(views[0]!);
    bubbleFor(editor.view as never)!.toggleLink();
    const [link, video] = [mount.querySelector(".ed-bubble-link")!, mount.querySelector(".ed-ins-embed")!];
    expect(link.hidden).toBe(false);
    editor.load(plain("Another text"));
    expect(link.hidden).toBe(true);
    labelled(mount, "Embed a video link").click();
    expect(video.hidden).toBe(false);
    const url = video.querySelector("input")!;
    url.value = "https://old.example/video";
    editor.load(plain("A third text"));
    expect(video.hidden).toBe(true);
    expect(url.value).toBe("");
  });
});
