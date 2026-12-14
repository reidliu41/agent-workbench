// Use the application's themed picker, including its normal change handler.
export async function selectAgent(page, id) {
  await page.click('[aria-label="Agent"]');
  await page.click(`[role="option"][data-backend-id="${id}"]`);
  await page.waitForFunction((id) => document.querySelector('[aria-label="Agent"]')?.value === id, {}, id);
}
