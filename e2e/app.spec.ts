import { expect, test, type Browser, type Page } from '@playwright/test';

/** One shared story: login → record → lock conflict → add a field → exports and backup. */
test.describe.configure({ mode: 'serial' });

async function login(page: Page, username: string) {
  await page.goto('/login');
  await page.getByLabel('Username').fill(username);
  await page.getByLabel('PIN').fill('1234');
  await page.getByRole('button', { name: 'Log in', exact: true }).click();
  await expect(page.getByRole('heading', { name: /Welcome/ })).toBeVisible();
}
async function asUser(browser: Browser, username: string) {
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  await login(page, username);
  return page;
}

let recordUrl = '';

test('log in, create a record, fill it in and save', async ({ page }) => {
  await login(page, 'alem');
  await page.getByRole('link', { name: 'Records' }).click();
  await page.getByRole('button', { name: '+ Create New', exact: true }).click();
  await page.getByLabel('Record name').fill('E2E inland tender');
  await page.getByRole('button', { name: 'Create', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Save', exact: true })).toBeVisible();
  recordUrl = new URL(page.url()).pathname;
  await page.getByLabel('EOI Reference Number').fill('EOI/E2E/001');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Edit', exact: true })).toBeVisible();
  await page.reload();
  await expect(page.getByLabel('EOI Reference Number')).toHaveValue('EOI/E2E/001');
  await expect(page.getByText('TRN-0001')).toBeVisible();
});

test('a record being edited is locked for the other member', async ({ browser }) => {
  const alem = await asUser(browser, 'alem');
  const bety = await asUser(browser, 'bety');
  await alem.goto(recordUrl);
  await alem.getByRole('button', { name: 'Edit', exact: true }).click();
  await expect(alem.getByRole('button', { name: 'Save', exact: true })).toBeVisible();

  await bety.goto(recordUrl);
  await expect(bety.getByText(/Locked by Alem Tesfaye since/)).toBeVisible();
  await expect(bety.getByRole('button', { name: 'Edit', exact: true })).toBeDisabled();
  await expect(alem.getByText(/Viewing:.*Bety Kebede/)).toBeVisible();

  await alem.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(bety.getByRole('button', { name: 'Edit', exact: true })).toBeEnabled({
    timeout: 20_000,
  });
  await alem.context().close();
  await bety.context().close();
});

test('adding a field in the form builder shows it on the record', async ({ page }) => {
  await login(page, 'alem');
  await page.getByRole('link', { name: 'Services & Forms' }).click();
  await page
    .getByRole('link', { name: /Transport/ })
    .first()
    .click();
  await page.getByRole('button', { name: 'Edit form', exact: true }).click();
  await page.getByRole('button', { name: '+ Field', exact: true }).first().click();
  await page.getByLabel('Label').fill('E2E Region');
  await page.getByRole('button', { name: 'Add field', exact: true }).click();
  await expect(page.getByText('E2E Region').first()).toBeVisible();
  await page.getByRole('button', { name: 'Done editing', exact: true }).click();
  await page.goto(recordUrl);
  await expect(page.getByLabel('E2E Region')).toBeVisible();
});

test('a note and a flag on the record', async ({ page }) => {
  await login(page, 'bety');
  await page.goto(recordUrl);
  await page.getByPlaceholder('Add a note…').fill('Please confirm the reference');
  await page.getByRole('button', { name: 'Add note', exact: true }).click();
  await expect(page.getByText('Please confirm the reference')).toBeVisible();
  await page.getByRole('button', { name: '+ Flag', exact: true }).click();
  await page.getByRole('button', { name: 'Raise flag', exact: true }).click();
  await expect(page.getByText('⚑ Needs review')).toBeVisible();
});

test('switching Contract Extension back to Not asks first and keeps the values', async ({
  page,
}) => {
  await login(page, 'alem');
  await page.goto(recordUrl);
  await page.getByRole('button', { name: 'Edit', exact: true }).click();
  await page.getByRole('button', { name: 'Request for Quotations (RFQ)' }).click();
  await page.getByRole('button', { name: 'Exist', exact: true }).click();
  await page.getByRole('button', { name: '+ Add Contract Extension' }).click();
  await page.getByLabel('Reason for Extension').fill('Waiting for the new tender');
  await page.getByRole('button', { name: 'Not', exact: true }).click();
  await expect(page.getByRole('alertdialog')).toBeVisible();
  await page.getByRole('button', { name: 'Keep “Exist”' }).click();
  await expect(page.getByLabel('Reason for Extension')).toBeVisible();
  await page.getByRole('button', { name: 'Not', exact: true }).click();
  await page.getByRole('button', { name: 'Yes, hide them' }).click();
  await expect(page.getByLabel('Reason for Extension')).toHaveCount(0);
  await page.getByRole('button', { name: 'Exist', exact: true }).click();
  await expect(page.getByLabel('Reason for Extension')).toHaveValue('Waiting for the new tender');
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
});

test('Word and Excel exports, and a backup, download as files', async ({ page }) => {
  await login(page, 'alem');
  await page.getByRole('link', { name: 'Reports' }).click();
  await page.getByRole('button', { name: '+ New report', exact: true }).click();
  await expect(page.getByText('Performance Summary').last()).toBeVisible();

  const [word] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: '⤓ Word', exact: true }).click(),
  ]);
  expect(word.suggestedFilename()).toMatch(/^Quarterly-Highlights_\d{4}-\d{2}-\d{2}\.docx$/);
  const [excel] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: '⤓ Excel', exact: true }).click(),
  ]);
  expect(excel.suggestedFilename()).toMatch(/\.xlsx$/);
  for (const d of [word, excel]) {
    const buf = await (await d.createReadStream()).toArray();
    expect(Buffer.concat(buf).subarray(0, 2).toString()).toBe('PK'); // a real Office (zip) file
  }

  await page.getByRole('link', { name: 'Settings' }).click();
  const downloads: string[] = [];
  page.on('download', (d) => downloads.push(d.suggestedFilename()));
  await page.getByRole('button', { name: 'Make backup now and download', exact: true }).click();
  await expect(page.getByText(/Backup made \(1 records\)/)).toBeVisible();
  await expect.poll(() => downloads.length).toBe(2);
  expect(downloads.sort()).toEqual([
    expect.stringMatching(/^etco-backup-.*\.json$/),
    expect.stringMatching(/^etco-backup-.*\.xlsx$/),
  ]);
});

test('dark mode and the Activity page', async ({ page }) => {
  await login(page, 'alem');
  await page.getByRole('button', { name: 'Switch theme', exact: true }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await page.getByRole('link', { name: 'Activity', exact: true }).click();
  await expect(page.getByText('exported a report to Word')).toBeVisible();
  await expect(page.getByText('made a backup')).toBeVisible();
  await page.getByRole('button', { name: 'Switch theme', exact: true }).click();
});
