import { expect, test, type Page } from '@playwright/test';

async function login(page: Page) {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('/');
  await page.getByTestId('unlock').click();
  await expect(page.getByTestId('menubar')).toBeVisible();
  await expect(page.getByTestId('dock')).toBeVisible();
  return errors;
}

async function launch(page: Page, name: string, testId: string) {
  await page.keyboard.press('Control+Space');
  await expect(page.getByTestId('spotlight')).toBeVisible();
  await page.keyboard.type(name);
  await page.keyboard.press('Enter');
  await expect(page.getByTestId(testId)).toBeVisible();
}

test('boots to the lock screen and logs in without errors', async ({ page }) => {
  const errors = await login(page);
  await expect(page.getByTestId('wallpaper')).toBeVisible();
  expect(errors).toEqual([]);
});

test('Spotlight does arithmetic', async ({ page }) => {
  await login(page);
  await page.keyboard.press('Control+Space');
  await page.keyboard.type('12*(3+4)');
  await expect(page.getByTestId('spotlight')).toContainText('84');
});

test('Spotlight offers a web search when nothing else matches', async ({ page }) => {
  await login(page);
  await page.keyboard.press('Control+Space');
  await page.keyboard.type('zqxj nothing matches this');
  await expect(page.locator('.sp-row')).toHaveCount(1);
  await expect(page.locator('.sp-row')).toContainText('Search the web for');
});

test('Terminal works with the virtual filesystem', async ({ page }) => {
  await login(page);
  await launch(page, 'Terminal', 'terminal');
  for (const line of ['cd Documents', 'echo "hello e2e" > e2e.txt', 'cat e2e.txt | wc -w']) {
    await page.keyboard.type(line);
    await page.keyboard.press('Enter');
  }
  await expect.poll(() => page.getByTestId('terminal').innerText()).toMatch(/wc -w\s+2\b/);
  await page.keyboard.type('ls');
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('terminal')).toContainText('e2e.txt');
});

test('Finder creates a folder with ⇧⌘N', async ({ page }) => {
  await login(page);
  await launch(page, 'Finder', 'finder');
  await page.keyboard.press('Control+Shift+N');
  await page.keyboard.type('E2E Folder');
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('finder')).toContainText('E2E Folder');
});

test('Reminders survive a reload', async ({ page }) => {
  await login(page);
  await launch(page, 'Reminders', 'reminders');
  await page.keyboard.press('Control+N');
  await page.keyboard.type('Persisted reminder');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Escape');
  await login(page);
  await launch(page, 'Reminders', 'reminders');
  await expect(page.getByTestId('reminders')).toContainText('Persisted reminder');
});

test('Notes strips scripts and event handlers from pasted HTML', async ({ page }) => {
  await page.goto('/');
  const out = await page.evaluate(async () => {
    // Served as an ES module by the Vite dev server.
    const mod = '/src/apps/notes/store.ts';
    const { sanitize } = (await import(/* @vite-ignore */ mod)) as { sanitize: (html: string) => string };
    (window as unknown as { pwned?: boolean }).pwned = false;
    const html = sanitize(
      '<b>bold</b><img src=x onerror="window.pwned=true"><script>window.pwned=true</script>' +
        '<a href="javascript:window.pwned=true">x</a><a href="https://example.com" onclick="x()">ok</a><iframe src="https://example.com"></iframe>',
    );
    const div = document.createElement('div');
    div.innerHTML = html;
    document.body.appendChild(div);
    await new Promise((r) => setTimeout(r, 50));
    div.remove();
    return { html, pwned: (window as unknown as { pwned?: boolean }).pwned };
  });
  expect(out.pwned).toBe(false);
  expect(out.html).toContain('<b>bold</b>');
  expect(out.html).toContain('href="https://example.com"');
  expect(out.html).not.toMatch(/script|onerror|onclick|javascript:|iframe/i);
});

test('dragging and resizing a window keeps it intact', async ({ page }) => {
  await login(page);
  await launch(page, 'Calendar', 'calendar');
  const win = page.locator('.window').first();
  const before = (await win.boundingBox())!;
  // Drag by the toolbar.
  await page.mouse.move(before.x + before.width / 2, before.y + 14);
  await page.mouse.down();
  await page.mouse.move(before.x + before.width / 2 + 120, before.y + 60, { steps: 6 });
  await page.mouse.up();
  const moved = (await win.boundingBox())!;
  expect(Math.round(moved.x - before.x)).toBe(120);
  expect(Math.round(moved.width)).toBe(Math.round(before.width));
  expect(Math.round(moved.height)).toBe(Math.round(before.height));
  // Resize from the right edge.
  await page.mouse.move(moved.x + moved.width - 1, moved.y + moved.height / 2);
  await page.mouse.down();
  await page.mouse.move(moved.x + moved.width + 79, moved.y + moved.height / 2, { steps: 6 });
  await page.mouse.up();
  const resized = (await win.boundingBox())!;
  expect(Math.round(resized.width - moved.width)).toBe(80);
  expect(Math.round(resized.height)).toBe(Math.round(moved.height));
});

test('a theme recolours windows and icons, and survives a reload', async ({ page }) => {
  await login(page);
  await launch(page, 'System Settings', 'settings');
  await page.locator('.st-item:has-text("Appearance")').click();
  const root = page.locator('html');
  const windowBg = () => root.evaluate((el) => el.style.getPropertyValue('--window-bg'));
  expect(await windowBg()).toBe('');

  await page.locator('.st-theme:has-text("Forest")').click();
  await expect.poll(windowBg).toMatch(/^hsl\(135 /);
  await expect(page.locator('.st-theme:has-text("Forest")')).toHaveAttribute('aria-checked', 'true');

  await page.locator('.st-look:has-text("Tinted")').click();
  await expect(page.locator('[data-testid=dock] svg[data-look=tinted]').first()).toBeVisible();

  await page.reload();
  await login(page);
  await expect.poll(windowBg).toMatch(/^hsl\(135 /);

  await launch(page, 'System Settings', 'settings');
  await page.locator('.st-item:has-text("Appearance")').click();
  await page.locator('.st-theme:has-text("Default")').click();
  await expect.poll(windowBg).toBe('');
});
