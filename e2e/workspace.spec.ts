import { test, expect, type Page } from '@playwright/test';
async function shot(p: Page, name: string) {
  await p.evaluate(() => document.fonts.ready);
  await expect.poll(() => p.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBeTruthy();
  await p.screenshot({ path: `docs/screenshots/${name}.png` });
}
test('запуск, сворачивание, восстановление, разрешение, патч', async ({ page: p }) => {
  const errors: string[] = [];
  p.on('pageerror', (e) => errors.push(e.message));
  await p.goto('/');
  const start = p.getByText('Запустить агента', { exact: true });
  await expect(start).toBeVisible();
  for (const [width, height] of [
    [360, 800],
    [390, 844],
    [768, 1024],
    [1440, 900],
    [1280, 800],
  ]) {
    await p.setViewportSize({ width, height });
    await shot(p, `home-${width}`);
  }
  await start.click();
  await p.getByText('Подтвердить запуск').click();
  await expect(p.getByText('Журнал действий')).toBeVisible();
  await shot(p, 'running');
  await p.getByText('Свернуть').click();
  await p.setViewportSize({ width: 390, height: 844 });
  await p.getByText('Чат', { exact: true }).click();
  await p.locator('textarea').fill('Нужен пример кода');
  await p.locator('textarea').blur();
  await expect(p.locator('.mini')).toContainText('Нужно разрешение', { timeout: 15000 });
  await shot(p, 'minimized');
  await p.locator('.mini').click();
  await p.reload();
  await p.getByText('Проверить команду').click();
  await expect(p.getByRole('dialog')).toContainText('node --test search.test.mjs');
  await shot(p, 'approval');
  await p.getByText('Разрешить один раз').click();
  await expect(p.getByText('Скачать патч')).toBeVisible({ timeout: 15000 });
  await expect(p.getByText('Тесты: 3/3')).toBeVisible();
  await shot(p, 'result');
  await p.setViewportSize({ width: 1440, height: 900 });
  await p.locator('pre').first().scrollIntoViewIfNeeded();
  await shot(p, 'diff');
  const download = p.waitForEvent('download');
  await p.getByText('Скачать патч').click();
  expect((await download).suggestedFilename()).toMatch(/patch$/);
  await p.getByText('Применить к чистой копии и проверить').click();
  await expect(p.locator('p').filter({ hasText: '3/3' })).toBeVisible();
  await p.goto('/models/new');
  await expect(p.locator('textarea')).toHaveValue('Нужен пример кода');
  await p.getByLabel('Отправить').click();
  await expect(p.locator('.answer .actions')).toBeVisible({ timeout: 10000 });
  await shot(p, 'chat');
  expect(errors).toEqual([]);
});
test('отказ', async ({ page: p }) => {
  await p.goto('/agents/new');
  await p.getByText('Подтвердить запуск').click();
  await p.getByText('Проверить команду').click({ timeout: 15000 });
  await p.getByText('Отклонить', { exact: true }).click();
  await expect(p.getByText('Проверка отклонена', { exact: false }).first()).toBeVisible({ timeout: 10000 });
  await expect(p.getByText('Скачать патч')).toBeVisible();
  await shot(p, 'declined');
});
