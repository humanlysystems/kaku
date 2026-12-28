// The public profile form (Account and UserProfileEdit mockups): photo, display name, bio, website,
// author page address, the author box switch and social links. Your account › Profile shows it for
// the person themselves, with their email; Manage a user shows it to an owner for someone else, with
// "Ben’s" in the hints. The server checks every field again (src/api/profiles.ts).

import { ApiError } from "../api";
import { controlRow, group, inputRow, switchRow } from "./settings-rows";
import { SOCIAL_PROFILES, socialMark } from "./settings-social";
import type { SocialNetwork } from "./settings-types";
import { isUploadingHere, type MediaItem, pickFiles, srcset, uploadFile } from "./upload";
import { busy, button, toast } from "./ui";
import { type Child, h, uid } from "../dom";
import { screenGuard } from "../router";
import { session } from "../session";
import { refreshRail } from "../shell";

export interface ProfileData {
  name: string;
  bio: string;
  website: string;
  social: Partial<Record<SocialNetwork, string>>;
  slug: string;
  path: string;
  showBox: boolean;
  photo: { id: string; url: string; variants: number[] } | null;
}

/** What a save sends to PUT /me/profile or /users/:id/profile. */
export interface ProfileSave {
  name: string;
  bio: string;
  website: string;
  social: Partial<Record<SocialNetwork, string>>;
  slug: string;
  showBox: boolean;
  photoMediaId: string | null;
}

/** The person the form is about: missing for your own profile, their first name for someone else's. */
export interface ProfileFormOptions {
  firstName?: string;
  /** Extra rows after Display name, such as Your account's Email row. */
  afterName?: Child;
  /** Owners only see where the site's own links live (Account mockup aside). */
  showsSiteLinksNote: boolean;
  onChange: () => void;
}

export interface ProfileForm {
  groups: HTMLElement[];
  read: () => ProfileSave;
  changed: () => boolean;
  /** Takes what was sent and stored as the form's new starting point; later edits still count as changes. */
  savedAs: (stored: ProfileSave) => void;
  /** Puts a server error next to its field; false when it names none of them. */
  showError: (error: unknown) => boolean;
  /** Waits for a photo on its way, so a save has it; false when it did not get there, which its own message says. */
  photoReady: () => Promise<boolean>;
  /** True while the bio is over its limit, as the counter says. */
  bioOver: () => boolean;
  focusBio: () => void;
}

const BIO_CHARS = 200;
const PHOTO_MIN_PIXELS = 400;
const PHOTO_TYPES = "image/jpeg,image/png,image/webp,image/avif";
const PHOTO_SIZE = "64px";

/** Shows a message under a control, marking the input, the way showFieldError does for plain fields. */
function markField(input: HTMLElement, holder: HTMLElement, message: string): void {
  for (const old of holder.querySelectorAll(".field-error")) old.remove();
  input.setAttribute("aria-invalid", "true");
  holder.append(h("span", { class: "field-error", role: "alert" }, message));
  input.focus();
}

function clearField(input: HTMLElement, holder: HTMLElement): void {
  input.removeAttribute("aria-invalid");
  for (const old of holder.querySelectorAll(".field-error")) old.remove();
}

/** The round photo, or the dashed "Photo" circle. The picture fades in once loaded and never shows a broken icon. */
function photoFrame(photo: ProfileData["photo"], owner?: string): HTMLElement {
  if (!photo) return h("span", { class: "acc-photo acc-photo-empty", role: "img", "aria-label": "No profile photo yet" }, "Photo");
  const frame = h("span", { class: "acc-photo acc-photo-frame" });
  const image = h("img", { src: photo.url, srcset: photo.variants.length ? srcset(photo) : undefined, sizes: photo.variants.length ? PHOTO_SIZE : undefined, alt: owner ? `${owner}’s profile photo` : "Your profile photo", width: 64, height: 64, decoding: "async" });
  image.addEventListener("load", () => image.classList.add("loaded"));
  image.addEventListener("error", () => frame.classList.add("acc-photo-failed"));
  frame.append(image);
  if (image.complete && image.naturalWidth > 0) image.classList.add("loaded");
  return frame;
}

/** Reads a picked file's size in the browser, so a photo that does not fit never reaches Media. */
async function photoProblem(file: File): Promise<string | null> {
  const fits = `Use a square photo, at least ${PHOTO_MIN_PIXELS} by ${PHOTO_MIN_PIXELS} pixels.`;
  try {
    const bitmap = await createImageBitmap(file);
    const { width, height } = bitmap;
    bitmap.close();
    return width >= PHOTO_MIN_PIXELS && height >= PHOTO_MIN_PIXELS && Math.abs(width - height) <= 1 ? null : fits;
  } catch {
    // A file the browser cannot read as a picture is not a photo either.
    return fits;
  }
}

function bioRow(value: string, onInput: () => void): { element: HTMLElement; input: HTMLTextAreaElement; over: () => boolean } {
  const id = uid("bio");
  const countId = uid("bio-count");
  const input = h("textarea", { id, class: ["inp", "acc-bio-input"], rows: 3, value, "aria-describedby": countId });
  const count = h("span", { id: countId, class: "acc-bio-count" });
  const problem = h("p", { class: "acc-bio-problem" });
  const over = () => input.value.trim().length > BIO_CHARS;
  const draw = () => {
    const length = input.value.trim().length;
    count.textContent = length > BIO_CHARS ? `${length} of ${BIO_CHARS}, ${length - BIO_CHARS} over` : `${length} of ${BIO_CHARS}`;
    count.classList.toggle("acc-bio-count-over", over());
    if (over()) input.setAttribute("aria-invalid", "true");
    else input.removeAttribute("aria-invalid");
    problem.textContent = over() ? `Shorten the bio to ${BIO_CHARS} characters to save.` : "";
  };
  input.addEventListener("input", () => {
    draw();
    onInput();
  });
  draw();
  const element = h("div", { class: ["set-row", "acc-bio-row"] }, h("span", { class: "acc-bio-head" }, h("label", { for: id }, "Bio"), count), input, problem);
  return { element, input, over };
}

function socialRow(network: SocialNetwork, value: string): { element: HTMLElement; input: HTMLInputElement; control: HTMLElement } {
  const profile = SOCIAL_PROFILES.find((item) => item.network === network)!;
  const input = h("input", { class: "set-affix-input", type: "text", value, placeholder: "Not set", "aria-label": `${profile.label} profile`, autocomplete: "off" });
  const control = h("span", { class: ["set-control", "set-control-wide"] }, h("span", { class: "set-affix" }, profile.prefix ? h("span", { class: "set-affix-prefix" }, profile.prefix) : null, input));
  return { element: h("div", { class: "set-row" }, h("span", { class: "set-social-name" }, socialMark(network), profile.label), control), input, control };
}

function slugRow(slug: string, hint: string): { element: HTMLElement; input: HTMLInputElement; control: HTMLElement } {
  const host = new URL(session.config?.siteOrigin ?? location.origin).host;
  const input = h("input", { class: "set-affix-input", type: "text", value: slug, "aria-label": "Author page address", autocomplete: "off", spellcheck: false });
  const box = h("span", { class: "set-affix" }, h("span", { class: "set-affix-prefix" }, `${host}/author/`), input);
  const element = controlRow("Author page address", hint, input, { shown: box });
  return { element, input, control: element.querySelector(".set-control")! };
}

/** Builds the Profile, Author page and Social links groups. */
export function profileForm(initial: ProfileData, options: ProfileFormOptions): ProfileForm {
  const first = options.firstName;
  const whose = first ? `${first}’s` : "your";
  let photo = initial.photo;
  /** A photo on its way, until the form has it; false when it does not get there. */
  let uploading: Promise<boolean> | null = null;
  const photoReady = () => (uploading ?? Promise.resolve(true)).catch(() => false);
  const photoHolder = h("span", { class: "acc-photo-holder" }, photoFrame(photo, first));
  const photoRow = h("div", { class: "set-row" });
  const takePhoto = async (file: File, stillHere: () => boolean): Promise<boolean> => {
    const problem = await photoProblem(file);
    if (!stillHere()) return false;
    if (problem) {
      markField(upload, photoRow, problem);
      return false;
    }
    clearField(upload, photoRow);
    const media = await uploadFile(file, { place: "library" });
    void refreshRail();
    if (!stillHere()) return false;
    photo = { id: media.id, url: media.url, variants: media.variants };
    photoHolder.replaceChildren(photoFrame(photo, first));
    options.onChange();
    toast("Photo uploaded. Save changes to use it.");
    return true;
  };
  const upload: HTMLButtonElement = button(
    "Upload photo",
    () => {
      const stillHere = screenGuard();
      // The button is busy only once a file was chosen: a browser may not say that its file dialog was cancelled.
      void pickFiles(false, PHOTO_TYPES).then(([file]) => {
        if (!file || !stillHere()) return;
        uploading = takePhoto(file, stillHere).finally(() => (uploading = null));
        void busy(upload, () => uploading!);
      });
    },
    { kind: "btn2" },
  );
  photoRow.append(
    h("span", { class: "acc-photo-label" }, photoHolder, h("span", { class: "set-label" }, h("span", {}, "Profile photo"), h("span", { class: "set-hint" }, `Square, at least ${PHOTO_MIN_PIXELS} by ${PHOTO_MIN_PIXELS} pixels. Shown on ${whose} author page and author box.`))),
    upload,
  );

  const name = inputRow("Display name", "Shown on posts, in the author box and on the author page", initial.name, { max: 100, autocomplete: first ? "off" : "name" });
  const bio = bioRow(initial.bio, options.onChange);
  const website = inputRow("Website", "A link shown with the bio", initial.website, { type: "url", max: 300, placeholder: "https://", autocomplete: first ? "off" : "url" });
  const slug = slugRow(initial.slug, `Lists ${whose} published posts. Lowercase letters, numbers and hyphens.`);
  const box = switchRow(first ? `Show ${first}’s author box on posts` : "Show my author box on posts", "Photo, name, bio and links after the text of each post", initial.showBox);
  const social = SOCIAL_PROFILES.map((profile) => ({ network: profile.network, ...socialRow(profile.network, initial.social[profile.network] ?? "") }));
  for (const input of [name.input, website.input, slug.input, box.input, ...social.map((row) => row.input)]) input.addEventListener("input", options.onChange);

  const read = (): ProfileSave => ({
    name: name.input.value.trim(),
    bio: bio.input.value.trim(),
    website: website.input.value.trim(),
    social: Object.fromEntries(social.map((row) => [row.network, row.input.value.trim()]).filter(([, value]) => value)),
    slug: slug.input.value.trim().toLowerCase(),
    showBox: box.input.checked,
    photoMediaId: photo?.id ?? null,
  });
  let before = JSON.stringify({ ...read(), photoMediaId: initial.photo?.id ?? null });

  const fields: Record<string, { input: HTMLElement; holder: HTMLElement }> = {
    name: { input: name.input, holder: name.element.querySelector(".set-control")! },
    website: { input: website.input, holder: website.element.querySelector(".set-control")! },
    slug: { input: slug.input, holder: slug.control },
    photo: { input: upload, holder: photoRow },
    ...Object.fromEntries(social.map((row) => [`social.${row.network}`, { input: row.input, holder: row.control }])),
  };
  const showError = (error: unknown): boolean => {
    // The form left the page with its screen, so the caller shows the message.
    if (!name.element.isConnected) return false;
    if (error instanceof ApiError && error.field === "bio") return (bio.input.focus(), true);
    const field = error instanceof ApiError && error.field ? fields[error.field] : undefined;
    if (!field || !(error instanceof Error)) return false;
    markField(field.input, field.holder, error.message);
    return true;
  };

  const ownerLinksNote = options.showsSiteLinksNote ? " The site’s own links stay in Settings › General." : "";
  const groups = [
    group("Profile", [photoRow, name.element, options.afterName, bio.element, website.element]),
    group(
      "Author page",
      [slug.element, box.element],
      first ? `${first} sees the same fields on the Profile tab of Your account and can change them. Saving here is recorded in the audit log under your name.` : "Your author page stays at this address even with the author box off. Bylines on your posts link to it.",
    ),
    group("Social links", social.map((row) => row.element), first ? `Shown on ${first}’s author page and in their author box. Empty ones are left out.` : `Shown on your author page and in your author box. Empty ones are left out.${ownerLinksNote}`),
  ];
  return { groups, read, changed: () => uploading !== null || isUploadingHere() || JSON.stringify(read()) !== before, savedAs: (stored) => void (before = JSON.stringify(stored)), showError, photoReady, bioOver: bio.over, focusBio: () => bio.input.focus() };
}
