import { expect, test, type Page } from './isolatedTest';

const browserErrors = new WeakMap<Page, string[]>();

// The battle shell can be visible before the local upgrade fixture advances
// 0.7 simulated seconds. Slow WebKit frames are capped at five fixed steps.
const TEST_UPGRADE_READY_TIMEOUT_MS = 10_000;

test.beforeEach(async ({ page }) => {
  const errors: string[] = [];
  browserErrors.set(page, errors);
  page.on('pageerror', (error) => {
    errors.push(`pageerror: ${error.stack ?? error.message}`);
  });
  await page.exposeFunction('__kakomareRecordUnhandledRejection', (message: string) => {
    errors.push(`unhandledrejection: ${message}`);
  });
  await page.addInitScript(() => {
    window.addEventListener('unhandledrejection', (event) => {
      const reason: unknown = event.reason;
      let message: string;
      if (reason instanceof Error) message = reason.stack ?? reason.message;
      else if (typeof reason === 'string') message = reason;
      else {
        try { message = JSON.stringify(reason) ?? String(reason); }
        catch { message = String(reason); }
      }
      const record = (window as Window & {
        __kakomareRecordUnhandledRejection: (value: string) => Promise<void>;
      }).__kakomareRecordUnhandledRejection;
      void record(message).catch(() => undefined);
    });
  });
});

test.afterEach(async ({ page }) => {
  if (!page.isClosed()) await page.waitForTimeout(20);
  const errors = browserErrors.get(page) ?? [];
  expect(errors.length, `ブラウザ例外が発生しました:\n${errors.join('\n\n')}`).toBe(0);
});

async function enterHome(page: Page): Promise<void> {
  await page.goto('./?test=1');
  const name = page.locator('.name-input');
  await expect(page.locator('.name-input, [data-testid="start-game"]').first()).toBeVisible({ timeout: 10_000 });
  if (await name.isVisible()) {
    await name.fill('テスト守');
  }
  await expect(page.getByText('カコマレ', { exact: true }).first()).toBeVisible();
}

async function enterBattle(page: Page, query = '?test=1'): Promise<void> {
  await page.goto(`.${query}`);
  const name = page.locator('.name-input');
  await expect(page.locator('.name-input, [data-testid="start-game"]').first()).toBeVisible();
  if (await name.isVisible()) {
    await name.fill('戦闘確認');
  }
  await page.getByTestId('start-game').click();
  await expect(page.getByTestId('countdown-screen')).toBeVisible();
  await expect(page.getByTestId('countdown-number')).toHaveText('3');
  await expect(page.getByTestId('battle-screen')).toBeVisible({ timeout: 8000 });
}

test('ホームの任意名は保存され、消去でき、IME確定で開始しない', async ({ page }) => {
  await page.goto('./?test=1');
  await expect(page.locator('.name-input')).toBeVisible();
  await expect(page.getByTestId('start-game')).toBeEnabled();
  await expect(page.getByText('名前を入力すると、名前と記録がランキングに公開されます。空欄でも遊べます。')).toBeVisible();
  await page.locator('.name-input').fill('ひかり');
  await expect(page.getByText('ひかりさん、コアを守りましょう。')).toBeVisible();
  await page.reload();
  await expect(page.getByText('ひかりさん、コアを守りましょう。')).toBeVisible();
  await page.locator('.name-input').dispatchEvent('keydown',{key:'Enter',isComposing:true});
  await expect(page.getByTestId('start-game')).toBeVisible();
  await page.locator('.name-input').fill('');await page.reload();await expect(page.locator('.name-input')).toHaveValue('');
});

test('プレイするを連打しても無限の1プレイだけ開始して回数を1だけ増やす', async ({ page }) => {
  await enterHome(page);
  const stage = page.getByTestId('start-game');
  await stage.evaluate((button) => {
    (button as HTMLButtonElement).click();
    (button as HTMLButtonElement).click();
  });
  await expect(page.getByTestId('countdown-screen')).toHaveCount(1);
  const readStartState = () => page.evaluate(() => ({
    playCount: JSON.parse(localStorage.getItem('kakomare-save-v2') ?? '{}').statistics?.playCount ?? 0,
    rankingRuns: Object.keys(localStorage).filter((key) => key.startsWith('kakomare:ranking-run:v1:') && key.endsWith(':meta')).length,
  }));
  expect(await readStartState()).toEqual({ playCount: 0, rankingRuns: 0 });
  await expect(page.getByTestId('battle-screen')).toBeVisible({ timeout: 8000 });
  expect(await readStartState()).toEqual({ playCount: 1, rankingRuns: 1 });
});

test('名前を入れても戦闘前にページを閉じた開始は端末に数えない', async ({ page }) => {
  await enterHome(page);
  await page.getByTestId('start-game').click();
  await expect(page.getByTestId('countdown-number')).toHaveText('3');
  await page.reload();
  await expect(page.getByTestId('start-game')).toBeVisible();
  const playCount = await page.evaluate(() => JSON.parse(localStorage.getItem('kakomare-save-v2') ?? '{}').statistics?.playCount ?? 0);
  expect(playCount).toBe(0);
  expect(await page.evaluate(() => Object.keys(localStorage).some((key) => key.startsWith('kakomare:ranking-run:v1:')))).toBe(false);
});

test('3秒カウントダウン後に戦闘が始まり、ドラッグ照準と強化を使える', async ({ page }) => {
  await page.goto('./?test=1&upgrade=1');
  await page.locator('.name-input').fill('照準確認');
  await page.getByTestId('start-game').click();
  await expect(page.getByTestId('countdown-number')).toHaveText('3');
  await expect(page.getByTestId('countdown-number')).toHaveText('2', { timeout: 2500 });
  await expect(page.getByTestId('battle-screen')).toBeVisible({ timeout: 5000 });
  const canvas = page.locator('canvas');
  await canvas.hover({ position: { x: 180, y: 180 } });
  await page.mouse.down();
  await page.mouse.move(250, 180);
  await page.mouse.up();
  await expect(page.getByTestId('aim-state')).toContainText('手動照準');
  await expect(page.getByTestId('upgrade-candidate').first()).toBeVisible({ timeout: TEST_UPGRADE_READY_TIMEOUT_MS });
  await expect(page.locator('.upgrade-guide')).toContainText('候補名のボタンと装着場所のボタンだけ');
  await expect(page.locator('.upgrade-info-block').first()).toContainText('この強化の内容');
  await expect(page.locator('.upgrade-help-details summary').first()).toContainText('詳しい効果を見る');
  const upgradeControls = await page.locator('.modal-dialog button').evaluateAll((controls) => controls.map((control) => {
    const box = control.getBoundingClientRect();
    return { label: control.textContent ?? '', width: box.width, height: box.height };
  }));
  expect(upgradeControls.length).toBeGreaterThan(0);
  for (const control of upgradeControls) {
    expect(control.width, `${control.label} の幅`).toBeGreaterThanOrEqual(48);
    expect(control.height, `${control.label} の高さ`).toBeGreaterThanOrEqual(48);
  }
  await page.getByTestId('upgrade-candidate').first().click();
  await expect(page.getByTestId('upgrade-candidate').first()).toBeHidden();
});

test('強化候補は説明部分を押しても選択されず、選択ボタンだけが受付範囲になる', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await enterBattle(page, '?test=1&upgrade=1&seed=1');
  const candidate = page.locator('.upgrade-choice:not([aria-disabled="true"]):not(:disabled)').first();
  const card = candidate.locator('xpath=ancestor::article[contains(@class,"upgrade-card")]');
  await expect(candidate).toBeEnabled({ timeout: 3000 });
  const metrics = await candidate.evaluate((button) => {
    const cardNode = button.closest('.upgrade-card');
    if (!cardNode) throw new Error('候補カードが見つかりません。');
    const buttonBox = button.getBoundingClientRect();
    const cardBox = cardNode.getBoundingClientRect();
    return { buttonWidth: buttonBox.width, cardWidth: cardBox.width };
  });
  expect(metrics.buttonWidth).toBeLessThan(metrics.cardWidth - 8);
  await card.locator('.upgrade-info-explanation').click({ position: { x: 8, y: 8 } });
  await expect(page.locator('.upgrade-layer')).toHaveCount(1);
  await expect(candidate).toBeVisible();
  await candidate.click();
  await expect(page.locator('.upgrade-layer')).toHaveCount(0);
});

test('端末プロファイルを切り替え、広いPCでは固定サイズの戦闘画面を使う', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await enterBattle(page);
  await expect(page.locator('.app-root')).toHaveAttribute('data-device-profile', 'desktop');
  const desktopCanvas = await page.locator('.battle-canvas-shell').evaluate((node) => Math.round(node.getBoundingClientRect().width));
  expect(desktopCanvas).toBe(600);

  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.waitForTimeout(50);
  await expect(page.locator('.app-root')).toHaveAttribute('data-device-profile', 'desktop');
  const wideDesktopCanvas = await page.locator('.battle-canvas-shell').evaluate((node) => Math.round(node.getBoundingClientRect().width));
  expect(wideDesktopCanvas).toBe(desktopCanvas);

  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(50);
  await expect(page.locator('.app-root')).toHaveAttribute('data-device-profile', 'mobile');
});

test('狭い画面と文字200%でも強化候補を縦に読み、面を1回タップできる', async ({ page }) => {
  for (const viewport of [{ width: 320, height: 568 }, { width: 402, height: 874 }]) {
    await page.setViewportSize(viewport);
    await enterBattle(page, '?test=1&upgrade=1&seed=1');
    const candidates = page.getByTestId('upgrade-candidate');
    await expect(candidates.first()).toBeVisible({ timeout: 3000 });
    await page.evaluate(() => { document.documentElement.style.fontSize = '200%'; });
    const metrics = await page.locator('.upgrade-card').evaluateAll((cards) => cards.map((card) => {
      const box = card.getBoundingClientRect();
      const controls = [...card.querySelectorAll<HTMLButtonElement>('button')].map((button) => {
        const buttonBox = button.getBoundingClientRect();
        return { width: buttonBox.width, height: buttonBox.height };
      });
      return { left: box.left, right: box.right, width: box.width, controls };
    }));
    expect(metrics).toHaveLength(3);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
    for (const card of metrics) {
      expect(card.left).toBeGreaterThanOrEqual(0);
      expect(card.right).toBeLessThanOrEqual(viewport.width + 1);
      for (const control of card.controls) {
        expect(control.width).toBeGreaterThanOrEqual(48);
        expect(control.height).toBeGreaterThanOrEqual(48);
      }
    }
    await page.getByTestId('upgrade-placement').first().click();
    await expect(page.getByTestId('upgrade-candidate').first()).toBeHidden();
  }
});

test('強化中は背景操作を遮断し、フォーカス中の候補だけをEnterで選べる', async ({ page }) => {
  await enterBattle(page, '?test=1&upgrade=1');
  const candidates = page.getByTestId('upgrade-candidate');
  await expect(candidates.first()).toBeVisible({ timeout: 3000 });
  await expect(candidates.first()).toBeEnabled();
  await expect(page.locator('.battle-layout')).toHaveAttribute('inert', '');
  await page.keyboard.press('Escape');
  await expect(candidates.first()).toBeVisible();
  await expect(page.getByTestId('resume-button')).toHaveCount(0);

  const second = candidates.nth(1);
  const secondTitle = await second.textContent();
  await second.focus();
  await page.keyboard.press('Enter');
  await expect(candidates.first()).toBeHidden();
  await expect(page.getByTestId('battle-status')).toContainText(secondTitle ?? '');
  await expect(page.locator('.battle-layout')).not.toHaveAttribute('inert', '');
  await expect(page.getByTestId('pause-button')).toBeFocused();
});

test('除外操作後も有効な3枚の候補を維持する', async ({ page }) => {
  await enterBattle(page, '?test=1&upgrade=1');
  const candidates = page.getByTestId('upgrade-candidate');
  await expect(candidates.first()).toBeEnabled({ timeout: TEST_UPGRADE_READY_TIMEOUT_MS });
  const ban = page.locator('.upgrade-ban:not([disabled])').first();
  await expect(ban).toBeEnabled();
  await ban.click();
  await expect(candidates).toHaveCount(3);
  await expect(candidates.first()).toBeEnabled();
});

test('除外を使い切った後も新しい装置を面へ装着できる', async ({ page }) => {
  await enterBattle(page, '?test=1&upgrade=1&seed=1');
  const candidates = page.getByTestId('upgrade-candidate');
  await expect(candidates.first()).toBeVisible({ timeout: TEST_UPGRADE_READY_TIMEOUT_MS });
  const bans = page.locator('.upgrade-ban');
  await expect(bans).toHaveCount(3);
  // Endless has the same two exclusions for every player; consume both
  // through the displayed controls before installing the next random item.
  await expect(page.locator('.upgrade-tools-help')).toContainText('残り2回');
  await expect(bans.nth(2)).toBeEnabled();
  await bans.nth(2).click();
  await expect(page.locator('.upgrade-tools-help')).toContainText('残り1回');
  await expect(bans.nth(2)).toBeEnabled();
  await bans.nth(2).click();
  await expect(page.locator('.upgrade-tools-help')).toContainText('残り0回');
  await expect(bans.nth(2)).toBeDisabled();
  const newItemCard = page.locator('[data-testid="upgrade-card"]').filter({
    has: page.locator('[data-testid="upgrade-candidate"][aria-disabled="true"]'),
  }).first();
  await expect(newItemCard).toBeVisible({ timeout: 3000 });
  const replacementTitle = (await newItemCard.getByTestId('upgrade-candidate').textContent())?.trim() ?? '';
  const placement = newItemCard.getByTestId('upgrade-placement').first();
  await expect(placement).toBeEnabled({ timeout: 3000 });
  await placement.click();
  await expect(page.getByTestId('upgrade-candidate').first()).toBeHidden();
  await expect(page.getByTestId('build-list')).toContainText(replacementTitle);
});

test('一時停止と再開が二重開始なしで動く', async ({ page }) => {
  await enterBattle(page);
  await page.getByTestId('pause-button').click();
  await expect(page.getByTestId('resume-button')).toBeVisible();
  await page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await expect(page.getByRole('heading', { name: '画面を離れたため停止中' })).toBeVisible();
  await page.evaluate(() => Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' }));
  await page.getByTestId('resume-button').evaluate((resume) => { resume.click(); resume.click(); });
  await expect(page.getByTestId('resume-button')).toBeHidden();
  await expect(page.locator('.resume-countdown')).toBeVisible();
  await expect(page.locator('.resume-layer')).toHaveCount(1);
});

test('再開カウントダウン中のEscapeで裏側の戦闘を再開しない', async ({ page }) => {
  await enterBattle(page);
  await page.evaluate(() => window.dispatchEvent(new Event('orientationchange')));
  await expect(page.getByRole('heading', { name: '画面の向きが変わったため停止中' })).toBeVisible();
  await page.getByTestId('resume-button').click();
  await expect(page.locator('.resume-countdown')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('heading', { name: '戦闘を停止しました' })).toBeVisible();
  await expect(page.locator('.resume-layer')).toHaveCount(0);
  const pausedTime = await page.getByTestId('hud-time').textContent();
  await page.waitForTimeout(1_700);
  await expect(page.getByTestId('battle-status')).toHaveText('一時停止中');
  await expect(page.getByTestId('hud-time')).toHaveText(pausedTime ?? '');
  await page.getByTestId('resume-button').click();
  await expect(page.locator('.resume-countdown')).toBeVisible();
});

test('手動一時停止中の画面回転でも再開カウントダウンを要求する', async ({ page }) => {
  await enterBattle(page);
  await page.getByTestId('pause-button').click();
  await expect(page.getByRole('heading', { name: '戦闘を停止しました' })).toBeVisible();
  await page.evaluate(() => window.dispatchEvent(new Event('orientationchange')));
  await expect(page.getByRole('heading', { name: '画面の向きが変わったため停止中' })).toBeVisible();
  await page.getByTestId('resume-button').click();
  await expect(page.locator('.resume-countdown')).toBeVisible();
});

test('リタイアでは未確定記録を保存せず共有も表示しない', async ({ page }) => {
  await enterBattle(page);
  const before = await page.evaluate(() => JSON.parse(localStorage.getItem('kakomare-save-v2') ?? 'null'));
  page.once('dialog', (dialog) => { void dialog.accept(); });
  await page.getByTestId('pause-button').click();
  await page.getByRole('button', { name: 'リタイア' }).click();
  await expect(page.getByTestId('result-screen')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'プレイ終了' })).toBeVisible();
  await expect(page.getByRole('heading', { name: '記録は未確定です' })).toBeVisible();
  await expect(page.getByTestId('share-result')).toHaveCount(0);
  const after = await page.evaluate(() => JSON.parse(localStorage.getItem('kakomare-save-v2') ?? 'null'));
  expect(after.records).toEqual(before.records);
  expect(after.progress.parts).toBe(before.progress.parts);
  expect(after.statistics).toEqual(before.statistics);
});

test('敗北結果へ進み、結果画面の共有導線と実験場リンクを表示する', async ({ page }) => {
  await enterBattle(page, '?test=1&outcome=defeat&seed=1');
  await expect(page.getByTestId('result-screen')).toBeVisible({ timeout: 4000 });
  await expect(page.getByRole('heading', { name: '防衛失敗' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Xでシェア' })).toBeVisible();
  const deviceRecords = page.getByTestId('result-device-records');
  // This fixture ends before the first shot lands. Do not invent a weapon
  // contribution merely because the starting weapon was installed.
  await expect(deviceRecords).toContainText('記録された武器ダメージはありません');
  await expect(deviceRecords).not.toContainText('遠隔重力点');
  await expect(deviceRecords).not.toContainText('未採用');
  await expect(page.getByTestId('result-screen')).not.toContainText('weapon-');
  await expect(page.getByTestId('result-screen')).not.toContainText('方向別の被害');
  await expect(page.getByTestId('result-screen')).not.toContainText('強化順');
  await expect(page.getByTestId('result-screen')).not.toContainText('反響核');
  await expect(page.getByRole('link', { name: 'ランキング', exact: true })).toHaveAttribute('href', 'https://chameleonjp-lab.github.io/chameleonjp_lab/ranking.html?game=kakomare');
});

test('勝利結果へ進み、もう一度でカウントダウンを開始できる', async ({ page }) => {
  await enterBattle(page, '?test=1&outcome=victory');
  await expect(page.getByTestId('result-screen')).toBeVisible({ timeout: 5000 });
  await expect(page.getByRole('heading', { name: '防衛成功' })).toBeVisible();
  await expect(page.getByRole('button', { name: '次のステージへ' })).toHaveCount(0);
  const settled = await page.evaluate(() => JSON.parse(localStorage.getItem('kakomare-save-v2') ?? '{}'));
  await page.waitForTimeout(1_200);
  const afterWait = await page.evaluate(() => JSON.parse(localStorage.getItem('kakomare-save-v2') ?? '{}'));
  expect(afterWait.statistics.clearCount).toBe(1);
  expect(afterWait.statistics.clearCount).toBe(settled.statistics.clearCount);
  expect(afterWait.progress.parts).toBe(settled.progress.parts);
  await page.getByRole('button', { name: 'もう一度' }).click();
  await expect(page.getByTestId('countdown-screen')).toBeVisible();
});

test('旧ステージの解放を求めず毎回まっさらな無限プレイを始める', async ({ page }) => {
  test.setTimeout(35_000);
  await enterBattle(page, '?test=1&outcome=defeat');
  for (let run = 0; run < 3; run += 1) {
    await expect(page.getByTestId('result-screen')).toBeVisible({ timeout: 5000 });
    await page.getByRole('button', { name: 'もう一度', exact: true }).click();
    await expect(page.getByTestId('battle-screen')).toBeVisible({ timeout: 8000 });
    await expect(page.getByTestId('hud-level')).toHaveText('Lv1');
    await expect(page.getByTestId('build-list')).toContainText('連針砲 Lv1');
    await expect(page.getByTestId('hud-health')).toHaveText('100 / 100');
  }
  const unlocked = await page.evaluate(() => {
    const raw = localStorage.getItem('kakomare-save-v2');
    if (!raw) throw new Error('保存データがありません。');
    return (JSON.parse(raw) as { progress: { unlockedStages: string[] } }).progress.unlockedStages;
  });
  expect(unlocked).toEqual(['stage-1']);
});

test('ホームの開始は一つだけで、研究・記録・ステージ選択を表示しない', async ({ page }) => {
  await enterHome(page);
  await expect(page.getByRole('button', { name: '研究と記録' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'ステージ選択' })).toHaveCount(0);
  await expect(page.getByRole('heading', { name: '現在の記録' })).toHaveCount(0);
  await expect(page.getByTestId('start-game')).toHaveCount(1);
  await expect(page.getByTestId('start-game')).toHaveText('プレイする');
  await page.getByTestId('start-game').click();
  await expect(page.getByTestId('countdown-screen')).toBeVisible();
});

test('320px幅でも横スクロールを発生させない', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await enterHome(page);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});

test('縦横とデスクトップの戦闘画面が表示領域に収まり、主要表示の寸法を守る', async ({ page }) => {
  test.setTimeout(90_000);
  const viewports = [
    { width: 320, height: 568, portrait: true },
    { width: 375, height: 667, portrait: true },
    { width: 390, height: 844, portrait: true },
    { width: 402, height: 874, portrait: true },
    { width: 430, height: 932, portrait: true },
    { width: 844, height: 390, portrait: false },
    { width: 932, height: 430, portrait: false },
    { width: 1280, height: 720, portrait: false },
    { width: 1920, height: 1080, portrait: false },
  ];
  for (const viewport of viewports) {
    await page.setViewportSize(viewport);
    await enterBattle(page);
    const requiredSelectors = [
      '.app-root-battle',
      '.battle-shell',
      '.battle-header',
      '.pause-button',
      '.battle-layout',
      '.arena-column',
      '.battle-canvas-shell',
      '.aim-state',
      '.battle-panel',
      '.battle-hud',
      '.battle-loadout-button',
    ];
    for (const selector of requiredSelectors) {
      await expect(page.locator(selector), `${viewport.width}x${viewport.height}: ${selector} が1件存在する`).toHaveCount(1);
      await expect(page.locator(selector), `${viewport.width}x${viewport.height}: ${selector} が見える`).toBeVisible();
    }
    const metrics = await page.evaluate(() => {
      const measure = (selector: string): DOMRect => {
        const node = document.querySelector<HTMLElement>(selector);
        if (!node) throw new Error(`${selector} が見つかりません。`);
        return node.getBoundingClientRect();
      };
      const rect = (selector: string): { top: number; right: number; bottom: number; left: number; width: number; height: number } => {
        const value = measure(selector);
        return { top: value.top, right: value.right, bottom: value.bottom, left: value.left, width: value.width, height: value.height };
      };
      const fontSize = (selector: string): number => {
        const node = document.querySelector<HTMLElement>(selector);
        if (!node) throw new Error(`${selector} が見つかりません。`);
        return Number.parseFloat(window.getComputedStyle(node).fontSize);
      };
      const visibleButtons = [...document.querySelectorAll<HTMLButtonElement>('.battle-shell button')]
        .filter((node) => {
          const box = node.getBoundingClientRect();
          return box.width > 0 && box.height > 0;
        })
        .map((node) => ({ label: node.textContent ?? '', width: node.getBoundingClientRect().width, height: node.getBoundingClientRect().height }));
      return {
        documentWidth: document.documentElement.scrollWidth,
        documentHeight: document.documentElement.scrollHeight,
        viewportWidth: window.innerWidth,
        viewportHeight: window.innerHeight,
        root: rect('.app-root-battle'),
        shell: rect('.battle-shell'),
        header: rect('.battle-header'),
        pause: rect('.pause-button'),
        layout: rect('.battle-layout'),
        arena: rect('.arena-column'),
        canvas: rect('.battle-canvas-shell'),
        aim: rect('.aim-state'),
        panel: rect('.battle-panel'),
        loadoutButton: rect('.battle-loadout-button'),
        normalFontSizes: [
          fontSize('.battle-header .eyebrow'),
          fontSize('.aim-state'),
          fontSize('.hud-label'),
          fontSize('.build-panel h2'),
          fontSize('.build-list'),
        ],
        importantFontSizes: [fontSize('.hud-value')],
        visibleButtons,
      };
    });
    expect(metrics.documentWidth).toBeLessThanOrEqual(metrics.viewportWidth + 1);
    expect(metrics.documentHeight).toBeLessThanOrEqual(metrics.viewportHeight + 1);
    expect(metrics.shell.top).toBeGreaterThanOrEqual(metrics.root.top - 1);
    expect(metrics.shell.right).toBeLessThanOrEqual(metrics.root.right + 1);
    expect(metrics.shell.bottom).toBeLessThanOrEqual(metrics.root.bottom + 1);
    expect(metrics.shell.left).toBeGreaterThanOrEqual(metrics.root.left - 1);
    expect(metrics.pause.top).toBeGreaterThanOrEqual(metrics.header.top - 1);
    expect(metrics.pause.bottom).toBeLessThanOrEqual(metrics.header.bottom + 1);
    expect(metrics.pause.bottom).toBeLessThanOrEqual(metrics.canvas.top + 1);
    expect(metrics.layout.top).toBeGreaterThanOrEqual(metrics.header.bottom - 1);
    expect(metrics.layout.bottom).toBeLessThanOrEqual(metrics.shell.bottom + 1);
    expect(metrics.arena.top).toBeGreaterThanOrEqual(metrics.layout.top - 1);
    expect(metrics.arena.bottom).toBeLessThanOrEqual(metrics.layout.bottom + 1);
    expect(metrics.canvas.top).toBeGreaterThanOrEqual(metrics.arena.top - 1);
    expect(metrics.canvas.right).toBeLessThanOrEqual(metrics.arena.right + 1);
    expect(metrics.canvas.bottom).toBeLessThanOrEqual(metrics.arena.bottom + 1);
    expect(metrics.canvas.left).toBeGreaterThanOrEqual(metrics.arena.left - 1);
    expect(Math.abs(metrics.canvas.width - metrics.canvas.height)).toBeLessThanOrEqual(2);
    expect(metrics.aim.bottom).toBeLessThanOrEqual(metrics.arena.bottom + 1);
    expect(metrics.loadoutButton.top).toBeGreaterThanOrEqual(metrics.panel.top - 1);
    expect(metrics.loadoutButton.right).toBeLessThanOrEqual(metrics.panel.right + 1);
    expect(metrics.panel.top).toBeGreaterThanOrEqual(metrics.layout.top - 1);
    expect(metrics.panel.right).toBeLessThanOrEqual(metrics.layout.right + 1);
    expect(metrics.panel.bottom).toBeLessThanOrEqual(metrics.layout.bottom + 1);
    expect(metrics.panel.left).toBeGreaterThanOrEqual(metrics.layout.left - 1);
    expect(metrics.visibleButtons.length).toBeGreaterThan(0);
    for (const control of metrics.visibleButtons) {
      expect(control.width, `${viewport.width}x${viewport.height}: ${control.label} の幅`).toBeGreaterThanOrEqual(48);
      expect(control.height, `${viewport.width}x${viewport.height}: ${control.label} の高さ`).toBeGreaterThanOrEqual(48);
    }
    for (const size of metrics.normalFontSizes) expect(size).toBeGreaterThanOrEqual(14);
    for (const size of metrics.importantFontSizes) expect(size).toBeGreaterThanOrEqual(16);
    if (viewport.portrait) {
      expect(metrics.panel.top).toBeGreaterThanOrEqual(metrics.arena.bottom - 1);
      await expect(page.locator('.build-panel')).toBeHidden();
      await expect(page.locator('.battle-controls')).toBeHidden();
      expect(metrics.canvas.width).toBeGreaterThanOrEqual(viewport.width - 18);
    } else {
      expect(metrics.panel.left).toBeGreaterThanOrEqual(metrics.arena.right - 1);
      await expect(page.locator('.build-panel')).toBeVisible();
      await expect(page.locator('.build-list')).toBeVisible();
    }
  }
});

test('320x480でも戦場を優先し、装置一覧は一時停止から確認できる', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 480 });
  await enterBattle(page);
  await expect(page.locator('.build-panel')).toBeHidden();
  await page.getByTestId('pause-button').click();
  await page.getByRole('button', { name: '装置を確認する' }).click();
  await expect(page.getByTestId('pause-loadout')).toContainText('連針砲 Lv1');
  const metrics = await page.evaluate(() => {
    const measure = (selector: string): { top: number; bottom: number; height: number } => {
      const node = document.querySelector<HTMLElement>(selector);
      if (!node) throw new Error(`${selector} が見つかりません。`);
      const box = node.getBoundingClientRect();
      return { top: box.top, bottom: box.bottom, height: box.height };
    };
    const panel = document.querySelector<HTMLElement>('.battle-panel');
    if (!panel) throw new Error('.battle-panel が見つかりません。');
    const canvas = document.querySelector<HTMLElement>('.battle-canvas-shell');
    if (!canvas) throw new Error('.battle-canvas-shell が見つかりません。');
    return {
      shell: measure('.battle-shell'),
      layout: measure('.battle-layout'),
      arena: measure('.arena-column'),
      panel: measure('.battle-panel'),
      canvasWidth: canvas.getBoundingClientRect().width,
      panelScrollHeight: panel.scrollHeight,
      panelClientHeight: panel.clientHeight,
    };
  });
  expect(metrics.arena.bottom).toBeLessThanOrEqual(metrics.layout.bottom + 1);
  expect(metrics.panel.top).toBeGreaterThanOrEqual(metrics.arena.bottom - 1);
  expect(metrics.panel.bottom).toBeLessThanOrEqual(metrics.layout.bottom + 1);
  expect(metrics.panel.bottom).toBeLessThanOrEqual(metrics.shell.bottom + 1);
  expect(metrics.canvasWidth).toBeGreaterThanOrEqual(280);
  expect(metrics.panelScrollHeight).toBeLessThanOrEqual(metrics.panelClientHeight + 1);
});

test('320x568で文字を200%相当に拡大しても戦闘操作を画面内に保つ', async ({ page }) => {
  for (const fontFamily of ['', 'monospace']) {
    await page.setViewportSize({ width: 320, height: 568 });
    await enterBattle(page);
    await page.addStyleTag({ content: `:root { font-size: 32px !important; ${fontFamily ? `font-family: ${fontFamily} !important;` : ''} }` });
    const metrics = await page.evaluate(() => {
      const rect = (selector: string): DOMRect => {
        const node = document.querySelector<HTMLElement>(selector);
        if (!node) throw new Error(`${selector} が見つかりません。`);
        return node.getBoundingClientRect();
      };
      const panel = document.querySelector<HTMLElement>('.battle-panel');
      if (!panel) throw new Error('.battle-panel が見つかりません。');
      const canvasShell = document.querySelector<HTMLElement>('.battle-canvas-shell');
      if (!canvasShell) throw new Error('.battle-canvas-shell が見つかりません。');
      return {
        viewportHeight: window.innerHeight,
        documentHeight: document.documentElement.scrollHeight,
        fontFamily: getComputedStyle(document.documentElement).fontFamily,
        shell: rect('.battle-shell').toJSON(),
        layout: rect('.battle-layout').toJSON(),
        header: rect('.battle-header').toJSON(),
        pause: rect('.pause-button').toJSON(),
        pending: rect('.battle-loadout-button').toJSON(),
        canvas: rect('.battle-canvas-shell').toJSON(),
        innerCanvas: rect('.game-mount canvas').toJSON(),
        canvasShellClientWidth: canvasShell.clientWidth,
        canvasShellClientHeight: canvasShell.clientHeight,
        canvasShellScrollWidth: canvasShell.scrollWidth,
        canvasShellScrollHeight: canvasShell.scrollHeight,
        panel: rect('.battle-panel').toJSON(),
        panelClientHeight: panel.clientHeight,
        buildVisible: Boolean(panel.querySelector('.build-panel')?.getBoundingClientRect().width),
      };
    });
    if (fontFamily) expect(metrics.fontFamily).toContain(fontFamily);
    expect(metrics.documentHeight).toBeLessThanOrEqual(metrics.viewportHeight + 1);
    expect(metrics.pause.top).toBeGreaterThanOrEqual(metrics.header.top - 1);
    expect(metrics.pause.bottom).toBeLessThanOrEqual(metrics.header.bottom + 1);
    expect(metrics.pause.bottom).toBeLessThanOrEqual(metrics.canvas.top + 1);
    expect(metrics.pending.height).toBeGreaterThanOrEqual(48);
    expect(metrics.canvas.width).toBeGreaterThanOrEqual(240);
    expect(Math.abs(metrics.canvas.width - metrics.canvas.height)).toBeLessThanOrEqual(2);
    expect(metrics.innerCanvas.top).toBeGreaterThanOrEqual(metrics.canvas.top - 1);
    expect(metrics.innerCanvas.right).toBeLessThanOrEqual(metrics.canvas.right + 1);
    expect(metrics.innerCanvas.bottom).toBeLessThanOrEqual(metrics.canvas.bottom + 1);
    expect(metrics.innerCanvas.left).toBeGreaterThanOrEqual(metrics.canvas.left - 1);
    expect(metrics.canvasShellScrollWidth).toBeLessThanOrEqual(metrics.canvasShellClientWidth + 1);
    expect(metrics.canvasShellScrollHeight).toBeLessThanOrEqual(metrics.canvasShellClientHeight + 1);
    expect(metrics.panel.bottom).toBeLessThanOrEqual(metrics.viewportHeight + 1);
    expect(metrics.panel.bottom).toBeLessThanOrEqual(metrics.shell.bottom + 1);
    expect(metrics.panel.bottom).toBeLessThanOrEqual(metrics.layout.bottom + 1);
    expect(metrics.panelClientHeight).toBeGreaterThan(0);
    expect(metrics.buildVisible).toBe(false);
  }
});

test('タップ、二重タップ、長押しでは照準を勝手に切り替えない', async ({ page }) => {
  await enterBattle(page);
  const canvas = page.locator('canvas');
  await canvas.dblclick({ position: { x: 180, y: 180 } });
  await canvas.click({ position: { x: 180, y: 180 } });
  await canvas.dispatchEvent('pointerdown', { pointerId: 1, clientX: 180, clientY: 180 });
  await page.waitForTimeout(350);
  await canvas.dispatchEvent('pointerup', { pointerId: 1, clientX: 180, clientY: 180 });
  await expect(page.getByTestId('aim-state')).toHaveText('自動照準');
});

test('画面回転と非表示からの復帰で戦闘を一時停止する', async ({ page }) => {
  await enterBattle(page);
  await page.evaluate(() => window.dispatchEvent(new Event('orientationchange')));
  await expect(page.getByRole('heading', { name: '画面の向きが変わったため停止中' })).toBeVisible();
  await page.getByTestId('resume-button').click();
  await page.waitForTimeout(1_700);
  await page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await expect(page.getByRole('heading', { name: '画面を離れたため停止中' })).toBeVisible();
  await page.evaluate(() => Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' }));
  await page.getByTestId('resume-button').click();
  await page.waitForTimeout(250);
  await page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await expect(page.getByRole('heading', { name: '画面を離れたため停止中' })).toBeVisible();
  await page.evaluate(() => Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' }));
  await page.getByTestId('resume-button').click();
  await page.waitForTimeout(1_700);
  await expect(page.getByTestId('pause-button')).toBeVisible();
});

test('共有できない環境では画面内のコピー欄へ切り替える', async ({ page }) => {
  await page.addInitScript(() => {
    window.open = () => null;
    Object.defineProperty(Navigator.prototype, 'clipboard', { configurable: true, value: undefined });
  });
  await enterHome(page);
  await page.getByTestId('share-home').click();
  await expect(page.getByTestId('manual-share-copy')).toBeVisible();
  await expect(page.locator('.share-text')).toContainText('全方位防衛ゲーム「カコマレ」');
  await expect(page.locator('.share-text')).toContainText('/kakomare/');
  await expect(page.locator('.share-text')).toContainText('#カコマレ #ゲーム制作');
  await expect(page.locator('.share-text')).toBeFocused();
  await expect(page.locator('.page-shell')).toHaveAttribute('inert', '');
  await page.keyboard.press('Shift+Tab');
  await expect(page.getByRole('button', { name: '閉じる' })).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(page.locator('.share-text')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(page.locator('.share-modal')).toHaveCount(0);
  await expect(page.locator('.page-shell')).not.toHaveAttribute('inert', '');
  await expect(page.getByTestId('share-home')).toBeFocused();
});

test('Xの投稿画面を開いてもクリップボードへコピーしない', async ({ page }) => {
  await page.addInitScript(() => {
    (window as Window & { copyAttempts?: number }).copyAttempts = 0;
    window.open = () => ({ opener: null }) as Window;
    Object.defineProperty(Navigator.prototype, 'clipboard', {
      configurable: true,
      value: { writeText: () => { (window as Window & { copyAttempts?: number }).copyAttempts = ((window as Window & { copyAttempts?: number }).copyAttempts ?? 0) + 1; return Promise.resolve(); } },
    });
  });
  await enterHome(page);
  await page.getByTestId('share-home').click();
  await page.waitForTimeout(100);
  expect(await page.evaluate(() => (window as Window & { copyAttempts?: number }).copyAttempts)).toBe(0);
  await expect(page.locator('.share-modal')).toHaveCount(0);
});

test('ホーム共有と結果共有で異なる文章を生成する', async ({ page }) => {
  await page.addInitScript(() => {
    window.open = () => null;
    Object.defineProperty(Navigator.prototype, 'clipboard', { configurable: true, value: undefined });
  });
  await enterHome(page);
  await page.getByTestId('share-home').click();
  const homeText = await page.locator('.share-text').inputValue();
  await page.getByRole('button', { name: '閉じる' }).click();
  await enterBattle(page, '?test=1&outcome=defeat');
  await expect(page.getByTestId('result-screen')).toBeVisible({ timeout: 4000 });
  await page.getByTestId('share-result').click();
  const resultText = await page.locator('.share-text').inputValue();
  expect(resultText).not.toBe(homeText);
  expect(resultText).toContain('点');
});

test('保存領域への書き込み失敗を画面遷移後も表示する', async ({ page }) => {
  await page.addInitScript(() => {
    const setItem = Storage.prototype.setItem;
    Storage.prototype.setItem = function persistOrFail(key: string, value: string): void {
      if (key === 'kakomare-save-v2') throw new DOMException('容量不足', 'QuotaExceededError');
      setItem.call(this, key, value);
    };
  });
  await page.goto('./?test=1');
  await page.locator('.name-input').fill('保存失敗確認');
  await expect(page.locator('.notice')).toContainText('端末へ保存できませんでした');
  await page.getByTestId('start-game').click();
  await expect(page.getByTestId('countdown-screen')).toBeVisible();
  await expect(page.locator('.notice')).toContainText('端末へ保存できませんでした');
});

test('破損保存を白画面にせず退避を保持し、設定にデータ操作を出さない', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('kakomare-save-v2', '{broken');
    Object.defineProperty(Navigator.prototype, 'clipboard', { configurable: true, value: undefined });
  });
  await page.goto('./?test=1');
  await expect(page.locator('.name-input')).toBeVisible();
  await expect(page.locator('.notice')).toContainText('保存データを読み込めなかった');
  await page.locator('.name-input').fill('復旧確認');
  await page.getByRole('button', { name: '設定' }).click();
  await expect(page.getByTestId('copy-damaged-save')).toHaveCount(0);
  await expect(page.getByTestId('export-save')).toHaveCount(0);
  await expect(page.getByTestId('import-save')).toHaveCount(0);
  await expect(page.getByRole('button', { name: /初期化/ })).toHaveCount(0);
  expect(await page.evaluate(() => Object.keys(localStorage).some((key) => localStorage.getItem(key) === '{broken'))).toBe(true);
});


// V0: state injection is only setup. All selection/defer/resume actions use DOM buttons.
async function chooseV0Upgrade(page: Page): Promise<void> {
  const existing = page.locator('[data-testid="upgrade-candidate"]:not([aria-disabled="true"])').first();
  await expect(existing).toBeEnabled();
  await existing.click();
}

async function deferV0Upgrades(page: Page): Promise<void> {
  for (let count = 0; count < 3; count += 1) await chooseV0Upgrade(page);
  await page.getByRole('button', { name: '残りを保留して戦闘へ戻る' }).click();
  await page.getByTestId('battle-loadout-button').click();
  await expect(page.getByTestId('pending-upgrade-from-loadout')).toBeVisible();
  await page.getByRole('button', { name: '再開', exact: true }).click();
  await expect(page.getByTestId('battle-loadout-button')).toBeVisible();
}

test('P16-01/03: 154経験値の保留を追加撃破なしに画面ボタンで再開し連打しても一度だけ消費する', async ({ page }) => {
  await enterBattle(page, '?test=1&upgrade=1&testXp=154&seed=123');
  await deferV0Upgrades(page);
  await page.getByTestId('battle-loadout-button').click();
  const pending = page.getByTestId('pending-upgrade-from-loadout');
  await expect(pending).toHaveAccessibleName('保留中の強化を選ぶ（1回）');
  await expect(page.locator('.upgrade-layer')).toHaveCount(0);
  await pending.evaluate((button) => { (button as HTMLButtonElement).click(); (button as HTMLButtonElement).click(); });
  await expect(page.locator('.upgrade-layer')).toHaveCount(1);
  await chooseV0Upgrade(page);
  await expect(page.getByTestId('battle-loadout-button')).toBeVisible();
  await expect(page.getByTestId('hud-level')).toContainText('5');
  await expect(page.getByTestId('hud-xp')).toContainText('0 / 61');
  await expect(page.locator('.resume-layer, .pause-layer')).toHaveCount(0);
});

test('P16-05/X10: 強化中の非表示と回転は同じ候補を保ち画面で確定後に明示再開できる', async ({ page }) => {
  await enterBattle(page, '?test=1&upgrade=1&testXp=25&seed=123');
  await expect(page.getByTestId('upgrade-card')).toHaveCount(3);
  const candidates = await page.getByTestId('upgrade-card').evaluateAll((cards) => cards.map((card) => card.getAttribute('data-candidate-id')));
  const xp = await page.getByTestId('hud-xp').textContent();
  await page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
    document.dispatchEvent(new Event('visibilitychange'));
    window.dispatchEvent(new Event('orientationchange'));
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  expect(await page.getByTestId('upgrade-card').evaluateAll((cards) => cards.map((card) => card.getAttribute('data-candidate-id')))).toEqual(candidates);
  await expect(page.getByTestId('hud-xp')).toHaveText(xp ?? '');
  await chooseV0Upgrade(page);
  await expect(page.locator('.pause-layer')).toBeVisible();
  await page.getByTestId('resume-button').click();
  await expect(page.locator('.resume-layer')).toHaveCount(0, { timeout: 4000 });
  await expect(page.locator('.pause-layer, .upgrade-layer')).toHaveCount(0);
});

test('強化候補を開いた直後の再読込でも選択前の画面から再開する', async ({ page }) => {
  await enterBattle(page, '?test=1&upgrade=1&testXp=25&seed=123');
  await expect(page.getByTestId('upgrade-card')).toHaveCount(3);
  const candidates = await page.getByTestId('upgrade-card').evaluateAll((cards) => cards.map((card) => card.getAttribute('data-candidate-id')));
  const xp = await page.getByTestId('hud-xp').textContent();

  await page.reload({ waitUntil: 'domcontentloaded' });
  await expect(page.getByTestId('resume-saved-run')).toBeVisible({ timeout: 10_000 });
  await page.locator('.name-input').fill('次回からの名前');
  await page.getByTestId('resume-saved-run').click();
  await expect(page.getByTestId('battle-screen')).toBeVisible({ timeout: 8_000 });
  await expect(page.locator('.pause-layer')).toBeVisible({ timeout: 4_000 });
  await page.getByTestId('resume-button').click();
  await expect(page.getByTestId('upgrade-card')).toHaveCount(3);
  expect(await page.getByTestId('upgrade-card').evaluateAll((cards) => cards.map((card) => card.getAttribute('data-candidate-id')))).toEqual(candidates);
  await expect(page.getByTestId('hud-xp')).toHaveText(xp ?? '');
  const savedRunName = await page.evaluate(() => JSON.parse(localStorage.getItem('kakomare-run-save-v3') ?? '{}').rankingName);
  expect(savedRunName).toBe('戦闘確認');
  await chooseV0Upgrade(page);
  await expect(page.locator('.upgrade-layer')).toHaveCount(0);
});

test('P16-07: 保留から構成・停止・再開・強化・終了を画面操作できる', async ({ page }) => {
  await enterBattle(page, '?test=1&upgrade=1&testXp=154&seed=123');
  await deferV0Upgrades(page);
  await page.getByTestId('pause-button').click();
  await page.getByRole('button', { name: '装置を確認する', exact: true }).click();
  await expect(page.getByTestId('pause-loadout')).toBeVisible();
  await page.getByRole('button', { name: '一時停止へ戻る', exact: true }).click();
  await page.getByTestId('resume-button').click();
  await page.getByTestId('battle-loadout-button').click();
  await page.getByTestId('pending-upgrade-from-loadout').click();
  await chooseV0Upgrade(page);
  await page.getByTestId('pause-button').click();
  page.once('dialog', (dialog) => void dialog.accept());
  await page.getByRole('button', { name: 'リタイア', exact: true }).click();
  await expect(page.getByTestId('result-screen')).toBeVisible({ timeout: 5000 });
  await expect(page.locator('.upgrade-layer')).toHaveCount(0);
});

test('戦闘画面の装置確認は一時停止メニューへ戻らず再開だけを表示する', async ({ page }) => {
  await enterBattle(page);
  await page.getByTestId('battle-loadout-button').click();
  await expect(page.getByTestId('pause-loadout')).toBeVisible();
  await expect(page.getByRole('button', { name: '一時停止へ戻る', exact: true })).toHaveCount(0);
  await expect(page.locator('.pause-view-actions-single')).toBeVisible();
  const resume = page.getByRole('button', { name: '再開', exact: true });
  await expect(resume).toBeVisible();
  await resume.click();
  await expect(page.locator('.pause-layer')).toHaveCount(0);
});

test('V3/A09: 停止中の装置確認から同種の空き面へ移設できる', async ({ page }) => {
  await enterBattle(page);
  await page.getByTestId('pause-button').click();
  await page.getByRole('button', { name: '装置を確認する', exact: true }).click();
  const loadout = page.getByTestId('pause-loadout');
  await expect(loadout).toBeVisible();
  await expect(loadout).toContainText('武器面1（内側・上）：連針砲 Lv1');

  await expect(loadout.getByTestId('placement-preview').first()).toBeVisible();
  await expect(loadout.locator('.loadout-help')).not.toHaveAttribute('open', '');
  await loadout.getByTestId('placement-preview-toggle').click();
  await expect(loadout.locator('.loadout-help')).toHaveAttribute('open', '');
  await loadout.locator('.placement-node.placement-occupied[data-kind="weapon"][data-slot="0"]').click();
  const weaponDetails = loadout.locator('[data-placement="weapon:0"]');
  await expect(weaponDetails).toHaveAttribute('open', '');
  await expect(weaponDetails).toContainText('連針砲 Lv1');
  await expect(loadout.locator('.placement-node.placement-empty[data-kind="weapon"][data-slot="1"]')).toBeVisible();
  const move = loadout.getByTestId('placement-source').first();
  await expect(move).toBeEnabled();
  await move.click();
  await loadout.locator('[data-testid="placement-destination"][data-slot="1"]').click();
  await expect(loadout).toContainText('レベルは変わりません');
  await loadout.getByTestId('placement-confirm').click();
  await expect(loadout).toContainText('武器面2（内側・右下）：連針砲 Lv1');
  await expect(loadout).not.toContainText('武器面1（内側・上）：連針砲 Lv1');

  await page.getByRole('button', { name: '一時停止へ戻る', exact: true }).click();
  await page.getByTestId('resume-button').click();
  await expect(page.locator('.pause-layer')).toHaveCount(0);
});

test('P16-01: test指定なしの画面では経験値注入を有効にしない', async ({ page }) => {
  await enterBattle(page, '?upgrade=1&testXp=154&seed=123&fullLoadout=1');
  await page.waitForTimeout(1000);
  await expect(page.locator('.upgrade-layer')).toHaveCount(0);
  await expect(page.getByTestId('battle-loadout-button')).toBeVisible();
  await expect(page.getByTestId('build-list')).not.toContainText('補助面');
});

test('満枠でも武器を選び、番号見本と交換後Lv3・分岐を確認して一度だけ確定できる', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await enterBattle(page, '?test=1&upgrade=1&testXp=25&fullLoadout=1&seed=1');
  const card = page.locator('[data-candidate-id="weapon:mortar:replace"]');
  await expect(card).toBeVisible();
  const scrollState = await page.locator('.upgrade-layer').evaluate((layer) => {
    const dialog = layer.querySelector<HTMLElement>('.modal-dialog');
    if (!dialog) throw new Error('強化ダイアログが見つかりません。');
    layer.scrollTop = layer.scrollHeight;
    return {
      layerClientHeight: layer.clientHeight,
      layerScrollHeight: layer.scrollHeight,
      layerScrollTop: layer.scrollTop,
      dialogClientHeight: dialog.clientHeight,
      dialogScrollHeight: dialog.scrollHeight,
    };
  });
  expect(scrollState.layerScrollHeight).toBeGreaterThan(scrollState.layerClientHeight);
  expect(scrollState.layerScrollTop + scrollState.layerClientHeight).toBeGreaterThanOrEqual(scrollState.layerScrollHeight - 1);
  expect(scrollState.dialogScrollHeight - scrollState.dialogClientHeight).toBeLessThanOrEqual(1);
  await expect(card).toHaveClass(/upgrade-kind-weapon/);
  await expect(card.locator('.placement-node')).toHaveCount(18);
  await expect(card.getByTestId('upgrade-placement')).toHaveCount(9);
  const oldXp = await page.getByTestId('hud-xp').textContent();
  const outputHelp = card.locator('details[data-slot="0"]');
  await expect(card.getByTestId('upgrade-placement').first()).toBeEnabled();
  await card.locator('.placement-node.placement-interactive[data-kind="weapon"][data-slot="0"]').click();
  await expect(outputHelp).toHaveAttribute('open', '');
  await outputHelp.locator('summary').click();
  await outputHelp.locator('summary').click();
  await expect(outputHelp.locator('.equipment-help')).toContainText('出力環: 接続中の武器の基礎威力に加算されます。');
  const cardBox = await card.boundingBox();
  const outputHelpBox = await outputHelp.locator('.equipment-help').boundingBox();
  expect(cardBox).not.toBeNull();
  expect(outputHelpBox).not.toBeNull();
  expect(outputHelpBox?.width ?? 0).toBeGreaterThan((cardBox?.width ?? 0) * 0.7);
  const placementBox = await card.getByTestId('upgrade-placement').first().boundingBox();
  expect(placementBox?.height ?? 0).toBeLessThan(220);
  await outputHelp.locator('summary').click();
  const brakeHelp = card.locator('details[data-slot="3"]');
  await brakeHelp.locator('summary').click();
  await expect(brakeHelp.locator('.equipment-help')).toContainText('制動環は、この武器では固有の発動条件がありません。');
  await expect(page.getByTestId('hud-xp')).toHaveText(oldXp ?? '');
  await brakeHelp.locator('summary').click();
  await card.locator('[data-testid="upgrade-placement"][data-slot="0"]').click();
  await expect(card).toContainText('連針砲 Lv3を外し、新しい装備をLv3');
  await expect(card.getByTestId('upgrade-replacement-confirm')).toHaveCount(2);
  await expect(page.getByTestId('hud-xp')).toHaveText(oldXp ?? '');
  await page.screenshot({ path: testInfo.outputPath('weapon-replacement.png'), fullPage: true });
  await card.getByTestId('upgrade-replacement-confirm').first().evaluate((button) => { (button as HTMLButtonElement).click(); (button as HTMLButtonElement).click(); });
  await expect(page.locator('.upgrade-layer')).toHaveCount(0);
  await expect(page.getByTestId('build-list')).toContainText('武器面1: 曲射砲 Lv3');
  await expect(page.getByTestId('build-list')).not.toContainText('武器面1: 連針砲');
  await expect(page.getByTestId('hud-level')).toContainText('Lv2');
  await page.getByTestId('pause-button').click();
  await page.getByRole('button', { name: '装置を確認する', exact: true }).click();
  await expect(page.getByTestId('pause-loadout').getByTestId('placement-preview').first()).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('numbered-placement.png'), fullPage: true });
});

test('満枠の補助交換を金色のカードで確認し、主な結果だけを表示する', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 375, height: 667 });
  await enterBattle(page, '?test=1&upgrade=1&testXp=25&fullLoadout=1&seed=5');
  const card = page.locator('[data-candidate-id="support:veil:replace"]');
  await expect(card).toBeVisible();
  await expect(card).toHaveClass(/upgrade-kind-support/);
  const colors = await page.locator('.upgrade-kind-weapon, .upgrade-kind-support').evaluateAll((cards) => cards.map((card) => getComputedStyle(card).borderColor));
  expect(new Set(colors).size).toBe(2);
  await card.locator('[data-testid="upgrade-placement"][data-slot="0"]').click();
  await expect(card).toContainText('出力環 Lv3を外し、新しい装備をLv3');
  await card.getByTestId('upgrade-replacement-confirm').click();
  await expect(page.getByTestId('build-list')).toContainText('補助面1: 薄幕環 Lv3');
  await page.getByTestId('pause-button').click();
  page.once('dialog', (dialog) => void dialog.accept());
  await page.getByRole('button', { name: 'リタイア', exact: true }).click();
  const result = page.getByTestId('result-screen');
  await expect(result).toBeVisible();
  await expect(result).not.toContainText(/反響核|方向別|weapon-|強化順|獲得した装備|未使用/);
  await expect(page.getByTestId('result-again')).toBeVisible();
  expect(await result.locator('.result-weapon-entry').count()).toBeLessThanOrEqual(3);
  await page.screenshot({ path: testInfo.outputPath('compact-result.png'), fullPage: true });
});


test('P16-03/07: 3回の再戦で前プレイの保留・停止ボタンが現在のプレイを変更しない', async ({ page }) => {
  test.setTimeout(60000);
  await enterBattle(page, '?test=1&upgrade=1&testXp=154&seed=123');
  for (let run = 0; run < 4; run += 1) {
    await deferV0Upgrades(page);
    await page.evaluate(() => {
      const saved = window as Window & { oldV0Pending?: HTMLButtonElement; oldV0Pause?: HTMLButtonElement };
      saved.oldV0Pending?.click();
      saved.oldV0Pause?.click();
    });
    await expect(page.locator('.upgrade-layer, .pause-layer')).toHaveCount(0);
    await expect(page.getByTestId('battle-loadout-button')).toBeVisible();
    await page.evaluate(() => {
      const saved = window as Window & { oldV0Pending?: HTMLButtonElement; oldV0Pause?: HTMLButtonElement };
      saved.oldV0Pending = document.querySelector<HTMLButtonElement>('[data-testid="battle-loadout-button"]') ?? undefined;
      saved.oldV0Pause = document.querySelector<HTMLButtonElement>('[data-testid="pause-button"]') ?? undefined;
    });
    await page.getByTestId('pause-button').click();
    page.once('dialog', (dialog) => void dialog.accept());
    await page.getByRole('button', { name: 'リタイア', exact: true }).click();
    await expect(page.getByTestId('result-screen')).toBeVisible();
    await expect(page.locator('.upgrade-layer')).toHaveCount(0);
    if (run < 3) {
      await page.getByRole('button', { name: 'もう一度', exact: true }).click();
      await expect(page.getByTestId('battle-screen')).toBeVisible({ timeout: 8000 });
    }
  }
});


test('空白名で開始して結果とランキング・共有を使い、後の改名で公開しない', async ({page})=>{
 const writes:string[]=[];
 await page.route('https://**.supabase.co/**', async route=>{writes.push(route.request().url());await route.fulfill({status:503,body:'{}'});});
 await page.goto('./?test=1&outcome=defeat');
 await page.locator('.name-input').fill('   ');await page.getByTestId('start-game').click();
 await expect(page.getByRole('heading',{name:'防衛失敗'})).toBeVisible({timeout:10000});
 await expect(page.getByTestId('ranking-status')).toContainText('今回の結果は公開登録しません');
 await expect(page.getByRole('button',{name:'Xでシェア'})).toBeVisible();
 expect(writes).toEqual([]);
 await page.getByRole('button',{name:'ホーム',exact:true}).click();
 await page.locator('.name-input').fill('後から入力');
 expect(writes).toEqual([]);
});


test('失敗した二つの名前付き結果をホームから別々に再表示できる',async({page})=>{
 await page.goto('./?test=1&outcome=defeat');
 for(const name of ['開始名A','開始名B']){
  await page.locator('.name-input').fill(name);await page.getByTestId('start-game').click();
  await expect(page.getByTestId('result-screen')).toBeVisible({timeout:10000});
  await page.getByRole('button',{name:'ホーム',exact:true}).click();
 }
 await expect(page.getByTestId('pending-ranking-result')).toHaveCount(2);
 await page.locator('.name-input').fill('');await page.reload();
 await expect(page.getByTestId('pending-ranking-result')).toHaveCount(2);
 await page.getByTestId('pending-ranking-result').first().click();
 await expect(page.getByTestId('result-screen')).toBeVisible();
 await page.getByRole('button',{name:'ホーム',exact:true}).click();
 await expect(page.getByTestId('pending-ranking-result')).toHaveCount(2);
 const savedNames=await page.evaluate(()=>Object.keys(localStorage).filter(key=>key.startsWith('kakomare:ranking-run:v1:')&&key.endsWith(':meta')).map(key=>JSON.parse(localStorage.getItem(key)!).name).sort());
 expect(savedNames).toEqual(['開始名A','開始名B']);
});
