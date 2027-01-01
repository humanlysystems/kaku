import { expect, rowAction, test, visitorDoesNotSee, visitorGets, visitorSees } from "./site";

for (const width of [1280, 390]) {
  test.describe(`writing at ${width}px`, () => {
    test.use({ viewport: { width, height: 844 }, hasTouch: width === 390, isMobile: width === 390 });

    test("Edit opens the text in every state and Back saves without publishing or rescheduling", async ({ admin, page, site }) => {
      const scheduledFor = new Date(Date.now() + 3 * 86400000).toISOString();
      const back = page.getByRole("button", { name: "Back", exact: true });
      for (const [title, publish, schedule] of [
        ["Draft story", false, false], ["Upcoming story", false, true],
        ["Live story", true, false], ["Live with schedule", true, true], ["About", true, false],
      ] as const) {
        const type = title === "About" ? "page" : "post";
        const id = await admin.write({ type, title, text: "Original copy", publish });
        const endpoint = "/entries/" + id;
        const read = async () => (await admin.send<{entry: {version: number; scheduled_for: string | null; status: string; body_json: string}}>("GET", endpoint)).entry;
        if (schedule) await admin.send("POST", endpoint + "/publish", { version: (await read()).version, scheduledFor });
        const before = await read();
        const path = site.origin + "/ctrl/" + type + "s";
        await page.goto(path);
        await rowAction(page, title, "Edit");
        await expect(page.locator(".ed-article")).toBeVisible();
        const body = page.locator(".ed-prose");
        await expect(body).toHaveText("Original copy");
        await expect(page.locator(".ed-pub")).toHaveCount(0);
        await expect(page).toHaveURL(path + "/" + id);
        await body.click();
        await page.keyboard.type("Private change");
        await back.click();
        await expect(page).toHaveURL(path);
        const after = await read();
        expect(after.body_json).toContain("Private change");
        expect(after.status).toBe(before.status);
        expect(after.scheduled_for).toBe(before.scheduled_for);
        const slug = "/" + title.toLowerCase().replaceAll(" ", "-");
        if (publish) await visitorDoesNotSee(site.origin, slug, "Private change");
        else await visitorGets(site.origin, slug, 404);
        await page.locator(".lists-title-link", { hasText: title }).click();
        await expect(body).toContainText("Private change");
        await back.click();
        if (schedule) {
          await rowAction(page, title, "Manage schedule");
          await expect(page.getByRole("button", { name: "Change time" })).toBeVisible();
          await page.getByRole("button", { name: "Back to editing" }).click();
          await page.reload();
          await expect(body).toContainText("Private change");
          await page.getByRole("button", { name: "Manage schedule" }).click();
          await page.getByRole("button", { name: "Close editor" }).click();
          await expect(page).toHaveURL(path);
        }
      }
    });

    test("review shows what stays private and only the final update changes the live post or page", async ({ admin, site, page }, info) => {
      for (const type of ["post", "page"] as const) {
        const id = await admin.write({ type, title: "River " + type, text: "Original words", publish: true });
        const path = "/river-" + type;
        let samples = 0;
        page.on("request", request => {
          if (request.url().endsWith("/preview/" + id + "?writing=1")) samples++;
        });
        await visitorSees(site.origin, path, "Original words");
        await page.goto(site.origin + "/ctrl/" + type + "s/" + id);
        await expect(page.locator(".ed-article")).toBeVisible();
        const body = page.locator(".ed-prose");
        await body.click();
        await page.keyboard.press("ControlOrMeta+a");
        await page.keyboard.type("New words");
        await page.keyboard.press("ControlOrMeta+s");
        await expect(page.locator(".ed-save")).toHaveText("Saved privately");
        if (type === "post") await page.screenshot({ path: info.outputPath("private.png") });
        const review = page.getByRole("button", { name: "Review changes" });
        await review.click();
        await expect(page.getByText(`Your edits stay private until you update the live ${type}.`)).toBeVisible();
        await visitorSees(site.origin, path, "Original words");
        await visitorDoesNotSee(site.origin, path, "New words");
        await page.getByRole("button", { name: "Back to editing" }).click();
        await expect(body).toHaveText("New words");
        await review.click();
        const update = page.getByRole("button", { name: "Update live " + type });
        if (type === "post") await expect(page.getByRole("group", { name: "Published date" })).toBeVisible();
        if (type === "post") await page.screenshot({ path: info.outputPath("review.png") });
        for (const w of [320, width]) {
          await page.setViewportSize({ width: w, height: 844 });
          await update.scrollIntoViewIfNeeded();
          await expect(update).toBeInViewport({ ratio: 1 });
          await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
        }
        await update.click();
        await visitorSees(site.origin, path, "New words");
        await expect(page.locator(".ed-save")).toHaveText("Saved");
        expect(samples).toBe(0);
      }
    });

    test("the insert controls make room on their own line and close cleanly", async ({ admin, page }, info) => {
      await page.goto(admin.origin + "/ctrl/posts/new");
      await expect(page.locator(".ed-article")).toBeVisible();
      const body = page.locator(".ed-prose");
      const placeholder = () => body.evaluate(el => getComputedStyle(el, "::before").content);
      const insert = page.getByRole("button", { name: "Insert", exact: true });
      await body.click();
      await expect.poll(placeholder).toContain("Tell your story");
      if (width === 390) await insert.tap();
      else await insert.click();
      await expect.poll(placeholder).toBe("none");
      const toolbar = page.locator(".ed-ins");
      await expect(toolbar).toBeInViewport({ ratio: 1 });
      await page.mouse.move(0, 0);
      for (const colorScheme of ["light", "dark"] as const) {
        await page.emulateMedia({ colorScheme });
        await expect(page.locator("html")).toHaveAttribute("data-theme", colorScheme);
        const gold = colorScheme === "light" ? "rgb(172, 121, 24)" : "rgb(231, 188, 96)";
        await expect(toolbar.getByRole("button", { name: "Close insert menu" })).toHaveCSS("border-color", gold);
        const icon = toolbar.locator(".ed-ins-icon").first();
        await expect(icon).toHaveCSS("border-radius", "50%");
        await expect(icon).toHaveCSS("border-color", gold);
        await page.screenshot({ path: info.outputPath(`insert-${colorScheme}.png`), animations: "disabled" });
      }
      await page.emulateMedia({ colorScheme: "light" });
      await page.keyboard.press("Escape");
      await expect.poll(placeholder).toContain("Tell your story");
      const outside = async () => {
        const space = page.locator(".ed-root");
        const position = { x: 10, y: 660 };
        if (width === 390) await space.tap({ position });
        else await space.click({ position });
      };
      await insert.click();
      await outside();
      await expect(page.locator(".ed-ins-actions")).toBeHidden();
      await expect.poll(placeholder).toContain("Tell your story");
      await body.click();
      await insert.click();
      await page.getByRole("textbox", { name: "Subtitle" }).click();
      await expect(page.locator(".ed-ins-actions")).toBeHidden();
      await expect(page.getByRole("textbox", { name: "Subtitle" })).toBeFocused();
      await body.click();
      await page.keyboard.type("We reached the coast just before dawn.");
      await page.keyboard.press("Enter");
      await page.keyboard.press("Enter");
      await page.keyboard.type("By noon we were out at sea.");
      await body.locator("p").nth(1).click();
      await insert.click();
      await page.getByRole("button", { name: "Embed a video link" }).click();
      const input = page.getByRole("textbox", { name: "Video link" });
      await input.fill("https://example.com");
      await input.press("Enter");
      await expect(input).toHaveAttribute("aria-invalid", "true");
      for (const size of [width, 320, 768, width]) {
        await page.setViewportSize({ width: size, height: 844 });
        await expect.poll(() => toolbar.evaluate(el => {
          const rect = el.getBoundingClientRect();
          const next = document.querySelector(".ed-prose p:last-child")!.getBoundingClientRect();
          return rect.bottom <= next.top && rect.left >= 0 && rect.right <= innerWidth;
        })).toBe(true);
      }
      await input.press("Escape");
      await insert.click();
      await page.getByRole("button", { name: "Divider" }).click();
      const divider = body.locator("hr");
      await expect(body.locator("p")).toHaveCount(2);
      await expect(divider).toHaveCSS("border-top-width", "1px");
      await divider.click();
      const selected = body.locator(".ProseMirror-selectednode").filter({ has: page.locator("hr") });
      await expect(selected).toBeVisible();
      await expect(selected).toHaveCSS("outline-style", "none");
      await expect(body).toHaveCSS("box-shadow", "none");
      await page.screenshot({ path: info.outputPath("divider-selected.png") });
      await outside();
      await expect(selected).toHaveCount(0);
      await expect(divider).toBeVisible();
      for (const colorScheme of ["light", "dark"] as const) {
        await page.emulateMedia({ colorScheme });
        await expect(page.locator("html")).toHaveAttribute("data-theme", colorScheme);
        await expect(divider).toHaveCSS("border-top-style", "solid");
        await expect(divider).toHaveCSS("border-top-width", "1px");
        await expect.poll(() => divider.evaluate(el =>
          getComputedStyle(el).borderTopColor === getComputedStyle(el.closest(".ed-prose")!).color
        )).toBe(true);
        await page.screenshot({ path: info.outputPath(`divider-${colorScheme}.png`) });
      }
      await divider.click();
      await page.keyboard.press("Escape");
      await expect(selected).toHaveCount(0);
      await divider.click();
      await page.keyboard.press("Backspace");
      await expect(divider).toHaveCount(0);
      await expect(body).toContainText("By noon we were out at sea.");
      await expect.poll(placeholder).toBe("none");
    });

    test("insert labels and prompts stay readable when the admin and article use opposite modes", async ({ admin, page }, info) => {
      for (const appearance of [
        { theme: "iki", mode: "light", accent: "#A8432B", headingFont: "Bodoni Moda", bodyFont: "Lora" },
        { theme: "night", mode: "dark", accent: "#F97362", headingFont: "Playfair Display", bodyFont: "IBM Plex Sans" },
      ]) {
        const colorScheme = appearance.mode === "light" ? "dark" : "light";
        await page.emulateMedia({ colorScheme });
        await admin.send("PUT", "/appearance", appearance);
        await page.goto(admin.origin + "/ctrl/posts/new");
        await expect(page.locator("html")).toHaveAttribute("data-theme", colorScheme);
        await expect(page.locator(".ed-article")).toBeVisible();
        const body = page.locator(".ed-prose");
        const ink = await page.locator(".ed-root").evaluate(el => getComputedStyle(el).color);
        await expect(body).toHaveCSS("color", ink);
        const muted = colorScheme === "dark" ? "rgb(161, 161, 166)" : "rgb(99, 99, 102)";
        await expect.poll(() => page.locator(".ed-subtitle").evaluate(el => getComputedStyle(el, "::placeholder").color)).toBe(muted);
        await expect.poll(() => body.evaluate(el => getComputedStyle(el, "::before").color)).toBe(muted);
        await body.click();
        await page.getByRole("button", { name: "Insert", exact: true }).click();
        const label = page.getByRole("button", { name: "Divider", exact: true });
        await expect(label).toHaveCSS("color", await page.locator(".ed-back").evaluate(el => getComputedStyle(el).color));
        await label.hover();
        await expect(label).toHaveCSS("color", ink);
        await page.screenshot({ path: info.outputPath(appearance.theme + ".png") });

        await page.getByRole("button", { name: "Embed a video link" }).click();
        const url = page.getByRole("textbox", { name: "Video link" });
        await url.fill("https://vimeo.com/12345678");
        await url.press("Enter");
        const video = body.locator(".ed-embed-kind");
        await expect(video).toHaveText("Vimeo video");
        await expect(video).toHaveCSS("color", await page.locator(".ed-root").evaluate(el => getComputedStyle(el).color));
        await body.locator("p").last().click();
        await page.getByRole("button", { name: "Insert", exact: true }).click();
        await page.getByRole("button", { name: "Code block" }).click();
        await page.keyboard.insertText('const destination = "The north side of the harbour";');
        const picker = page.getByLabel("Code language");
        await expect(picker).toBeVisible();
        await expect.poll(() => picker.evaluate(el => {
          const rect = el.getBoundingClientRect();
          const code = el.closest(".ed-code")!;
          return rect.bottom <= code.querySelector("pre")!.getBoundingClientRect().top && rect.top >= code.getBoundingClientRect().top;
        })).toBe(true);
        await page.screenshot({ path: info.outputPath(appearance.theme + "-blocks.png") });
      }
    });

    test("a divider on the last line survives saving, reopening and publishing", async ({ admin, site, page }, info) => {
      await page.goto(admin.origin + "/ctrl/posts/new");
      await page.getByRole("textbox", { name: "Title", exact: true }).fill("Crossing the river");
      await expect(page.locator(".ed-article")).toBeVisible();
      const body = page.locator(".ed-prose");
      await body.click();
      await page.keyboard.type("First bank");
      await page.keyboard.press("Enter");
      await page.getByRole("button", { name: "Insert", exact: true }).click();
      await page.getByRole("button", { name: "Divider" }).click();
      await expect(body.locator("hr")).toHaveCSS("border-top-width", "1px");
      await page.keyboard.type("Second bank");
      await expect(body.locator("p")).toHaveText(["First bank", "Second bank"]);
      await page.keyboard.press("ControlOrMeta+s");
      await expect(page.locator(".ed-save")).toHaveText("Saved");
      await page.reload();
      await expect(page.locator(".ed-article")).toBeVisible();
      await expect(body.locator("hr")).toBeVisible();
      await body.locator("p").last().click();
      await expect(body).toBeFocused();
      await expect.poll(() => body.evaluate(el => getComputedStyle(el.closest(".ed-body")!, "::after").content)).toBe("none");
      await page.screenshot({ path: info.outputPath("editor-divider.png") });
      await expect(body.locator("hr")).toHaveCSS("border-top-color", await body.evaluate(el => getComputedStyle(el).color));
      await page.getByRole("button", { name: "Publish", exact: true }).click();
      await page.getByRole("button", { name: "Publish now", exact: true }).click();
      await visitorSees(site.origin, "/crossing-the-river", /First bank[\s\S]*<hr>[\s\S]*Second bank/);
      await page.goto(site.origin + "/crossing-the-river");
      const line = page.locator("main hr").first();
      await expect(line).toBeVisible();
      await expect(line).not.toHaveCSS("border-top-width", "0px");
      await expect(line).toHaveCSS("border-top-style", "solid");
      await expect(line).toHaveCSS("opacity", "1");
      await expect(line).toHaveCSS("border-top-color", await line.evaluate(el => getComputedStyle(el.parentElement!).color));
      await page.screenshot({ path: info.outputPath("public-divider.png") });
    });

    test("formatting, article layout and publish fields stay usable when the column changes", async ({ admin, page }, info) => {
      await page.goto(admin.origin + "/ctrl/posts/new");
      await expect(page.locator(".ed-article")).toBeVisible();
      const body = page.locator(".ed-prose");
      const title = page.getByRole("textbox", { name: "Title", exact: true });
      await title.fill("Long mornings in the early summer before the city wakes up");
      await page.getByRole("textbox", { name: "Subtitle" }).fill("On the first boat of the morning");
      await body.click();
      await page.keyboard.type("Across the river");
      await expect(body).toHaveCSS("box-shadow", "none");
      await body.selectText();
      const bubble = page.getByRole("toolbar", { name: "Format selection" });
      await expect(bubble).toBeInViewport({ ratio: 1 });
      await page.getByRole("button", { name: "Bold", exact: true }).click();
      await expect(body.locator("strong")).toHaveText("Across the river");
      await page.getByRole("button", { name: "Link", exact: true }).click();
      const link = page.getByRole("textbox", { name: "Link address" });
      await link.fill("/boats");
      await link.press("Enter");
      await expect(body.locator("a")).toHaveAttribute("href", "/boats");
      await page.keyboard.press("Escape");
      await expect(bubble).toBeHidden();
      await page.setViewportSize({ width: 320, height: 780 });
      await expect.poll(() => title.evaluate(el => el.scrollHeight - el.clientHeight)).toBeLessThanOrEqual(1);
      await page.setViewportSize({ width, height: 844 });
      await expect(page.locator(".ed-article")).toBeVisible();
      await body.click();
      await page.keyboard.press("ControlOrMeta+End");
      await page.keyboard.press("Enter");
      await page.getByRole("button", { name: "Insert", exact: true }).click();
      await expect(page.locator(".ed-ins")).toBeInViewport({ ratio: 1 });
      await page.keyboard.press("Escape");
      await page.getByRole("button", { name: "Publish", exact: true }).click();
      if (width < 760) await page.locator(".ed-details > summary").click();
      for (const label of ["Preview title", "Preview description", "Excerpt"]) {
        const field = page.getByLabel(label, { exact: true });
        await field.click();
        await expect(field).toHaveCSS("outline-style", "none");
        await expect(field).not.toHaveCSS("box-shadow", "none");
      }
      await page.screenshot({ path: info.outputPath("fields.png") });
      await page.getByRole("button", { name: "Back to editing" }).click();
      await expect(body.locator("strong")).toHaveText("Across the river");
      await page.getByRole("button", { name: "More options" }).click();
      await expect(page.getByRole("menu", { name: "More options" })).toBeInViewport({ ratio: 1 });
      await page.keyboard.press("Escape");
      await expect(page.getByRole("menu", { name: "More options" })).toBeHidden();
    });

    test("the media picker, gallery, code and table do not cover neighbouring blocks", async ({ admin, page }) => {
      await admin.upload("sky.jpg", await page.screenshot({ type: "jpeg" }));
      await page.goto(admin.origin + "/ctrl/pages/new");
      await expect(page.locator(".ed-article")).toBeVisible();
      const body = page.locator(".ed-prose");
      const open = async (name: string) => {
        await page.getByRole("button", { name: "Insert", exact: true }).click();
        await page.getByRole("button", { name, exact: true }).click();
      };
      await body.click();
      await open("Image from Media");
      await page.locator(".ed-pick-item").first().click();
      await expect(body.locator("img")).toHaveCount(1);
      await body.locator("p").last().click();
      await open("Gallery");
      await page.locator(".ed-pick-item").first().click();
      await page.getByRole("button", { name: "Add 1 photo" }).click();
      const gallery = body.locator(".ed-gallery");
      await expect(gallery).toBeVisible();
      await gallery.locator("img").first().click();
      const tools = page.getByRole("toolbar", { name: "Gallery" });
      await expect(tools).toBeVisible();
      await expect.poll(() => tools.evaluate(el => el.getBoundingClientRect().bottom <= document.querySelector(".ed-gallery-grid")!.getBoundingClientRect().top)).toBe(true);
      await body.locator("p").last().click();
      await open("Table");
      await expect(body.locator("table")).toHaveCount(1);
      await body.locator(":scope > p").last().click();
      await open("Code block");
      await page.keyboard.type("const hello = 1");
      await expect(body.locator("pre")).toContainText("const hello = 1");
      await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
    });

    test("new drafts return to their source, failed saves stay open and direct links have a way out", async ({ admin, page }) => {
      await page.goto(admin.origin + "/ctrl/");
      await page.getByRole("link", { name: "New post", exact: true }).first().click();
      const title = page.getByRole("textbox", { name: "Title", exact: true });
      const back = page.getByRole("button", { name: "Back", exact: true });
      await title.fill("A draft");
      await page.route("**/ctrl/api/entries/*", route => route.request().method() === "PUT" ? route.abort() : route.continue());
      await back.click();
      await expect(page.locator(".ed-save")).toHaveText("Not saved");
      await expect(title).toHaveValue("A draft");
      await page.unroute("**/ctrl/api/entries/*");
      await back.click();
      await expect(page).toHaveURL(/\/ctrl\/?$/);
      await page.goto(admin.origin + "/ctrl/pages/new");
      await title.fill("A new page");
      await back.click();
      await expect(page).toHaveURL(/\/ctrl\/pages$/);
      await expect(page.locator(".lists-title-link", { hasText: "A new page" })).toBeVisible();
    });
  });
}
