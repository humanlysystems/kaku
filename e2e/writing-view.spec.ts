import { expect, test, visitorDoesNotSee, visitorSees } from "./site";

test("signed-in writers can open the editor from the site without leaking drafts or controls to readers", async ({ site, admin, page, browser }) => {
  const id = await admin.write({ type: "post", title: "The morning ferry", text: "We left the harbour." });
  const path = "/the-morning-ferry";
  await visitorSees(site.origin, path, "We left the harbour.");
  const reader = await browser.newPage();
  try {
    const result = await page.goto(site.origin + path);
    expect(result?.headers()["cache-control"]).toContain("no-store");
    await page.getByRole("navigation", { name: "Writing" }).getByText("Edit").click();
    await page.waitForURL(`**/posts/${id}?view=site`);
    await expect(page.locator(".ed-article")).toBeVisible();
    const body = page.getByRole("textbox", { name: "Post text" });
    await body.click();
    await page.keyboard.press("End");
    await page.keyboard.type(" A new ending.");
    await expect(body).toContainText("A new ending.");
    await expect(page.getByRole("status").filter({ hasText: /^Saved/ })).toBeVisible();
    await reader.goto(site.origin + path);
    await expect(reader.locator("#kaku-writing")).toHaveCount(0);
    await visitorDoesNotSee(site.origin, path, "A new ending.");
    await page.reload();
    await expect(body).toContainText("A new ending.");
    await page.getByRole("button", { name: "Back", exact: true }).click();
    await expect(page).toHaveURL(site.origin + path);
  } finally { await reader.close(); }
});

for (const width of [1280, 390]) {
  test.describe(`writing layout at ${width}px`, () => {
    test.use({ viewport: { width, height: 844 }, isMobile: width === 390, hasTouch: width === 390 });

    test("Preview shows the site theme without restyling the editor", async ({ admin, page }) => {
      await admin.send("PUT", "/appearance", { theme: "iki", mode: "light", accent: "#A8432B", headingFont: "Bodoni Moda", bodyFont: "Lora" });
      await page.goto(admin.origin + "/ctrl/posts/new");
      const heading = page.locator(".ed-title");
      await heading.fill("A walk by the sea");
      await page.locator(".ed-prose").fill("We left at sunrise.");
      await page.getByRole("button", { name: "More options" }).click();
      const popup = page.waitForEvent("popup");
      await page.getByRole("menuitem", { name: "Preview" }).click();
      const preview = await popup;
      try {
        const title = preview.locator("main .post-title");
        await expect(title).toHaveText("A walk by the sea");
        await expect(title).toHaveCSS("text-align", width === 390 ? "left" : "center");
        await expect(title).toHaveCSS("font-size", width === 390 ? "38px" : "68px");
        await expect(preview.locator("main")).toContainText("We left at sunrise.");
      } finally {
        await preview.close();
      }
      await expect(heading).toHaveValue("A walk by the sea");
      await expect(heading).toHaveCSS("text-align", /^(left|start)$/);
      await expect(page.locator(".ed-prose")).toHaveText("We left at sunrise.");
    });

    test("new and published posts keep the original writing column across site themes", async ({ admin, page }, info) => {
      const title = "Walking the coast path in five days";
      const id = await admin.write({ type: "post", title, text: "I walked the coast in five stages." });
      const previews: string[] = [];
      page.on("request", request => {
        if (new URL(request.url()).pathname.startsWith("/ctrl/preview/")) previews.push(request.url());
      });
      for (const appearance of [
        { theme: "iki", mode: "light", accent: "#A8432B", headingFont: "Bodoni Moda", bodyFont: "Lora" },
        { theme: "night", mode: "dark", accent: "#F97362", headingFont: "Playfair Display", bodyFont: "IBM Plex Sans" },
      ]) {
        await admin.send("PUT", "/appearance", appearance);
        for (const post of ["new", id]) {
          await page.goto(admin.origin + "/ctrl/posts/" + post);
          const heading = page.locator(".ed-title");
          await expect(heading).toHaveValue(post === "new" ? "" : title);
          await expect(page.locator(".ed-prose[contenteditable=true]")).toHaveCount(1);
          await expect(page.getByRole("button", { name: /Edit in site|Writing view/ })).toHaveCount(0);
          await expect(page.locator("iframe.ed-theme-sample")).toHaveCount(0);
          for (const size of [width, 320, width]) {
            await page.setViewportSize({ width: size, height: 844 });
            const phone = size <= 720;
            for (const [selector, px] of [[".ed-title", phone ? 34 : 44], [".ed-subtitle", phone ? 20 : 24], [".ed-prose", phone ? 19 : 21]] as const) {
              const field = page.locator(selector);
              await expect(field).toHaveCSS("text-align", /^(left|start)$/);
              await expect(field).toHaveCSS("font-family", /^Charter,/);
              await expect(field).toHaveCSS("font-size", px + "px");
              await expect.poll(() => field.evaluate(el => {
                const { x, width } = el.getBoundingClientRect();
                return [x, width];
              })).toEqual(phone ? [16, size - 32] : [(size - 652) / 2, 652]);
            }
            await expect.poll(() => heading.evaluate(el => el.scrollHeight - el.clientHeight)).toBeLessThanOrEqual(1);
          }
          await page.screenshot({ path: info.outputPath(appearance.theme + (post === "new" ? "-new.png" : "-published.png")) });
        }
      }
      expect(previews).toEqual([]);
    });
  });
}
