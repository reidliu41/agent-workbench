// Shared by the Playwright and Puppeteer desktop browser checks.
export async function selectWorkspaceView(page, name) {
  await page.click(".brand-actions .view-trigger");
  const item = `.view-menu[aria-label="Workspace views"] button[aria-label="${name}"]`;
  await page.waitForSelector(item);
  await page.click(item);
}
