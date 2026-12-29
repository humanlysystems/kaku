// Every field each template receives, with what it holds and an example. The checker reads this to
// refuse a placeholder no template is ever given (and to suggest the nearest name), and
// ./reference.ts writes it out as the theme reference. ./data.ts builds the values; a test checks
// that the two agree. Two parts depend on the theme: `options` lists its theme.json options, and
// `section.uses` its layouts and their choices.

import type { ThemeManifest } from "../render/types";

export type ScalarType = "text" | "html" | "number" | "boolean" | "date" | "url";

export type FieldSchema =
  | { type: ScalarType; about: string; example: string; optional?: boolean }
  | { type: "object"; about: string; fields: Record<string, FieldSchema>; optional?: boolean; entry?: boolean }
  | { type: "list"; about: string; item: FieldSchema; optional?: boolean };

export type ObjectSchema = Extract<FieldSchema, { type: "object" }>;

/** The templates a theme may hold. docs/design.md, "What a theme is made of". */
export const TEMPLATE_NAMES = ["base", "home", "post", "page", "project", "note", "list", "notes", "tag", "author", "search", "not-found"] as const;
export type TemplateName = (typeof TEMPLATE_NAMES)[number];

export const REQUIRED_TEMPLATES: readonly TemplateName[] = ["base", "home", "post", "list", "not-found"];

/** A missing template falls back the way WordPress's do: project, page and note to post; notes, tag, author and search to list. */
export const TEMPLATE_FALLBACK: Partial<Record<TemplateName, TemplateName>> = { project: "post", page: "post", note: "post", notes: "list", tag: "list", author: "list", search: "list" };

const scalar = (type: ScalarType) => (about: string, example: string, optional = false): FieldSchema => ({ type, about, example, ...(optional ? { optional } : {}) });
const text = scalar("text");
const html = scalar("html");
const number = scalar("number");
const yesNo = scalar("boolean");
const date = scalar("date");
const url = scalar("url");
const group = (about: string, fields: Record<string, FieldSchema>, optional = false): ObjectSchema => ({ type: "object", about, fields, ...(optional ? { optional } : {}) });
const list = (about: string, item: FieldSchema): FieldSchema => ({ type: "list", about, item });

const image = (about: string) =>
  group(
    about,
    {
      url: url("The file's address.", "/media/2f9c1a.jpg"),
      alt: text("The description the owner wrote for it; empty for a decorative picture.", "The kitchen window at seven"),
      width: number("Its width in pixels; empty when unknown.", "1600", true),
      height: number("Its height in pixels; empty when unknown.", "1067", true),
      hasSize: yesNo("True when both width and height are known.", "true"),
      srcset: text("The smaller WebP copies for srcset; empty when there are none.", "/media/2f9c1a-800.webp 800w, /media/2f9c1a-1600.webp 1600w"),
    },
    true,
  );

const link = (about: string, label: string, address: string, optional = false) => group(about, { label: text("The link's text.", label), url: url("Its address.", address) }, optional);

/** An author's public profile, on an entry and on their author page (Your account › Profile). */
function authorFields(): Record<string, FieldSchema> {
  return {
    name: text("The author's display name.", "Sam Lee"),
    url: url("Their author page, listing their posts.", "/author/sam-lee"),
    photo: image("Their profile photo; empty when none is set."),
    bio: text("Their short bio, up to 200 characters; empty when none is written.", "I write about habits, small tools and the things that make a day work."),
    website: group("Their website; empty when none is set.", { label: text("The address without https:// or a trailing slash, for the link's text.", "samlee.example"), url: url("The full address.", "https://samlee.example") }, true),
    social: list("Their social profiles.", group("One profile.", { label: text("The network's name.", "GitHub"), url: url("The profile's address.", "https://github.com/example"), network: text("The network's key.", "github") })),
  };
}

const menuItem = (about: string, fields: Record<string, FieldSchema> = {}): ObjectSchema =>
  group(about, {
    label: text("The link's text.", "Writing"),
    url: url("Its address.", "/blog"),
    ariaCurrent: text('"page" when it is the page being shown, "true" when the page belongs to the list it leads to, else empty. Write it as aria-current.', "page"),
    ...fields,
  });

const headerLink = menuItem("One header menu link.", {
  hasChildren: yesNo("True when the link has sub-items.", "false"),
  children: list("Its sub-items; the header menu holds one level.", menuItem("One sub-item.")),
});

/** An entry's fields. The reference lists them once, under "An entry". */
export function entrySchema(about: string, optional = false): ObjectSchema {
  return { ...entryGroup(about, optional), entry: true };
}

function entryGroup(about: string, optional: boolean): ObjectSchema {
  return group(
    about,
    {
      title: text("The title.", "Notes on slow mornings"),
      subtitle: text("The subtitle; empty when there is none.", "A small habit"),
      url: url("The entry's address.", "/notes-on-slow-mornings"),
      excerpt: text("The excerpt, used as the opening short answer; in a section's list it is empty when the section hides excerpts.", "Why I keep the first hour of the day for the kettle."),
      html: html("The body, already made safe; placed as it is.", "<p>Most mornings…</p>"),
      htmlPhotoBesideQuote: html('The body with each photo taller than it is wide that follows a quote wrapped with that quote in <div class="beside">, for a theme that sets the photo beside it.', '<div class="beside"><blockquote>…</blockquote><figure class="photo-block photo-tall">…</figure></div>'),
      htmlPhotoBesideText: html('The same for a tall photo that follows a plain paragraph.', '<div class="beside"><p>…</p><figure class="photo-block photo-tall">…</figure></div>'),
      cover: image("The cover photo; in a section's list it is empty when the section hides covers. A project's cover is its icon; in a photo layout's list it is the project's cover photo, else its first gallery photo, else its icon."),
      coverFull: yesNo("True when a post asks for its cover across the page.", "true"),
      coverInline: yesNo("True when a post asks for its cover inside the text column.", "false"),
      coverCaption: text("The line under the cover on the post's own page; empty when there is none.", "The kitchen window at seven, before anyone else is up."),
      pageWidth: text("A page's reading width: standard, wide or full.", "standard"),
      publishedAt: date("When it was published, as an ISO date. Format it with the date helper. In a section's list it is empty when the section hides dates.", "2026-12-18T09:00:00.000Z", true),
      updatedAt: date("When it was last updated.", "2026-12-19T10:30:00.000Z"),
      updatedLater: yesNo("True when it was updated on a later day than it was published.", "true"),
      author: text("The author's name, else the owner's, else the site title.", "Sam Lee"),
      readingMinutes: number("Minutes to read it.", "4"),
      tags: list("Its tags that have a page.", link("One tag.", "mornings", "/tag/mornings")),
      category: group("Its category; empty when it has none.", { name: text("The category's name.", "Notes") }, true),
      isPost: yesNo("True for a post.", "true"),
      isPage: yesNo("True for a page.", "false"),
      isProject: yesNo("True for a project.", "false"),
      isNote: yesNo("True for a note. A note has no title of its own: its title is its opening words, for a link's label or the page's <title>.", "false"),
      isPhotoPost: yesNo("True for a post whose Format is Photo: show its photos large, and in lists its cover with no excerpt. Its cover is then its first photo when it has none of its own.", "false"),
      photoCount: number("Photos in its body, images and gallery photos together.", "6"),
      pinned: yesNo("True when the owner pinned it.", "false"),
      authorProfile: group("The author's public profile; empty for an author no longer on the site and for the privacy policy.", { ...authorFields(), showBox: yesNo('True when the author has "Show my author box on posts" on; draw the box after the post only then.', "true") }, true),
      contents: list("A post's contents list: its top-level headings, each linking to #id. Empty unless the post has enough headings and its Publish step leaves the list on. Place {{> kaku/contents}} to draw it.", group("One heading.", { id: text("The heading's id, for a link to #id.", "choosing-the-notebook"), text: text("The heading's text.", "Choosing the notebook") })),
      project: group(
        "A project's own fields; empty for posts and pages.",
        {
          line: text("Its one-line description; in a section's list it is empty when the section hides descriptions.", "A tiny tool for daily notes."),
          group: text("The group it is listed under; empty when it has none.", "Making now"),
          status: text("Active, Paused or Archived; Active when no known status is set. In a section's list it is empty when the section hides the status.", "Active"),
          knownStatus: text("Active, Paused or Archived as the owner set it; empty when no known status is set.", "Paused"),
          links: list("Its links.", link("One link.", "Source", "https://example.com/source")),
          ownPage: yesNo("True when the project has a page of its own.", "true"),
          url: url("Its own page, or its section's list when it has none.", "/notes-tool"),
          list: link("The projects list it belongs to, for a link back from its page; empty when no section lists projects.", "Projects", "/projects", true),
          year: text("The year the owner gave it; empty when none.", "2026"),
          kind: text("What kind of work it is; empty when none.", "Furniture"),
          kindYear: text("Kind and year together, as a card shows them; empty when both are.", "Furniture, 2026"),
          client: text("Who it was for; empty when none. Show it only on the project's own page.", "A small bakery"),
          role: text("What the owner did; empty when none. Show it only on the project's own page.", "Design and build"),
          hasDetails: yesNo("True when any of year, kind, client and role is set.", "true"),
          photos: number("How many photos its gallery holds; 0 when it has none.", "6"),
          gallery: html("Its photos as a gallery, already made safe; empty when it has none. Each photo opens full screen.", '<div class="gallery gallery-grid">…</div>'),
        },
        true,
      ),
      listNumber: text("Its place in the list it is shown in, as two digits from 01 on each page, for a theme that numbers rows; empty outside a list.", "01"),
      sectionLink: group(
        "The section it is listed in, for a link back to the list; empty for pages.",
        { label: text("The section's name.", "Writing"), url: url("The list's address.", "/blog"), nameInSentence: text('The name as it reads inside a sentence, as in "All writing".', "writing") },
        true,
      ),
    },
    optional,
  );
}

function sectionSchema(manifest: ThemeManifest): ObjectSchema {
  const uses: Record<string, FieldSchema> = {};
  for (const layout of manifest.layouts) {
    uses[layout.id] = yesNo(`True when the section uses the ${layout.label} layout.`, "true");
    for (const [name, values] of Object.entries(layout.options ?? {})) for (const value of values) uses[`${name}-${value}`] = yesNo(`True when the ${layout.label} layout's ${name} is ${value}.`, "false");
  }
  return group("The section: a list of posts or of projects.", {
    name: text("The section's name.", "Writing"),
    nameInSentence: text('The name as it reads inside a sentence, as in "All writing".', "writing"),
    url: url("The list's address.", "/blog"),
    description: text("The line under the list's title; empty when there is none.", "Essays and notes, newest first."),
    isPosts: yesNo("True for a list of posts.", "true"),
    isProjects: yesNo("True for a list of projects.", "false"),
    layout: text("The layout in use: the section's own when the theme offers it, else the theme's first.", manifest.layouts[0]?.id ?? "list"),
    total: number("Entries the section lists, across every page.", "23"),
    feedUrl: url("The section's own Atom feed.", "/blog/feed.xml"),
    uses: group("One yes/no per layout and per layout choice in theme.json; the ones in use are true.", uses),
    showCovers: yesNo("The section's Layouts switch for covers (or project icons).", "true"),
    showExcerpts: yesNo("The switch for excerpts (or projects' one-line descriptions).", "true"),
    showDates: yesNo("The switch for dates.", "true"),
  });
}

const entries = (about: string) => list(about, entrySchema("One entry."));

/** A home block of latest entries, with the cuts a front page commonly makes. */
function latestSchema(manifest: ThemeManifest, about: string): ObjectSchema {
  return group(
    about,
    {
      section: sectionSchema(manifest),
      entries: entries("The entries, pinned ones first, then newest first. A cover is empty when the section hides covers."),
      pinned: entries("The pinned entries among them, in the owner's order."),
      years: list("The entries that are not pinned, under their years.", group("One year.", { year: text("The year.", "2026"), entries: entries("Its entries.") })),
      first: entrySchema("The first entry, for a lead story.", true),
      afterFirst: entries("The entries after the first."),
      firstThree: entries("The first three entries, for a row of lead cards."),
      afterThree: entries("The entries after the first three."),
      isLead: yesNo("True on the lead block, the first latest block that has entries.", "true"),
      onlyPhotos: yesNo("True when every entry shown is photos alone, as a gallery is.", "false"),
      besideIntro: yesNo("True when this block's one entry is the intro's story, for a theme that leaves the block out.", "false"),
    },
    true,
  );
}

const listSchema = group("The entries on this page of the list.", {
  entries: entries("The entries, in the list's order."),
  pinned: entries("The pinned entries a section list or the notes list puts first, to draw as their own group before the years. Empty on other lists."),
  years: list("The entries under their years, without the ones in pinned.", group("One year.", { year: text("The year, in the site's time zone.", "2026"), entries: entries("Its entries.") })),
  groups: list("The same entries under their project groups; posts form one group with no name.", group("One group.", { name: text("The group's name; empty for entries with no group.", "Making now"), number: number("Its place among the groups, counting from 0.", "0"), entries: entries("Its entries.") })),
  total: number("Entries in the whole list, across every page.", "14"),
  pagination: group("Where this page sits in the list.", {
    page: number("This page's number.", "2"),
    pages: number("How many pages the list has.", "3"),
    paged: yesNo("True when the list has more than one page.", "true"),
    newer: url("The page of newer entries; empty on the first page.", "/blog", true),
    older: url("The page of older entries; empty on the last page.", "/blog/page/3", true),
  }),
});

function optionsSchema(manifest: ThemeManifest): ObjectSchema {
  const fields: Record<string, FieldSchema> = {};
  for (const option of manifest.options ?? []) fields[option.name] = typeof option.values[0] === "boolean" ? yesNo(option.label, String(option.values[0])) : text(`${option.label}: ${option.values.join(", ")}.`, String(option.values[0] ?? ""));
  return group("The theme's own options from theme.json, at their first values.", fields);
}

function commonFields(manifest: ThemeManifest): Record<string, FieldSchema> {
  return {
    site: group("The site.", {
      title: text("The site's title.", "Your Site"),
      tagline: text("The tagline; empty when there is none.", "Notes and projects"),
      language: text("The site language.", "en"),
      ownerName: text("The owner's name; empty when none is set.", "Sam Lee"),
      displayName: text("The owner's name, else the site title.", "Sam Lee"),
      initials: text("One or two capital letters from the site title, for a round site mark.", "YS"),
      icon: image("The site icon; empty when none is set."),
      social: list("The owner's social profiles, when Appearance › Menus shows them; else empty.", group("One profile.", { label: text("The network's name.", "GitHub"), url: url("The profile's address.", "https://github.com/example"), network: text("The network's key.", "github") })),
      feedUrl: url("The Atom feed.", "/feed.xml"),
      privacyLink: group("The Privacy link for the footer while the policy is on and the footer menu does not link it already.", { label: text("The link's text.", "Privacy"), url: url("Its address.", "/privacy") }, true),
      footerText: text("The footer text from Appearance › Menus; empty when the owner left it empty.", "© Sam Lee"),
      year: number("The current year, for a copyright line.", "2026"),
      showCredit: yesNo("The Built with Kaku switch.", "true"),
      showReadingTime: yesNo("The Settings › Reading switch for reading time on posts.", "true"),
      tags: list(
        "Every tag in use on the site, in alphabetical order, with how many published posts, notes and projects carry it.",
        group("One tag.", { label: text("The tag's name.", "walking"), url: url("Its archive's address.", "/tag/walking"), count: number("Published posts, notes and projects with this tag.", "9"), ariaCurrent: text('"page" on that tag\'s own archive, else empty. Write it as aria-current.', "") }),
      ),
    }),
    menus: group("The two menus. Links that are not safe addresses are already left out.", {
      header: list("The header menu.", headerLink),
      footer: list("The footer menu, always flat.", menuItem("One footer menu link.")),
      headerShown: yesNo("True when the header menu is on and holds links.", "true"),
      footerIsMain: yesNo("True when the footer menu is the site's navigation: the header menu is off or empty. Label its nav Main.", "false"),
      footerOnly: list("The footer menu's links to the site's own pages that the header menu leaves out, such as a contact page.", menuItem("One link.")),
      footerContact: group("The contact page's link among footerOnly; empty when it is not there.", { label: text("The link's text.", "Contact"), url: url("Its address.", "/contact"), ariaCurrent: text('"page" on the contact page, else empty.', "") }, true),
    }),
    options: optionsSchema(manifest),
    page: group("The page being drawn.", {
      path: text("Its path.", "/notes-on-slow-mornings"),
      menuNumber: text("Its place in the menus as two digits, for a numbered heading: the header menu's links, then footerOnly. Every page of a list takes the list's number. Empty when no menu links it.", "02"),
    }),
  };
}

const entryPageFields = (): Record<string, FieldSchema> => ({
  entry: entrySchema("The post, page, project or note being shown."),
  related: group("Entries around it.", {
    older: entrySchema("The next older post in its section, the next older note, or the next project; empty when there is none.", true),
    newer: entrySchema("The next newer post or note, or the previous project; empty when there is none.", true),
    latest: entries("Up to three other recent posts from the same section, newest first; empty for pages and projects."),
    number: text("A project's place in its list as two digits; empty for posts and pages.", "03"),
  }),
  comments: group("The post's or note's comments, when it has them on; empty otherwise. Place {{> kaku/comments}} to draw them.", { count: number("Comments shown.", "2"), open: yesNo("False once the post no longer takes comments.", "true") }, true),
  share: group("The share buttons, when Settings › Reading shows them on this entry; empty otherwise. Place {{> kaku/share}} where they go.", { underTitle: yesNo("True when they go under the title.", "false"), belowPost: yesNo("True when they go below the post.", "true") }, true),
  support: group("The support button, when Integrations puts it at the end of every post; empty otherwise.", { url: url("Its address.", "https://example.com/support"), buttonText: text("Its text.", "Buy me a coffee"), provider: text("The service, for a class name.", "kofi") }, true),
  contactForm: yesNo("True on the contact page while the contact form is on. Place {{> kaku/contact-form}} to draw it.", "false"),
  policyPage: yesNo("True on the privacy policy Kaku writes.", "false"),
});

/** The fields one template receives in this theme. */
export function templateSchema(name: TemplateName, manifest: ThemeManifest): ObjectSchema {
  const common = commonFields(manifest);
  switch (name) {
    case "base":
      return group("The frame around every page.", { ...common, content: html("The page drawn by its own template. Place it inside <main>.", "<article>…</article>") });
    case "home":
      return group("The home page.", {
        ...common,
        home: group("The home page's blocks, in the order Settings › Reading sets.", {
          hasIntro: yesNo("True when one of the blocks is the intro.", "true"),
          lead: latestSchema(manifest, "The lead block: the first latest block that has entries, for a theme that opens the page with it; empty when there is none."),
          tags: list("The tags of the posts the latest blocks show, each once, in the order they first appear; at most 12.", link("One tag.", "mornings", "/tag/mornings")),
          blocks: list(
            "The blocks. Exactly one of intro, latest, projects, page and notes is set on each.",
            group("One block.", {
              number: number("Its place on the page, counting from 1.", "1"),
              sectionNumber: text("Its place among the blocks other than the intro, as two digits, for a theme that numbers them; empty on the intro.", "01"),
              intro: group(
                "The intro text block.",
                {
                  story: entrySchema("The one entry of the next block, when that block is a latest block other than the lead showing exactly one entry, for a theme that sets it beside the intro.", true),
                  paragraphs: list("Its paragraphs.", text("One paragraph.", "I write about mornings and make small tools.")),
                  quote: group("The first paragraph that is one quotation in quotation marks, for a theme that sets it apart; empty when there is none.", { text: text("The quotation, with its quotation marks.", "“Slow is a speed too.”"), by: text("Who said it: the words after a dash that follows the quotation; empty when there are none.", "Sam") }, true),
                  rest: list("The paragraphs other than the quotation.", text("One paragraph.", "I write about mornings and make small tools.")),
                },
                true,
              ),
              latest: latestSchema(manifest, "The latest entries from a section."),
              projects: group("The projects from a section.", { section: sectionSchema(manifest), entries: entries("The projects, in their own order. An icon is empty when the section hides them.") }, true),
              page: group("A page placed on the home page.", { entry: entrySchema("The page.") }, true),
              notes: group("The newest notes, a pinned one first.", { entries: entries("The notes."), url: url("The notes list.", "/notes") }, true),
            }),
          ),
        }),
      });
    case "post":
    case "page":
    case "project":
    case "note":
      return group(`The ${name} template. Also used for ${name === "post" ? "pages, projects and notes when the theme has no page.html, project.html or note.html" : "nothing else"}.`, { ...common, ...entryPageFields() });
    case "notes":
      return group("The notes list at /notes, one page of it, pinned notes first. Its section is named Notes. Without notes.html, list.html draws it.", { ...common, section: sectionSchema(manifest), list: listSchema });
    case "list":
      return group("A section's list, one page of it.", { ...common, section: sectionSchema(manifest), list: listSchema });
    case "author":
      return group("An author's page: their profile and their posts, one page of them. Without author.html, list.html draws it with the author's name as the section name.", { ...common, author: group("The author.", authorFields()), list: listSchema });
    case "search":
      return group(
        "The search page. Kaku draws it once per site version and writes the form and the results of each query into it. Without search.html, list.html draws it as a list named Search with no entries, with the form and results in place of {{> kaku/pagination}}.",
        {
          ...common,
          search: group("The search page's parts.", {
            results: html("The search form and, once there is a query, its results or the no-results note. Classes: search-form, search-field, search-results, search-result-meta, search-empty.", "<form class=\"search-form\">…</form>"),
            recent: group("The newest posts of the first posts section, to offer when a query finds nothing; empty when the site has none. Show it with CSS only beside .search-empty.", { section: sectionSchema(manifest), entries: entries("Up to three posts, newest first.") }, true),
          }),
        },
      );
    case "tag":
      return group("A tag's archive, one page of it.", { ...common, tag: group("The tag.", { name: text("The tag's name.", "mornings"), url: url("Its archive's address.", "/tag/mornings"), count: number("Published posts, notes and projects with this tag.", "14") }), list: listSchema });
    case "not-found":
      return group("The 404 page.", { ...common, notFound: group("Where a visitor with a broken link may have meant to go.", { sections: list("The menu's links to section lists.", group("One link.", { label: text("The link's text.", "Writing"), url: url("Its address.", "/blog"), nameInSentence: text("The text as it reads inside a sentence.", "writing") })) }) });
  }
}
