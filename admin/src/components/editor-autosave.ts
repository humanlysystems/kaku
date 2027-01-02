// Autosave (docs/design.md, "Editor and content format"): two seconds after typing stops, the working
// copy is sent with the version it was based on. A save that lost the race comes back as 409
// stale_version and the editor offers to compare; nothing is retried behind the person's back.

import { api, ApiError } from "../api";
import { workChanged } from "../idle";

/** Same value as AUTOSAVE_DELAY_MS on the server's config. */
export const AUTOSAVE_DELAY_MS = 2_000;

export type SaveState = "saved" | "pending" | "saving" | "failed" | "conflict";

export interface AutosaveOptions {
  entryId: string;
  version: number;
  /** Everything the save sends except the version. Called once per save. */
  collect: () => Record<string, unknown>;
  onState: (state: SaveState) => void;
  /** One save reached the server. */
  onSaved: () => void;
  onConflict: () => void;
  onError: (error: unknown) => void;
}

export class Autosave {
  version: number;
  private state: SaveState = "saved";
  private dirty = false;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private inFlight: Promise<void> | null = null;
  /** Settles once a step that gives the entry a new version is over; saves wait for it. */
  private step: Promise<unknown> | null = null;
  /** The editor was left: what it still held was given up, so no save starts any more. */
  private disposed = false;

  constructor(private readonly options: AutosaveOptions) {
    this.version = options.version;
  }

  get current(): SaveState {
    return this.state;
  }

  /** True while anything typed is not yet on the server. */
  get unsaved(): boolean {
    return this.dirty || this.inFlight !== null || this.state === "failed" || this.state === "conflict";
  }

  private setState(state: SaveState): void {
    this.state = state;
    this.options.onState(state);
  }

  /** Something changed: save two seconds after the last change. */
  changed(): void {
    workChanged();
    this.dirty = true;
    if (this.state === "conflict") return;
    this.setState("pending");
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.save(), AUTOSAVE_DELAY_MS);
  }

  private save(): Promise<void> {
    if (this.inFlight) return this.inFlight;
    if (this.disposed || !this.dirty || this.step || this.state === "conflict") return Promise.resolve();
    this.dirty = false;
    this.setState("saving");
    this.inFlight = api
      .put<{ version: number; updatedAt: string }>(`/entries/${this.options.entryId}`, { ...this.options.collect(), version: this.version })
      .then((result) => {
        this.version = result.version;
        this.options.onSaved();
        this.setState(this.dirty ? "pending" : "saved");
      })
      .catch((error: unknown) => {
        this.dirty = true;
        if (error instanceof ApiError && error.status === 409 && error.body.code === "stale_version") {
          this.setState("conflict");
          this.options.onConflict();
        } else {
          this.setState("failed");
          this.options.onError(error);
        }
      })
      .finally(() => {
        this.inFlight = null;
        // Typing during the request left a newer copy waiting; send it once this one is done.
        if (this.dirty && this.state === "pending") {
          clearTimeout(this.timer);
          void this.save();
        }
      });
    return this.inFlight;
  }

  /** Saves now (Cmd+S, before publishing or leaving). Resolves true when everything is saved. */
  async flush(): Promise<boolean> {
    clearTimeout(this.timer);
    // A save that finishes while typing was going on starts the next one itself, so one await is not
    // enough: keep waiting until nothing is in flight and nothing is left, or a save failed.
    // A failed save before the flush is tried again once; a failure during the flush ends it.
    for (let failures = 0; ; ) {
      if (this.inFlight) await this.inFlight;
      else if (this.step) await this.step;
      else if (this.disposed || !this.dirty || this.state === "conflict" || failures > 0) break;
      else await this.save();
      if (this.state === "failed") failures++;
    }
    return !this.dirty && this.state === "saved";
  }

  /**
   * Runs a step that gives the entry a new version, such as publishing. A save sent meanwhile would carry the
   * old version and come back as a conflict, so what is typed during the step is saved after it.
   */
  async during<T extends { version: number }>(action: (version: number) => Promise<T>): Promise<T> {
    const running = action(this.version);
    this.step = running.then(
      () => undefined,
      () => undefined,
    );
    try {
      const result = await running;
      this.version = result.version;
      return result;
    } finally {
      this.step = null;
      if (this.dirty && this.state === "pending") {
        clearTimeout(this.timer);
        void this.save();
      }
    }
  }

  /** After a conflict is settled: continue from `version`, with or without this copy still to send. */
  resume(version: number, keepChanges: boolean): void {
    this.version = version;
    this.dirty = keepChanges;
    this.setState(keepChanges ? "pending" : "saved");
  }

  dispose(): void {
    this.disposed = true;
    clearTimeout(this.timer);
  }
}
