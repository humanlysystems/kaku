# Kaku theme designs

These are the screen designs for the bundled public themes: Minimal, Night, Iki, Ma, Satori, Wall, Stage, Gazette, Front Page, Interview, Reference, Journal, Panel, Initial, Rail, Folio, Index, Tack, Graphite, Square, Byline, Facet, Dusk, Desk, Margin, Spread, Totem, Pane, Patch, Leaf, Silver, Postcard, Trail, Folder, Mount, Quire, Corridor, Arcana and Dashline. The admin screens are in [the folder above](../README.md), and the behaviour behind both is described in [the design document](../../design.md).

Each screen is one `.dc.html` file, and `canvas.json` places them on one design canvas. As with the admin screens, the files are design-canvas source, so opening one straight in a browser shows it only partly. The sample site belongs to Sam Lee. Photos are empty picture slots, and each screen's accent colour can be switched between the theme's own accents.

## A project's details and photos, in every theme

These two are pictures of one project page drawn by each theme, with its year, kind, client, role and six photos.

| Screen | File |
| --- | --- |
| Project page, desktop | `ProjectDetails.webp` |
| Project page, phone | `ProjectDetailsPhone.webp` |

## Minimal

Text-first. Light, dark, or the visitor's setting. Posts grouped by year; Charter for reading text, IBM Plex Sans for everything else.

| Screen | File |
| --- | --- |
| Home | `Main.dc.html` |
| Post | `MinimalPost.dc.html` |
| Writing, list layout (default) | `MinimalBlog.dc.html` |
| Writing, cards layout | `MinimalBlogCards.dc.html` |
| Section, masonry layout | `MinimalBlogMasonry.dc.html` |
| Page (About) | `MinimalPage.dc.html` |
| Projects | `MinimalProjects.dc.html` |
| Contact | `MinimalContact.dc.html` |
| Tag archive, page 2 | `MinimalTag.dc.html` |
| 404 | `MinimalNotFound.dc.html` |
| Home, dark | `MinimalHomeDark.dc.html` |
| Post, dark | `MinimalPostDark.dc.html` |
| Home, phone | `MinimalHomePhone.dc.html` |
| Menu open, phone | `MinimalMenuPhone.dc.html` |
| Post, phone | `MinimalPostPhone.dc.html` |
| Home, header menu on the left | `MinimalMenuLeft.dc.html` |
| Privacy policy | `MinimalPrivacy.dc.html` |
| Cookie notice, first visit | `MinimalCookies.dc.html` |
| Cookie notice, phone | `MinimalCookiesPhone.dc.html` |
| Post, share buttons under the title | `MinimalPostShareTitle.dc.html` |
| Post, share buttons below the post | `MinimalPostShareBelow.dc.html` |
| Post, share buttons, phone | `MinimalPostSharePhone.dc.html` |

## Night

Dark only. A magazine home page with tall photo cards, serif headlines and one accent colour on deep navy.

| Screen | File |
| --- | --- |
| Home | `NightHome.dc.html` |
| Section, cards layout | `NightSection.dc.html` |
| Post | `NightPost.dc.html` |
| Home, phone | `NightHomePhone.dc.html` |
| Page (About) | `NightAbout.dc.html` |
| Projects | `NightProjects.dc.html` |
| Contact | `NightContact.dc.html` |
| Tag archive, page 2 | `NightTag.dc.html` |
| 404 | `NightNotFound.dc.html` |
| Post, phone | `NightPostPhone.dc.html` |
| Menu open, phone | `NightMenuPhone.dc.html` |
| Privacy policy | `NightPrivacy.dc.html` |
| Cookie notice, first visit | `NightCookies.dc.html` |

## Iki

Light. Editorial and photo-led: a centred masthead, Bodoni headlines, drop caps, large pull quotes and stories where photo and text swap sides.

| Screen | File |
| --- | --- |
| Home | `IkiHome.dc.html` |
| Section, alternating layout | `IkiSection.dc.html` |
| Post | `IkiPost.dc.html` |
| Home, phone | `IkiHomePhone.dc.html` |
| Page (About) | `IkiAbout.dc.html` |
| Projects | `IkiProjects.dc.html` |
| Contact | `IkiContact.dc.html` |
| Tag archive, page 2 | `IkiTag.dc.html` |
| 404 | `IkiNotFound.dc.html` |
| Post, phone | `IkiPostPhone.dc.html` |
| Menu open, phone | `IkiMenuPhone.dc.html` |
| Privacy policy | `IkiPrivacy.dc.html` |
| Cookie notice, first visit | `IkiCookies.dc.html` |

## Ma

Light. A portfolio with the menu on the left, wide-spaced capital headings, offset photo grids and projects first.

| Screen | File |
| --- | --- |
| Home | `MaHome.dc.html` |
| Projects, offset grid | `MaProjects.dc.html` |
| Project page | `MaProject.dc.html` |
| Home, phone | `MaHomePhone.dc.html` |
| Journal, list layout | `MaJournal.dc.html` |
| Journal post | `MaPost.dc.html` |
| Page (About) | `MaAbout.dc.html` |
| Contact | `MaContact.dc.html` |
| Tag archive, page 2 | `MaTag.dc.html` |
| 404 | `MaNotFound.dc.html` |
| Post, phone | `MaPostPhone.dc.html` |
| Menu open, phone | `MaMenuPhone.dc.html` |
| Privacy policy | `MaPrivacy.dc.html` |
| Cookie notice, first visit | `MaCookies.dc.html` |

## Satori

Dark only. Typewriter type with Georgia for large titles, cream text, a gold accent, lowercase labels and numbered sections.

| Screen | File |
| --- | --- |
| Home | `SatoriHome.dc.html` |
| Section list | `SatoriSection.dc.html` |
| Post | `SatoriPost.dc.html` |
| Home, phone | `SatoriHomePhone.dc.html` |
| Page (About) | `SatoriAbout.dc.html` |
| Projects | `SatoriProjects.dc.html` |
| Contact | `SatoriContact.dc.html` |
| Tag archive, page 2 | `SatoriTag.dc.html` |
| 404 | `SatoriNotFound.dc.html` |
| Post, phone | `SatoriPostPhone.dc.html` |
| Menu open, phone | `SatoriMenuPhone.dc.html` |
| Privacy policy | `SatoriPrivacy.dc.html` |
| Cookie notice, first visit | `SatoriCookies.dc.html` |

## Admin screens for these features

These two sit on this canvas beside the pages they control.

| Screen | File |
| --- | --- |
| Settings › Privacy | `SettingsPrivacy.dc.html` |
| Integrations › Google Analytics | `IntegrationGoogleAnalytics.dc.html` |

## Wall

Photography. A fixed menu on the left with the name, sections and tags; photos hang in three uneven columns with small captions under them. On a post, the photos scroll on the left while the text stays put on the right.

| Screen | File |
| --- | --- |
| Home | `WallHome.dc.html` |
| Post | `WallPost.dc.html` |
| Section | `WallSection.dc.html` |
| Home, phone | `WallHomePhone.dc.html` |

## Stage

Photography and portfolio. A strict grid of square photos on light grey, with crop marks at each corner and a dot where four cells meet. Opening a post slides a dark, slightly tilted sheet up over the grid, with the photo on the left and the text on the right. With scripts off, or in a new tab, the same link opens the post as a normal page. The sheet rises in 520 ms and settles at a 1.4 degree tilt; with reduced motion it fades in over 150 ms.

| Screen | File |
| --- | --- |
| Home | `StageHome.dc.html` |
| Post opened on the sheet | `StageOpen.dc.html` |
| Post, without scripts | `StagePost.dc.html` |
| Home, phone | `StageHomePhone.dc.html` |

## Front Page

Magazine and fashion. The three newest posts on top, a tall lead photo with its headline panel overlapping the bottom edge like a cover line, then a calmer list below. Gloock for display, Instrument Sans for text, an oxblood accent.

| Screen | File |
| --- | --- |
| Home | `FrontPageHome.dc.html` |
| Post | `FrontPagePost.dc.html` |
| Home, phone | `FrontPageHomePhone.dc.html` |

## Gazette

Magazine. A front page of a weekly in black on paper white with one accent. Huge condensed headings, a ruled grid with column rules, and every photo cut at its top-right corner. The lead story takes two thirds of the width; Notes run as a black strip.

| Screen | File |
| --- | --- |
| Home | `GazetteHome.dc.html` |
| Post | `GazettePost.dc.html` |
| Home, phone | `GazetteHomePhone.dc.html` |

## Interview

Editorial. Conversations and long reads. The opening sits on faint grid paper with a large portrait, every photo prints in one blue-black ink, and questions and answers are marked by the speakers' initials in a narrow gutter. Posts have a contents list built from the questions.

| Screen | File |
| --- | --- |
| Home | `InterviewHome.dc.html` |
| Post | `InterviewPost.dc.html` |
| Home, phone | `InterviewHomePhone.dc.html` |

## Journal

Editorial. A friendly blog: a large name, a row of topic chips, one lead story and rounded cards, with each section in its own colour. Posts end with an author box and three related posts.

| Screen | File |
| --- | --- |
| Home | `JournalHome.dc.html` |
| Post | `JournalPost.dc.html` |
| Home, phone | `JournalHomePhone.dc.html` |

## Panel

Art and comic. Thick outlines and flat colour laid out as a comic page. Posts without a photo get a letter tile: the title's first letter, large, on a dotted panel. Photos in a post sit in panel strips with caption boxes.

| Screen | File |
| --- | --- |
| Home | `PanelHome.dc.html` |
| Post | `PanelPost.dc.html` |
| Home, phone | `PanelHomePhone.dc.html` |

## Reference

Editorial. A personal encyclopedia. The home is an index of sections with their descriptions; a post has numbered contents on the left, the article in the middle and an About this entry panel on the right.

| Screen | File |
| --- | --- |
| Home | `ReferenceHome.dc.html` |
| Post | `ReferencePost.dc.html` |
| Home, phone | `ReferenceHomePhone.dc.html` |

## Initial

Minimal and editorial. Every piece of text, rule and tint is the accent colour, like a one-colour print, so changing the accent recolours the whole site. Entries open with a square tile holding their first letter, which is also the site mark, the drop cap and the comment avatar. Instrument Sans for everything.

| Screen | File |
| --- | --- |
| Home | `InitialHome.dc.html` |
| Post | `InitialPost.dc.html` |
| Home, phone | `InitialHomePhone.dc.html` |

## Rail

Minimal. A quiet list of everything on the site, grouped by year, with each year set very large and turned on its side up a narrow rail on the left. The current year is in the accent colour. Geist for everything.

| Screen | File |
| --- | --- |
| Home | `RailHome.dc.html` |
| Post | `RailPost.dc.html` |
| Home, phone | `RailHomePhone.dc.html` |

## Folio

Minimal and editorial. The site as a small book: the home is a table of contents in three parts with dotted leaders to the dates, and a post is a justified book page with small capitals, a framed cover plate and an asterism to close. EB Garamond only.

| Screen | File |
| --- | --- |
| Home | `FolioHome.dc.html` |
| Post | `FolioPost.dc.html` |
| Home, phone | `FolioHomePhone.dc.html` |

## Index

Minimal. A dense index of everything on the site, one line per entry, grouped by year. One thin vertical line runs the full height of the page, with the name and sections set against it and a short accent tick marking the current section. Archivo for everything.

| Screen | File |
| --- | --- |
| Home | `IndexHome.dc.html` |
| Post | `IndexPost.dc.html` |
| Home, phone | `IndexHomePhone.dc.html` |

## Tack

Minimal. White text cards on a cool grey board. A pinned post is the one card that hangs at a slight angle with a round tack at its top edge. Onest for everything.

| Screen | File |
| --- | --- |
| Home | `TackHome.dc.html` |
| Post | `TackPost.dc.html` |
| Home, phone | `TackHomePhone.dc.html` |

## Graphite

Minimal and editorial. A single reading column in pencil greys with no colour by default. Every link sits on a soft grey band under the lower half of the letters, and the band fills the line on hover. Public Sans for everything.

| Screen | File |
| --- | --- |
| Home | `GraphiteHome.dc.html` |
| Post | `GraphitePost.dc.html` |
| Home, phone | `GraphiteHomePhone.dc.html` |

## Square

Minimal and portfolio. Everything is a square: posts and projects show square photos, and notes, which have no photo, become a square of soft colour with the note's own words set large inside it. Funnel Display for headlines, Funnel Sans for text.

| Screen | File |
| --- | --- |
| Home | `SquareHome.dc.html` |
| Post | `SquarePost.dc.html` |
| Home, phone | `SquareHomePhone.dc.html` |

## Byline

Editorial and minimal. The post page is the main event: headline, byline row and tags, a slim action bar, the opening paragraphs before the cover, a contents list on the left and Read next on the right. Red Hat Display for headlines, Red Hat Text for reading.

| Screen | File |
| --- | --- |
| Home | `BylineHome.dc.html` |
| Post | `BylinePost.dc.html` |
| Home, phone | `BylineHomePhone.dc.html` |
| Post, phone | `BylinePostPhone.dc.html` |

## Facet

Editorial and portfolio. A ruled sheet between two hairline side rules, with a small star wherever two rules cross. Photos hang in front of an offset outline, like a print that has slipped in its frame. Lexend Exa for headlines, Newsreader for reading text.

| Screen | File |
| --- | --- |
| Home | `FacetHome.dc.html` |
| Post | `FacetPost.dc.html` |
| Home, phone | `FacetHomePhone.dc.html` |

## Dusk

Editorial. A long-read theme in deep bottle green with very large heavy headlines. Beside the reading column, a fixed column holds the author, date, reading time, tags, the post's headings with a dot for the current one, and share buttons. Schibsted Grotesk and Source Serif 4.

| Screen | File |
| --- | --- |
| Home | `DuskHome.dc.html` |
| Post | `DuskPost.dc.html` |
| Home, phone | `DuskHomePhone.dc.html` |

## Desk

Editorial and minimal. Laid out like a reading app, with the feed on the left and a side column on the right. Everything is greyscale except a yellow highlighter, which marks the current page, the pull quote, the author's comments and a list of marked passages. Archivo and Literata.

| Screen | File |
| --- | --- |
| Home | `DeskHome.dc.html` |
| Post | `DeskPost.dc.html` |
| Home, phone | `DeskHomePhone.dc.html` |

## Margin

Editorial. A writer's site that needs no photos. The page is ruled like an exercise book with one red margin line; section names, dates, captions and footnotes sit to the left of it, and the writing sits on the lines to the right. Familjen Grotesk and Literata.

| Screen | File |
| --- | --- |
| Home | `MarginHome.dc.html` |
| Post | `MarginPost.dc.html` |
| Home, phone | `MarginHomePhone.dc.html` |

## Spread

Magazine. A light, photo-led magazine where headlines live inside the photos, set over a dark fade at the foot of every rounded story card. The post cover is the header, with the title inside it. Hanken Grotesk for type on screen, Spectral for reading text.

| Screen | File |
| --- | --- |
| Home | `SpreadHome.dc.html` |
| Post | `SpreadPost.dc.html` |
| Home, phone | `SpreadHomePhone.dc.html` |

## Totem

Magazine and fashion. Dark and built around the author. A column down the left edge carries the site name set vertically in the accent colour, like the spine of a book; on phones it shrinks to a narrow strip. Big Shoulders Display, Figtree and Source Serif 4.

| Screen | File |
| --- | --- |
| Home | `TotemHome.dc.html` |
| Post | `TotemPost.dc.html` |
| Home, phone | `TotemHomePhone.dc.html` |

## Pane

Editorial and magazine. The whole site sits in one large rounded window floating on a night backdrop lit by two soft glows. Section names are outlined pills, and on photos the pill sits on the top edge like a tab on a folder. Red Hat Display and Red Hat Text.

| Screen | File |
| --- | --- |
| Home | `PaneHome.dc.html` |
| Post | `PanePost.dc.html` |
| Home, phone | `PaneHomePhone.dc.html` |

## Patch

Tech. A tidy, search-first blog with a left rail of sections and topics. Every post shows its length as a short yellow reading bar on a fixed scale, so the list can be scanned by length, and the same bar shows progress inside a post. Onest for everything.

| Screen | File |
| --- | --- |
| Home | `PatchHome.dc.html` |
| Post | `PatchPost.dc.html` |
| Home, phone | `PatchHomePhone.dc.html` |

## Leaf

Photography. A post is a handful of photographs and the story that goes with them: the photos run down the left with their captions, and the title and text stay in place on the right as the photos scroll past. Red Hat Display and Red Hat Text.

| Screen | File |
| --- | --- |
| Home | `LeafHome.dc.html` |
| Post | `LeafPost.dc.html` |
| Home, phone | `LeafHomePhone.dc.html` |

## Silver

Photography. Dark and cinematic. The newest post fills the first screen, then a strip of film with sprocket holes carries the latest notes as frames, each dated in the accent colour like film edge markings. Big Shoulders Display and Hanken Grotesk.

| Screen | File |
| --- | --- |
| Home | `SilverHome.dc.html` |
| Post | `SilverPost.dc.html` |
| Home, phone | `SilverHomePhone.dc.html` |

## Postcard

Travel. A table of postcards: rounded cards with the cover filling the card and the title in white over its lower edge, in two widths so the rows alternate. A note can sit in the grid as a light text card. Schibsted Grotesk only.

| Screen | File |
| --- | --- |
| Home | `PostcardHome.dc.html` |
| Post | `PostcardPost.dc.html` |
| Home, phone | `PostcardHomePhone.dc.html` |

## Trail

Travel. A walker's site that reads like a waymarked route. Each section is a stop, with a photo on one side and the section title, subtitle and latest posts on the other, alternating sides down the page. Zilla Slab for headings, Karla for text.

| Screen | File |
| --- | --- |
| Home | `TrailHome.dc.html` |
| Post | `TrailPost.dc.html` |
| Home, phone | `TrailHomePhone.dc.html` |

## Folder

Art and comic. Bright and playful. Every post is a coloured folder with an index tab, and the tab's place along the top edge is fixed per section, so a section can be picked out at a glance. Gluten for headings, Figtree for text.

| Screen | File |
| --- | --- |
| Home | `FolderHome.dc.html` |
| Post | `FolderPost.dc.html` |
| Home, phone | `FolderHomePhone.dc.html` |

## Mount

Portfolio. The site is mounted like a print: a white sheet with large rounded corners on a green mat. Work comes first, as a mosaic of rounded plates with the title over the photo and a coloured dot for each kind of work. Unbounded and Hanken Grotesk.

| Screen | File |
| --- | --- |
| Home | `MountHome.dc.html` |
| Post | `MountPost.dc.html` |
| Home, phone | `MountHomePhone.dc.html` |

## Quire

Editorial and minimal. A long-form reading theme: a white page, one 680px reading column, a large serif title, an author row with photo and reading time, large italic pull quotes, inset and full-width photos with captions, and an author box after every post. A dashed accent line like binding thread marks the author row, pull quotes, the author box and the current menu item. Crimson Pro for titles and reading text, Albert Sans for everything else.

| Screen | File |
| --- | --- |
| Home | `QuireHome.dc.html` |
| Post | `QuirePost.dc.html` |
| Home, phone | `QuireHomePhone.dc.html` |
| Post, phone | `QuirePostPhone.dc.html` |

## Corridor

Photography and portfolio. A page whose body is a gallery becomes a wall: the title, a rule, a short standfirst and the photo count, then the photos hung in a staggered line that scrolls sideways, each with its caption turned on its side. A gallery page on the home page becomes full-screen slides with previous and next buttons and a count. A black rail holds the site's initials, the menu and the copyright; on a phone it becomes a top bar with a menu button. Archivo, condensed, for titles, Figtree for everything else. Grey blocks stand in for photos.

| Screen | File |
| --- | --- |
| Home | `CorridorHome.dc.html` |
| Gallery | `CorridorGallery.dc.html` |
| Contact | `CorridorContact.dc.html` |
| Gallery, phone | `CorridorGalleryPhone.dc.html` |

## Arcana

Art and comic, and editorial. Posts are oracle cards on a dark table: a cream frame around the art, the title in spaced capitals, a gold rule and the excerpt in italics. The home page opens with a draw of three, the newest card in the middle. An open post keeps its card beside the reading, with the comments on a second sheet. The accent colour paints the table: teal, plum, navy or oxblood. Cormorant Garamond for titles, EB Garamond for everything else.

| Screen | File |
| --- | --- |
| Home | `ArcanaHome.dc.html` |
| Post | `ArcanaPost.dc.html` |
| Home, phone | `ArcanaHomePhone.dc.html` |

## Dashline

Tech and editorial. A plain page drawn with dashed construction lines that meet in small squares. The newest post opens the home page with its cover, and the rest sit in a ruled grid. A post reads between two rails: share buttons on the left, the contents list on the right. A project keeps its facts in the left rail. Light or dark. Inter Tight for titles, Inter for reading, JetBrains Mono for dates and labels.

| Screen | File |
| --- | --- |
| Home | `DashlineHome.dc.html` |
| Post | `DashlinePost.dc.html` |
| Home, phone | `DashlineHomePhone.dc.html` |

## Features shown in Minimal

Screens for features every theme gets, drawn in Minimal.

| Screen | File |
| --- | --- |
| Author page | `MinimalAuthor.dc.html` |
| Author page, phone | `MinimalAuthorPhone.dc.html` |
| Post with the author box | `MinimalPostAuthorBox.dc.html` |
| Post with the author box, phone | `MinimalPostAuthorBoxPhone.dc.html` |
| Search open | `MinimalSearchOpen.dc.html` |
| Search results | `MinimalSearchResults.dc.html` |
| Search with no results | `MinimalSearchEmpty.dc.html` |
| Search, phone | `MinimalSearchPhone.dc.html` |
| Home with pinned posts | `MinimalHomePinned.dc.html` |
| Tag page with counts | `MinimalTagCounts.dc.html` |
| Post with a gallery in Polaroid frames | `MinimalPostGallery.dc.html` |
| Full-screen photo view | `MinimalLightbox.dc.html` |
| Full-screen photo view, phone | `MinimalLightboxPhone.dc.html` |
| Post with a contents list | `MinimalPostContents.dc.html` |
| Post with a contents list, phone | `MinimalPostContentsPhone.dc.html` |
| Post with justified text | `MinimalPostJustified.dc.html` |
| Notes | `MinimalNotes.dc.html` |
| A note | `MinimalNote.dc.html` |
| Notes, phone | `MinimalNotesPhone.dc.html` |
| Home with the Notes block | `MinimalHomeNotes.dc.html` |
| Project with details, tags and photos | `MinimalProjectPortfolio.dc.html` |
| Project with details, tags and photos, phone | `MinimalProjectPortfolioPhone.dc.html` |
| Photo post | `MinimalPhotoPost.dc.html` |
| Photo post, phone | `MinimalPhotoPostPhone.dc.html` |
| Home with a photo post | `MinimalHomePhotoPost.dc.html` |
