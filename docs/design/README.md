# Kaku screen designs

These are the screen designs for the Kaku admin at `/ctrl`. The bundled public themes have their own screens in [themes/](themes/README.md). The behaviour behind them is described in [the design document](../design.md). Where a public page appears in both folders, such as the 404 page or a post with comments, the one in `themes/` is the design.

Each screen is one `.dc.html` file. `canvas.json` places most of the screens on a single design canvas, with their titles and notes. `Rail.html`, `RailPhone.html`, `SessionAndReauth.html` and the pages in `gallery-trash-publish/` and `home-projects-guide/` are plain pages that open in any browser, and they are the design for what they show. The other files are design-canvas source: the `{{...}}` placeholders, `<dc-import>` components and `support.js` are filled in by the canvas when it renders them, so opening a file straight in a browser shows it only partly. The sample site is called Your Site, at `yoursite.example`. The photos in the canvas are replaced here by plain placeholder images in `images/`.

## Screens

Sign-in and dashboard

| Screen | File |
| --- | --- |
| Sign in | `Login.dc.html` |
| Sign in, enter the code | `LoginCode.dc.html` |
| Add your passkey, where everyone must use one | `PasskeyRequired.dc.html` |
| Dashboard, light and dark | `Dashboard.dc.html` |
| Dashboard of a new site, with the guide | [`home-projects-guide/3-first-run-guide.html`](home-projects-guide/3-first-run-guide.html) |
| The rail and its menus, on a computer | `Rail.html` |
| The rail on a phone, a bar at the top and one at the bottom | `RailPhone.html` |
| Confirm it's you, and the session limits in Settings | `SessionAndReauth.html` |
| Rail closed, as other screens draw it | `RailClosed.dc.html` |
| Rail open, as other screens draw it | `Sidebar.dc.html` |

Writing and publishing

| Screen | File |
| --- | --- |
| Posts | `Posts.dc.html` |
| Posts on a larger site, with pages of results | `PostsPaged.dc.html` |
| Posts, with pinned posts and the Pinned filter | `PostsPinned.dc.html` |
| Post and page editor | `Editor.dc.html` |
| Editor, insert menu with Gallery | `EditorPlusMenu.dc.html` |
| Editor, a gallery selected | `EditorGallery.dc.html` |
| Editor with Write with AI open | `EditorAI.dc.html` |
| Editor, the language menu of a code block | `EditorCodeLanguage.dc.html` |
| Editor revisions | `EditorRevisions.dc.html` |
| Editor when someone saved a newer version | `EditorConflict.dc.html` |
| Publish step for a post | `Publish.dc.html` |
| Publish step on a phone | [`gallery-trash-publish/3-publish-phone.html`](gallery-trash-publish/3-publish-phone.html) |
| Row menu, moving to the trash, and the Trash filter of posts, notes, pages and projects | [`gallery-trash-publish/2-trash.html`](gallery-trash-publish/2-trash.html) |
| Publish step with a schedule | `PublishSchedule.dc.html` |
| Publish step for a page | `PublishPage.dc.html` |
| Publish step, pin to the top of its section | `PublishPinned.dc.html` |
| Publish step, contents list | `PublishContents.dc.html` |
| Publish step, photo format picked for a post with only photos | `PublishFormatPhoto.dc.html` |
| Publish step, a past date | `PublishDatePast.dc.html` |
| Publish step, changing a published post's date | `PublishedChangeDate.dc.html` |
| Notes, with the quick box | `Notes.dc.html` |
| Notes, writing one with a past date | `NotesWriting.dc.html` |
| Notes, over 500 characters | `NotesOverLimit.dc.html` |
| Unpublish a post | `PostUnpublish.dc.html` |
| Pages | `Pages.dc.html` |
| Projects | `Projects.dc.html` |
| Projects, whether each one is on the site, and Publish in its menu | [`home-projects-guide/2-project-state.html`](home-projects-guide/2-project-state.html) |
| Project editor | `ProjectEditor.dc.html` |
| Project editor, details, tags and photos | `ProjectEditorPortfolio.dc.html` |
| Projects, with kind and year | `ProjectsPortfolio.dc.html` |
| Media library | `Media.dc.html` |

Appearance

| Screen | File |
| --- | --- |
| Themes: cards with pictures, search, and the bar with Undo and Save changes | [`gallery-trash-publish/1-theme-gallery.html`](gallery-trash-publish/1-theme-gallery.html), which replaces the cards in the three files below |
| Themes | `Appearance.dc.html` |
| Themes, My themes picked | `AppearanceThemesMine.dc.html` |
| Themes, one kind picked (Travel) | `AppearanceThemesFilter.dc.html` |
| Upload a theme, Confirm it's you | `ThemeUploadPasskey.dc.html` |
| Upload a theme, check failed | `ThemeUploadCheckFailed.dc.html` |
| Upload a theme, check passed | `ThemeUploadCheckPassed.dc.html` |
| An uploaded theme and its versions | `ThemeUploadedDetail.dc.html` |
| Preview of a theme | `ThemePreview.dc.html` |
| Preview of a theme on a phone | `ThemePreviewPhone.dc.html` |
| Style | `AppearanceStyle.dc.html` |
| Style, text alignment and your own fonts | `AppearanceStyleText.dc.html` |
| Style, upload a font | `AppearanceStyleFontUpload.dc.html` |
| Style, photo frames and full-screen view | `AppearanceStylePhotos.dc.html` |
| Menus | `AppearanceMenus.dc.html` |
| Layouts | `AppearanceLayouts.dc.html` |
| Layouts with a theme that has layout options (Iki) | `AppearanceLayoutsIki.dc.html` |

Messages and comments

| Screen | File |
| --- | --- |
| Messages | `Messages.dc.html` |
| Comments waiting for approval | `Comments.dc.html` |
| Public post with comments, Minimal theme | `PostComments.dc.html` |
| Public post with comments, Night theme | `PostCommentsNight.dc.html` |

Integrations

| Screen | File |
| --- | --- |
| Integrations | `Integrations.dc.html` |
| Import | `IntegrationsImport.dc.html` |
| Import, choose the file | `ImportUpload.dc.html` |
| Import, what was found | `ImportPreview.dc.html` |
| Import, importing | `ImportProgress.dc.html` |
| Import, done | `ImportDone.dc.html` |
| Spam protection when no AI model is set up | `IntegrationsNoModel.dc.html` |
| Buy Me a Coffee | `IntegrationManage.dc.html` |
| Custom model server | `IntegrationAI.dc.html` |
| Claude | `IntegrationClaude.dc.html` |
| OpenAI, before a key is added | `IntegrationOpenAI.dc.html` |
| Ollama Cloud | `IntegrationOllama.dc.html` |
| Grok, before a key is added | `IntegrationGrok.dc.html` |
| Gemini, before a key is added | `IntegrationGemini.dc.html` |
| AI spam check | `IntegrationSpamAI.dc.html` |
| AI spam check when no AI model is set up | `IntegrationSpamAINoModel.dc.html` |
| Akismet | `IntegrationAkismet.dc.html` |
| Google Analytics | [`themes/IntegrationGoogleAnalytics.dc.html`](themes/IntegrationGoogleAnalytics.dc.html) |

Settings, users and account

| Screen | File |
| --- | --- |
| General | `SettingsGeneral.dc.html` |
| Reading | `SettingsReading.dc.html` |
| Reading, the theme’s own home page | [`home-projects-guide/1-theme-home.html`](home-projects-guide/1-theme-home.html) |
| Reading, edit a section | `SettingsReadingSectionEdit.dc.html` |
| Reading, sharing off | `SettingsReadingSharingOff.dc.html` |
| Reading, search | `SettingsReadingSearch.dc.html` |
| Reading, feeds | `SettingsReadingFeeds.dc.html` |
| Reading, redirects | `SettingsReadingRedirects.dc.html` |
| SEO | `Settings.dc.html` |
| Email and forms | `SettingsEmail.dc.html` |
| Privacy policy, how long things are kept, Minimal theme | `MinimalPrivacyKept.dc.html` |
| Privacy | `SettingsPrivacy.dc.html`, which replaces the one in `themes/` |
| Site versions | `SettingsVersions.dc.html` |
| Make a site version live | `VersionsMakeLive.dc.html` |
| Security | `SettingsSecurity.dc.html` |
| Users | `Users.dc.html` |
| Users, everyone must use a passkey | `UsersPasskeyRule.dc.html` |
| Users, turning that rule on | `UsersPasskeyConfirm.dc.html` |
| Manage a user, with Confirm it's you | `UserManage.dc.html` |
| Manage a user whose emailed codes are blocked | `UserCodesBlocked.dc.html` |
| A person's profile and sign-ins, as an owner sees them | `UserProfileEdit.dc.html` |
| Your account, Profile | `Account.dc.html` |
| Your account, Security | `AccountSecurity.dc.html` |
| Your account, Security, signed in as an editor | `AccountSecurityEditor.dc.html` |

Loading and missing pages

| Screen | File |
| --- | --- |
| Lists loading | `LoadingList.dc.html` |
| Editor loading | `LoadingEditor.dc.html` |
| Media loading | `LoadingMedia.dc.html` |
| Settings and Appearance loading | `LoadingSettings.dc.html` |
| Admin 404 | `NotFoundAdmin.dc.html` |
| Public 404, Minimal theme | `NotFoundMinimal.dc.html` |
| Public 404, Night theme | `NotFoundNight.dc.html` |
