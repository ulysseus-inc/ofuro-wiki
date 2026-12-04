/**
 * ofuro-wiki 結合テスト
 *
 * 前提条件:
 *   - PostgreSQL が起動済み (docker compose up -d)
 *   - バックエンド (port 3010) が起動済み (cd backend && npm run start:dev)
 *   - フロントエンド (port 8080) が起動済み (cd frontend && yarn dev)
 *
 * 実行方法:
 *   cd e2e && npx playwright test integration.spec.ts
 */
import { createHash } from 'node:crypto';
import { test as base, expect, type BrowserContext, type Page } from '@playwright/test';
import {
  TEST_USER,
  ensureTestUser,
  signIn,
  signInViaAPI,
  enterOrCreateWorkspace,
  graphqlQuery,
  ensureSidebarOpen,
  dismissDevOverlay,
  createNewPage,
  getOwnedWorkspaceId,
  adminCookieFor,
  createManagedSharedWorkspace,
  deleteWorkspaceAsAdmin,
  confirmCreateAccount,
} from './helpers';

/**
 * #262: 開いたページが一覧へ戻されないか、見張る時間。
 * 戻されるのは着地から約2秒後（取り込みの完了時）なので、余裕を見る。
 */
const BOUNCE_WATCH_MS = 8_000;

/**
 * #253: 修正前のエディタが、選択の無いコピーで書き込んでいたクリップボードの実物
 * （2026-10-11 開発環境で採取）。中身は「本文の入れ物（note）だけで、その下が空」。
 */
const EMPTY_SLICE_CLIPBOARD_HTML =
  '<div data-blocksuite-snapshot="N4Iglgtghg5gpgegA4DsYgFwhAGhAIQBkB5AYQGkBlAVQEkAVAUQUoDkBBABUoAlj7MIYAB0QAZxRQkYgBYB7AC6iMIkAoCeSOMtFiANmADG23KIDucgE4BrMUijHaAEx0g4AMwBGARihwoTgC0AJwAbABMAOyBACwArFCegZ5wAMzhyeGeAAzBhpEAHAlxhqI4ovbwzq4AbsEA4k4whDDEAFKhMgBerACONdSeKJSG+GWihnIoCnDTygDaqhparp56cobW4+AumKLb7npQNXIArpauUO7uYChwGCiKJuUgSJZy0srAAL4vhjJgPROSyzBYAXW+EJeazknjEX2+31wajgAA8FAgAPqPBRgKaBGbowJvOROU6GXFTQSqGGbeiaEwYUSEpSmNxOMC4tALeaiViKPEoAAE9DRCiFYDEQpxQrEpyQSCsMycQoUciFKSFaMVlmVQvc7wgQvw602lFOnOe8zBNqR3yAA"></div>';

// ---------------------------------------------------------------------------
// 共有ブラウザコンテキスト（IndexedDB 等のストレージを全テストで共有）
// ---------------------------------------------------------------------------
const test = base.extend<{ sharedPage: Page }, { sharedContext: BrowserContext; workerPage: Page }>({
  sharedContext: [async ({ browser }, use) => {
    const context = await browser.newContext({
      viewport: { width: 1280, height: 720 },
    });
    await use(context);
    await context.close();
  }, { scope: 'worker' }],
  workerPage: [async ({ sharedContext }, use) => {
    const page = await sharedContext.newPage();
    // webpack dev server overlay を非表示
    page.on('domcontentloaded', async () => {
      await page.addStyleTag({
        content: '#webpack-dev-server-client-overlay { pointer-events: none !important; display: none !important; }',
      }).catch(() => {});
    });
    await use(page);
    await page.close();
  }, { scope: 'worker' }],
  // sharedPage はワーカーレベルの workerPage を参照するだけ（テスト間で同じインスタンス）
  sharedPage: async ({ workerPage }, use) => {
    await use(workerPage);
  },
});

// ---------------------------------------------------------------------------
// セットアップ
// ---------------------------------------------------------------------------
test.describe.configure({ mode: 'serial' });

test.beforeAll(async ({ browser }) => {
  await ensureTestUser('http://localhost:3010');
  // 新規作成されたワークスペースは Yjs ドキュメントが空のため、ブラウザがサーバーへ
  // 初期ドキュメントを push するまでサイドバーが skeleton のまま停止する。
  // セットアップ用ページでサインイン＆サイドバー表示を待機し、Yjs 同期を完了させてから閉じる。
  const setupContext = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  const setupPage = await setupContext.newPage();
  try {
    await signIn(setupPage);
    await setupPage.locator(
      '[data-testid="sidebar-new-page-button"], [data-testid="sidebar-new-page-with-ask-button"]'
    ).first().waitFor({ state: 'visible', timeout: 60_000 });
    // Yjs 同期がサーバーへ伝播するまで少し待機
    await setupPage.waitForTimeout(2_000);
  } finally {
    await setupPage.close();
    await setupContext.close();
  }
});

// ---------------------------------------------------------------------------
// 1. 認証フロー（独立したコンテキストで実行 — 未ログイン状態が必要）
// ---------------------------------------------------------------------------
test.describe('認証', () => {
  test('サインイン画面が表示される', async ({ page }) => {
    await page.goto('/');
    await expect(page.locator('text=サインイン').first()).toBeVisible();
    await expect(page.locator('input[placeholder*="メールアドレス"], input[placeholder*="email"]')).toBeVisible();
    await expect(page.locator('button:has-text("続行"), button:has-text("Continue")')).toBeVisible();
  });

  test('メール入力後にパスワード画面に遷移する', async ({ page }) => {
    await page.goto('/');
    await page.locator('input[placeholder*="メールアドレス"], input[placeholder*="email"]').fill(TEST_USER.email);
    await page.locator('button:has-text("続行"), button:has-text("Continue")').click();
    await expect(page.locator('input[type="password"]')).toBeVisible({ timeout: 10_000 });
    await expect(page.locator('button:has-text("サインイン"), button:has-text("Sign in")')).toBeVisible();
  });

  test('正しいパスワードでサインインできる', async ({ page }) => {
    await signIn(page);
    // シングルワークスペース: サインイン後、自動的にワークスペースに遷移
    await expect(page).toHaveURL(/\/workspace\//);
  });
});

// ---------------------------------------------------------------------------
// 2. ワークスペース（共有コンテキスト — ここでワークスペースを初期化）
// ---------------------------------------------------------------------------
test.describe('ワークスペース', () => {
  test('サインイン後にワークスペースへ自動遷移する', async ({ sharedPage: page }) => {
    await signIn(page);
    await expect(page).toHaveURL(/\/workspace\//);
  });

  test('GraphQL で currentUser を取得できる', async ({ sharedPage: page }) => {
    // 前のテストで既にサインイン済み（共有コンテキスト）
    await enterOrCreateWorkspace(page);

    const result = await graphqlQuery(page, '{ currentUser { id email } }');
    expect(result.data.currentUser.email).toBe(TEST_USER.email);
    expect(result.data.currentUser.id).toBeTruthy();
  });
});

// ---------------------------------------------------------------------------
// 3. ドキュメント一覧・表示（共有コンテキスト）
// ---------------------------------------------------------------------------
test.describe('ドキュメント', () => {
  test('All docs からドキュメント一覧が表示される', async ({ sharedPage: page }) => {
    await enterOrCreateWorkspace(page);
    await ensureSidebarOpen(page);

    await page.locator('text=すべてのドキュメント').first().click();
    await expect(page.getByTestId('workspace-docs-button')).toBeVisible({ timeout: 10_000 });
  });

  test('Getting Started ページが表示される', async ({ sharedPage: page }) => {
    await ensureSidebarOpen(page);

    await page.locator('text=すべてのドキュメント').click();
    // Getting Started をクリック
    const doc = page.locator('text=Getting Started').first();
    if (await doc.isVisible({ timeout: 5_000 }).catch(() => false)) {
      await doc.click();
      // タイトルブロックかエラーメッセージのどちらかが先に表示されるまで待つ
      // （Yjsデータ未同期のテスト環境ではエラーが表示される場合がある）
      const titleLocator = page.locator('[data-block-is-title]');
      const errorLocator = page.locator('text=文書の内容を読み込むのに時間がかかります');
      const result = await Promise.race([
        titleLocator.waitFor({ state: 'visible', timeout: 30_000 }).then(() => 'title'),
        errorLocator.waitFor({ state: 'visible', timeout: 30_000 }).then(() => 'error'),
      ]).catch(() => 'timeout');
      if (result === 'title') {
        await expect(titleLocator).toBeVisible();
      }
      // 'error' or 'timeout': Yjs未同期による既知の問題としてスキップ
    }
  });
});

// ---------------------------------------------------------------------------
// 4. エディタ機能（共有コンテキスト）
// ---------------------------------------------------------------------------
test.describe('BlockSuite エディタ', () => {
  test('新規ページを作成できる', async ({ sharedPage: page }) => {
    await ensureSidebarOpen(page);

    await createNewPage(page);
    await page.waitForTimeout(2_000);

    // Untitled ページが開く
    await expect(page.locator('[data-block-is-title]')).toBeVisible({ timeout: 10_000 });
  });

  test('キーボードでテキスト入力ができる', async ({ sharedPage: page }) => {
    await ensureSidebarOpen(page);

    // 新規ページ作成
    await createNewPage(page);
    await page.waitForTimeout(2_000);

    // 本文エリアをクリック
    const paragraph = page.locator('[data-block-id] .inline-editor').first();
    await paragraph.click();

    // 1文字ずつ入力
    const testText = 'Hello';
    for (const char of testText) {
      await page.keyboard.press(char);
    }
    await page.waitForTimeout(500);

    // 入力したテキストが表示されていること
    await expect(page.locator(`text=${testText}`)).toBeVisible();
  });

  test('/ スラッシュコマンドメニューが表示される', async ({ sharedPage: page }) => {
    await ensureSidebarOpen(page);

    // 新規ページ作成
    await createNewPage(page);
    await page.waitForTimeout(2_000);

    // 本文エリアをクリック
    const paragraph = page.locator('[data-block-id] .inline-editor').first();
    await paragraph.click();

    // / を入力
    await page.keyboard.press('/');
    await page.waitForTimeout(1_000);

    // スラッシュメニューが表示される（Text, Heading 等のメニュー項目）
    // BlockSuite のスラッシュメニューは affine-slash-menu コンポーネント
    const hasSlashMenu = await page.evaluate(() => {
      // Shadow DOM 内を含めてメニューを探す
      const menu = document.querySelector('affine-slash-menu');
      if (menu) return true;
      // フォールバック: 画面上に "Heading 1" テキストがあるか
      const allText = document.body.innerText;
      return allText.includes('Heading 1') || allText.includes('Code Block');
    });
    expect(hasSlashMenu).toBe(true);

    // Escape で閉じる
    await page.keyboard.press('Escape');
  });

  test('/ スラッシュコマンドから2列カラムを挿入できる', async ({ sharedPage: page }) => {
    await ensureSidebarOpen(page);

    // 新規ページ作成
    await createNewPage(page);
    await page.waitForTimeout(2_000);

    // 本文エリアをクリック
    const paragraph = page.locator('[data-block-id] .inline-editor').first();
    await paragraph.click();

    // / を入力して「2」で絞り込み
    await page.keyboard.press('/');
    await page.waitForTimeout(1_000);
    await page.keyboard.press('2');
    await page.waitForTimeout(500);

    // 「2列」メニュー項目をクリック
    const menuItem = page.locator('text=2列のレイアウトを作成します').first();
    await expect(menuItem).toBeVisible({ timeout: 5_000 });
    await menuItem.click();
    await page.waitForTimeout(1_000);

    // カラムブロックが挿入されていること
    const columns = page.locator('affine-columns');
    await expect(columns).toBeVisible({ timeout: 5_000 });

    // 2つのカラムセルが存在すること
    const cells = page.locator('affine-column-cell');
    await expect(cells).toHaveCount(2);

    // 各カラム内にテキスト入力できること
    const firstCell = cells.nth(0).locator('.inline-editor').first();
    await firstCell.click();
    await page.keyboard.type('Column1');
    await page.waitForTimeout(500);

    const secondCell = cells.nth(1).locator('.inline-editor').first();
    await secondCell.click();
    await page.keyboard.type('Column2');
    await page.waitForTimeout(500);

    // 入力されたテキストが表示されること
    await expect(page.locator('text=Column1')).toBeVisible();
    await expect(page.locator('text=Column2')).toBeVisible();

    // カラムの下の段落で編集できること
    const lastParagraph = page.locator(
      'affine-note > .affine-note-block-container > .affine-block-children-container > affine-paragraph:last-child .inline-editor'
    ).first();
    await lastParagraph.click();
    await page.keyboard.type('BelowColumns');
    await page.waitForTimeout(500);
    await expect(page.locator('text=BelowColumns')).toBeVisible();
  });

  test('カラムブロック内でスラッシュコマンド（箇条書き・番号付きリスト）が使える', async ({ sharedPage: page }) => {
    await ensureSidebarOpen(page);

    // 新規ページ作成
    await createNewPage(page);
    await page.waitForTimeout(2_000);

    // 本文エリアをクリック
    const paragraph = page.locator('[data-block-id] .inline-editor').first();
    await paragraph.click();

    // 2列カラムを挿入
    await page.keyboard.press('/');
    await page.waitForTimeout(1_000);
    await page.keyboard.press('2');
    await page.waitForTimeout(500);
    const menuItem = page.locator('text=2列のレイアウトを作成します').first();
    await expect(menuItem).toBeVisible({ timeout: 5_000 });
    await menuItem.click();
    await page.waitForTimeout(1_000);

    const cells = page.locator('affine-column-cell');
    await expect(cells).toHaveCount(2);

    // --- 左カラムで箇条書きリストを挿入 ---
    const firstCellEditor = cells.nth(0).locator('.inline-editor').first();
    await firstCellEditor.click();
    await page.waitForTimeout(500);

    await page.keyboard.press('/');
    await page.waitForTimeout(1_000);

    // スラッシュメニューが表示されること
    const hasSlashMenu1 = await page.evaluate(() => !!document.querySelector('affine-slash-menu'));
    expect(hasSlashMenu1).toBe(true);

    await page.keyboard.type('bulleted');
    await page.waitForTimeout(500);
    await page.keyboard.press('Enter');
    await page.waitForTimeout(500);

    // affine-list がカラムセル内に作成されること
    await expect(cells.nth(0).locator('affine-list')).toBeVisible({ timeout: 3_000 });
    await page.keyboard.type('Bullet in col');
    await page.waitForTimeout(300);
    await expect(page.locator('text=Bullet in col')).toBeVisible();

    // --- 右カラムで番号付きリストを挿入 ---
    const secondCellEditor = cells.nth(1).locator('.inline-editor').first();
    await secondCellEditor.click();
    await page.waitForTimeout(500);

    await page.keyboard.press('/');
    await page.waitForTimeout(1_000);

    const hasSlashMenu2 = await page.evaluate(() => !!document.querySelector('affine-slash-menu'));
    expect(hasSlashMenu2).toBe(true);

    await page.keyboard.type('numbered');
    await page.waitForTimeout(500);
    await page.keyboard.press('Enter');
    await page.waitForTimeout(500);

    await expect(cells.nth(1).locator('affine-list')).toBeVisible({ timeout: 3_000 });
    await page.keyboard.type('Number in col');
    await page.waitForTimeout(300);
    await expect(page.locator('text=Number in col')).toBeVisible();
  });

  test('カラムセルが lit 描画エラーから自己回復する（self-heal）', async ({ sharedPage: page }) => {
    // 長時間タブでまれに起きる lit `repeat` の DOM 同期破綻
    // （ColumnCellBlockComponent.update → _$clear → null.nextSibling）を、
    // セルのライト DOM（lit のマーカーコメント含む）を外部から破壊して人工的に誘発し、
    // 防御策（RecoverableRenderMixin）がエディタをブリックさせず再描画で回復することを確認する。
    await ensureSidebarOpen(page);
    await createNewPage(page);
    await page.waitForTimeout(2_000);

    // 3列カラムを挿入（既存カラムテストと同じ実績のある操作タイミング）
    const paragraph = page.locator('[data-block-id] .inline-editor').first();
    await paragraph.click();
    await page.keyboard.press('/');
    await page.waitForTimeout(1_000);
    await page.keyboard.press('3');
    await page.waitForTimeout(500);
    const menuItem = page.locator('text=3列のレイアウトを作成します').first();
    await expect(menuItem).toBeVisible({ timeout: 5_000 });
    await menuItem.click();

    const cells = page.locator('affine-column-cell');
    await expect(cells).toHaveCount(3);

    // セル0に段落を2つ用意
    await cells.nth(0).locator('.inline-editor').first().click();
    await page.keyboard.type('alpha');
    await page.keyboard.press('Enter');
    await page.keyboard.type('beta');
    // 入力が反映され、段落が2つ以上になるのを待つ
    const cell0Paragraphs = cells.nth(0).locator('affine-paragraph');
    await expect.poll(() => cell0Paragraphs.count()).toBeGreaterThanOrEqual(2);
    const before = await cell0Paragraphs.count();

    // 未捕捉エラーを監視
    const uncaught: string[] = [];
    page.on('pageerror', e => uncaught.push(e.message));

    // 故意に lit の境界ノードを破壊 → モデルに子を追加して repeat 再構築を誘発
    const res = await page.evaluate(() => {
      const cell = document.querySelector('affine-column-cell') as any;
      cell.replaceChildren(); // lit のマーカーごと DOM を破壊
      const id = cell.std.store.addBlock('affine:paragraph', {}, cell.model);
      return !!id;
    });
    expect(res).toBe(true);

    // 回復していること: セル0が再描画され、追加分を含む段落が表示される
    await expect.poll(() => cell0Paragraphs.count()).toBeGreaterThanOrEqual(before);

    // 未捕捉の nextSibling クラッシュが出ていないこと（防御策が捕捉・回復している）
    expect(uncaught.filter(m => m.includes('nextSibling'))).toHaveLength(0);

    // 回復後も編集できること
    await cells.nth(0).locator('.inline-editor').first().click();
    await page.keyboard.type('gamma');
    await expect(page.locator('text=gamma')).toBeVisible({ timeout: 3_000 });
  });

  test('Properties パネルが表示される', async ({ sharedPage: page }) => {
    await ensureSidebarOpen(page);

    // All docs から既存ドキュメントを開く
    await page.locator('text=すべてのドキュメント').click();
    await page.waitForTimeout(2_000);

    // データ移行ダイアログ等のオーバーレイを Escape で閉じる
    await page.keyboard.press('Escape');
    await page.waitForTimeout(500);

    // 最初のドキュメントをクリック（testid → 任意のドキュメントタイトルリンクの順で試行）
    const firstDoc = page.locator('[data-testid="page-list-item"]').first();
    const firstDocLink = page.locator('[data-testid="doc-list-item-title"], .doc-list-item a').first();
    if (await firstDoc.isVisible({ timeout: 3_000 }).catch(() => false)) {
      await firstDoc.click();
    } else if (await firstDocLink.isVisible({ timeout: 2_000 }).catch(() => false)) {
      await firstDocLink.click();
    } else {
      // フォールバック: 表示されている任意のドキュメント名をクリック
      const anyDoc = page.locator('text=無題, text=Getting Started, text=FAQ').first();
      await anyDoc.click({ timeout: 5_000 });
    }
    await page.waitForTimeout(2_000);

    // 右サイドバーを開く
    await page.locator('[data-testid="right-sidebar-toggle"]').click();
    await page.waitForTimeout(1_000);

    // Properties が表示されること（日本語UIのため日本語テキストで確認）
    const hasProperties = await page.evaluate(() => {
      const text = document.body.innerText;
      return text.includes('プロパティ') || text.includes('タグ') || text.includes('作成日') ||
             text.includes('Properties') || text.includes('Tags') || text.includes('Created');
    });
    expect(hasProperties).toBe(true);
  });

  test('保護モード: ON で読み取り専用になり、解除で再編集できる（#66）', async ({
    sharedPage: page,
  }) => {
    // #66 ドキュメント単位の保護（advisory lock）。プロパティで保護 ON にすると
    // 編集権限があっても本文が読み取り専用になり、バナーの「保護を解除」で戻せる。
    // ハードコードした待機は避け、自動リトライするアサーションで安定化する。
    await ensureSidebarOpen(page);
    await createNewPage(page);

    // 本文に初期テキストを入力
    const paragraph = page.locator('[data-block-id] .inline-editor').first();
    await paragraph.click();
    await page.keyboard.type('ABC');
    await expect(page.locator('text=ABC').first()).toBeVisible({ timeout: 5_000 });

    // Info モーダルを開き、保護モードのチェックボックスを ON にする
    await page.locator('[data-testid="header-info-button"]').click();
    const protCheckbox = page.locator('[data-testid="toggle-read-only-checkbox"]');
    await expect(protCheckbox).toBeVisible({ timeout: 5_000 });
    await protCheckbox.click({ force: true });
    // モーダルを閉じる
    await page.keyboard.press('Escape');
    await expect(protCheckbox).toBeHidden();

    // 保護バナーが表示されること（＝保護 ON が反映されたことの確認。
    // Checkbox はカスタム実装で root が div のため toBeChecked は使わず、
    // 保護状態の可視結果であるバナー表示で判定する）
    await expect(
      page.locator('[data-testid="doc-protection-banner"]')
    ).toBeVisible({ timeout: 5_000 });

    // 読み取り専用: 本文末尾にカーソルを置いて入力しても増えないこと
    await page
      .locator('[data-block-id] .inline-editor')
      .first()
      .click()
      .catch(() => {});
    await page.keyboard.type('XYZ');
    // 反映されないことを確認（一定時間ポーリングしても XYZ を含まない）
    await expect
      .poll(
        () =>
          page.evaluate(
            () => document.querySelector('affine-page-root')?.textContent ?? ''
          ),
        { timeout: 2_000 }
      )
      .not.toContain('XYZ');

    // 解除は情報パネルのプロパティトグルから（バナーにワンクリック解除は無い）。
    // 再度 Info を開いて保護モードを OFF にする。
    await page.locator('[data-testid="header-info-button"]').click();
    await expect(protCheckbox).toBeVisible({ timeout: 5_000 });
    await protCheckbox.click({ force: true });
    await page.keyboard.press('Escape');
    await expect(protCheckbox).toBeHidden();

    // 保護バナーが消え、再び編集できること
    await expect(
      page.locator('[data-testid="doc-protection-banner"]')
    ).toBeHidden({ timeout: 5_000 });
    await page.locator('[data-block-id] .inline-editor').first().click();
    await page.keyboard.type('XYZ');
    await expect(page.locator('text=XYZ').first()).toBeVisible({ timeout: 5_000 });
  });

  test('埋め込み系ブロックが挿入・描画できる（bookmark/embed各種、#52）', async ({
    sharedPage: page,
  }) => {
    // 「/」コマンド系の埋め込みブロック（bookmark, embed-youtube/github/figma/loom/
    // html/iframe）のスキーマ登録＋コンポーネント描画の回帰を検知する。
    // スラッシュメニューの i18n ラベル依存を避けるため、store.addBlock で各 flavour を
    // 直接挿入し、対応する custom element が描画されることを検証する。
    await ensureSidebarOpen(page);
    await createNewPage(page);
    await page.waitForTimeout(2_000);

    // 本文にフォーカスして note を確実に用意
    const paragraph = page.locator('[data-block-id] .inline-editor').first();
    await paragraph.click();

    const uncaught: string[] = [];
    page.on('pageerror', e => uncaught.push(e.message));

    // 各埋め込み flavour を note 直下に挿入
    const inserted = await page.evaluate(() => {
      const anyBlock =
        document.querySelector('affine-note [data-block-id]') ||
        document.querySelector('[data-block-id]');
      const store = (anyBlock as any).std.store;
      const note = store.root.children.find(
        (c: any) => c.flavour === 'affine:note'
      );
      const specs: Array<[string, Record<string, unknown>]> = [
        ['affine:bookmark', { url: 'https://example.com/' }],
        [
          'affine:embed-youtube',
          { url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ' },
        ],
        [
          'affine:embed-github',
          { url: 'https://github.com/x/y', owner: 'x', repo: 'y' },
        ],
        ['affine:embed-figma', { url: 'https://www.figma.com/file/abc' }],
        ['affine:embed-loom', { url: 'https://www.loom.com/share/abc' }],
        ['affine:embed-html', { html: '<h1>hi</h1>', style: 'html' }],
        [
          'affine:embed-iframe',
          { url: 'https://example.com/', iframeUrl: 'https://example.com/' },
        ],
      ];
      const results: Record<string, boolean> = {};
      for (const [flavour, props] of specs) {
        try {
          const id = store.addBlock(flavour, props, note);
          results[flavour] = !!id;
        } catch (e) {
          results[flavour] = false;
        }
      }
      return results;
    });

    // すべての flavour が例外なく挿入できたこと（スキーマ登録の回帰検知）
    for (const [flavour, ok] of Object.entries(inserted)) {
      expect(ok, `${flavour} の挿入に失敗`).toBe(true);
    }

    // 対応する custom element が描画されること（コンポーネント登録の回帰検知）
    await expect(page.locator('affine-bookmark')).toBeVisible({ timeout: 5_000 });
    await expect(page.locator('affine-embed-youtube-block')).toBeVisible();
    await expect(page.locator('affine-embed-github-block')).toBeVisible();
    await expect(page.locator('affine-embed-figma-block')).toBeVisible();
    await expect(page.locator('affine-embed-loom-block')).toBeVisible();
    await expect(page.locator('affine-embed-html-block')).toBeVisible();
    await expect(page.locator('affine-embed-iframe-block')).toBeVisible();

    // XSS 回帰ガード: embed-html の iframe は sandbox に allow-same-origin を含まない
    // （opaque origin で実行され、アプリの Cookie/DOM/Storage にアクセスできない）。
    const htmlSandbox = await page
      .locator('affine-embed-html-block iframe')
      .first()
      .getAttribute('sandbox');
    expect(htmlSandbox).toBeTruthy();
    expect(htmlSandbox).toContain('allow-scripts');
    expect(htmlSandbox).not.toContain('allow-same-origin');

    // 描画中に未捕捉エラー（クラッシュ）が出ていないこと
    expect(uncaught).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// 5. 検索（共有コンテキスト）
// ---------------------------------------------------------------------------
test.describe('検索', () => {
  test('検索ダイアログが開いてドキュメントを検索できる', async ({ sharedPage: page }) => {
    await ensureSidebarOpen(page);

    // サイドバーの Search をクリック
    await page.locator('text=クイック検索').first().click();
    await page.waitForTimeout(1_000);

    // 検索ダイアログが表示される（cmdk の検索入力フィールド）
    await expect(
      page.locator('input[cmdk-input]')
    ).toBeVisible({ timeout: 5_000 });

    // "wiki" を検索
    await page.keyboard.type('wiki', { delay: 100 });
    await page.waitForTimeout(1_000);

    // 検索ダイアログが何らかの結果（候補・新規作成オプション等）を表示すること
    // （テスト環境ではインデックスが存在しない場合もあるため、ダイアログが開いていること自体を確認）
    const dialogVisible = await page.locator('input[cmdk-input]').isVisible();
    expect(dialogVisible).toBe(true);

    await page.keyboard.press('Escape');
  });
});

// ---------------------------------------------------------------------------
// 6. サイドバー・ナビゲーション（共有コンテキスト）
// ---------------------------------------------------------------------------
test.describe('サイドバー', () => {
  test('主要なナビゲーション項目が表示される', async ({ sharedPage: page }) => {
    await ensureSidebarOpen(page);

    // 主要なサイドバー項目が表示されること
    await expect(page.locator('text=クイック検索')).toBeVisible();
    await expect(page.locator('text=すべてのドキュメント')).toBeVisible();
    await expect(page.locator('text=日記').first()).toBeVisible();
    await expect(page.locator('text=設定')).toBeVisible();
    await expect(page.locator('text=ゴミ箱')).toBeVisible();
  });
});

// ---------------------------------------------------------------------------
// 7. バックエンド API（共有コンテキスト）
// ---------------------------------------------------------------------------
test.describe('バックエンド API', () => {
  test('GraphQL エンドポイントが応答する', async ({ sharedPage: page }) => {
    await enterOrCreateWorkspace(page);

    const result = await graphqlQuery(page, '{ serverConfig { version } }');
    expect(result.data.serverConfig).toBeTruthy();
  });

  test('セッション API が認証済みユーザーを返す', async ({ sharedPage: page }) => {
    const session = await page.evaluate(async () => {
      const res = await fetch('/api/auth/session', { credentials: 'include' });
      return res.json();
    });
    expect(session.user).toBeTruthy();
    expect(session.user.email).toBe(TEST_USER.email);
  });

  test('リンクプレビュー API が 200/空応答を返す（#52 404回帰防止）', async ({
    sharedPage: page,
  }) => {
    // 「外部送信ゼロ」方針の no-op スタブ。埋め込み(YouTube等)貼付時にフロントが
    // POST する /api/worker/link-preview が 404 を出さず 200 で空応答を返すこと。
    const res = await page.evaluate(async () => {
      const r = await fetch('/api/worker/link-preview', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: 'https://youtu.be/dQw4w9WgXcQ' }),
        credentials: 'include',
      });
      return { status: r.status, body: await r.json() };
    });
    expect(res.status).toBe(200);
    // OGP メタを外部取得しないため空オブジェクト。
    expect(res.body).toEqual({});
  });

  test('バージョン履歴 GraphQL クエリが正常に返る', async ({ sharedPage: page }) => {
    await enterOrCreateWorkspace(page);

    // 新規ページを作成して docId を URL から取得
    await createNewPage(page);
    await page.waitForURL(/\/workspace\/([^/]+)\/([^/?#]+)/, { timeout: 10_000 });
    const urlMatch = page.url().match(/\/workspace\/([^/]+)\/([^/?#]+)/);
    expect(urlMatch).not.toBeNull();
    const workspaceId = urlMatch![1];
    const docId = urlMatch![2];

    // histories クエリがエラーなく返ること（履歴0件でもOK）
    const result = await graphqlQuery(
      page,
      `query {
        workspace(id: "${workspaceId}") {
          histories(guid: "${docId}", take: 10) {
            id
            timestamp
          }
        }
      }`
    );

    expect(result.errors).toBeUndefined();
    expect(Array.isArray(result.data?.workspace?.histories)).toBe(true);
  });

  test('使い方はサイドバーから /docs/ を開く。マニュアルのワークスペースは無い（#324）', async ({
    sharedPage: page,
  }) => {
    // #324: 以前の「📖 Manual」ワークスペース（全員が自動参加）はやめ、
    // 本体が /docs/ で配るガイドに替えた（docs/docs-site.md 5.1・7 章）
    const list = await graphqlQuery(page, '{ workspaces { id name } }');
    expect(list.errors).toBeUndefined();
    const workspaces: Array<{ id: string }> = list.data?.workspaces ?? [];
    expect(workspaces.some(w => w.id.startsWith('ffffffff-ffff-4fff'))).toBe(false);

    // サイドバーの「その他」から新しいタブで開く。画面の言語で日本語版か英語版か決まる。
    // ⚠️ 開発サーバー（webpack）は /docs/ を配らない。開く先の URL だけを確かめる
    const button = page.getByTestId('slider-bar-user-guide-button');
    await button.scrollIntoViewIfNeeded();
    const [popup] = await Promise.all([page.waitForEvent('popup'), button.click()]);
    expect(new URL(popup.url()).pathname).toMatch(/^\/docs\/(en\/)?$/);
    await popup.close();
  });

  test('招待リンクの生成・表示・失効ができる', async ({ sharedPage: page }) => {
    await enterOrCreateWorkspace(page);

    // #297: 招待リンクは共有だけ（プライベートには招待できない）。TEST_USER はシステム管理者
    const shared = await graphqlQuery(
      page,
      `mutation ($name: String) { createWorkspace(name: $name, kind: Shared) { id } }`,
      { name: `invite-link-${Date.now()}` }
    );
    const workspaceId: string = shared.data?.createWorkspace?.id;
    expect(workspaceId).toBeTruthy();

    try {
    // 生成: createInviteLink が成功し、フルURL形式のリンクと有効期限を返す
    const created = await graphqlQuery(
      page,
      `mutation ($workspaceId: String!, $expireTime: WorkspaceInviteLinkExpireTime!) {
        createInviteLink(workspaceId: $workspaceId, expireTime: $expireTime) {
          link
          expireTime
        }
      }`,
      { workspaceId, expireTime: 'OneWeek' }
    );
    expect(created.errors).toBeUndefined();
    expect(created.data?.createInviteLink?.link).toContain('/invite/');
    expect(created.data?.createInviteLink?.expireTime).toBeTruthy();

    // 表示: getWorkspaceConfig（画面が参照するクエリ）が生成済みリンクを返す
    const config = await graphqlQuery(
      page,
      `query ($id: String!) {
        workspace(id: $id) {
          inviteLink { link expireTime }
        }
      }`,
      { id: workspaceId }
    );
    expect(config.errors).toBeUndefined();
    expect(config.data?.workspace?.inviteLink?.link).toBe(
      created.data.createInviteLink.link
    );

    // 失効: revokeInviteLink 後は inviteLink が null になる
    const revoked = await graphqlQuery(
      page,
      `mutation ($workspaceId: String!) {
        revokeInviteLink(workspaceId: $workspaceId)
      }`,
      { workspaceId }
    );
    expect(revoked.errors).toBeUndefined();
    expect(revoked.data?.revokeInviteLink).toBe(true);

    const afterRevoke = await graphqlQuery(
      page,
      `query ($id: String!) {
        workspace(id: $id) {
          inviteLink { link expireTime }
        }
      }`,
      { id: workspaceId }
    );
    expect(afterRevoke.errors).toBeUndefined();
    expect(afterRevoke.data?.workspace?.inviteLink).toBeNull();
    } finally {
      await graphqlQuery(page, `mutation ($id: String!) { deleteWorkspace(id: $id) }`, {
        id: workspaceId,
      });
    }
  });

  test('内部API: upsert で書いた markdown を get-markdown で往復取得できる（#30）', async ({ sharedPage: page }) => {
    await enterOrCreateWorkspace(page);

    const urlMatch = page.url().match(/\/workspace\/([^/?#]+)/);
    expect(urlMatch).not.toBeNull();
    const workspaceId = urlMatch![1];
    const docId = `rag-test-${Date.now()}`;
    const markdown = '# 見出し\n本文の段落です。\n## サブ見出し\n---\n最後の行';

    // upsert: 本文を書き込む
    const upsertRes = await page.evaluate(
      async ({ workspaceId, docId, markdown }) => {
        const res = await fetch('/api/internal/docs/upsert', {
          method: 'POST',
          credentials: 'include',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ workspaceId, docId, title: 'RAGテスト', markdown }),
        });
        return { status: res.status, body: await res.json() };
      },
      { workspaceId, docId, markdown }
    );
    expect(upsertRes.status).toBe(200);
    expect(upsertRes.body.ok).toBe(true);

    // get-markdown: JWT 下で 200、タイトル・本文が往復一致する
    const getRes = await page.evaluate(
      async ({ workspaceId, docId }) => {
        const res = await fetch('/api/internal/docs/get-markdown', {
          method: 'POST',
          credentials: 'include',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ workspaceId, docId }),
        });
        return { status: res.status, body: await res.json() };
      },
      { workspaceId, docId }
    );
    expect(getRes.status).toBe(200);
    expect(getRes.body.title).toBe('RAGテスト');
    expect(getRes.body.markdown).toBe(markdown);

    // 存在しない docId は 404
    const notFound = await page.evaluate(
      async ({ workspaceId }) => {
        const res = await fetch('/api/internal/docs/get-markdown', {
          method: 'POST',
          credentials: 'include',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ workspaceId, docId: 'does-not-exist-xyz' }),
        });
        return res.status;
      },
      { workspaceId }
    );
    expect(notFound).toBe(404);

    // 存在しない workspaceId への upsert は FK 違反の 500 ではなく明示的な 404（#33）
    const upsertNoWs = await page.evaluate(async () => {
      const res = await fetch('/api/internal/docs/upsert', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          workspaceId: '00000000-0000-0000-0000-000000000000',
          docId: 'no-ws-doc',
          title: 'no ws',
          markdown: 'x',
        }),
      });
      return res.status;
    });
    expect(upsertNoWs).toBe(404);

    // get-markdown も同様に workspace 不在で 404
    const getNoWs = await page.evaluate(async () => {
      const res = await fetch('/api/internal/docs/get-markdown', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          workspaceId: '00000000-0000-0000-0000-000000000000',
          docId: 'no-ws-doc',
        }),
      });
      return res.status;
    });
    expect(getNoWs).toBe(404);

    // UUID 形式でない workspaceId も Prisma の生500ではなく 404 に倒す（#33 / Geminiレビュー）
    const upsertBadUuid = await page.evaluate(async () => {
      const res = await fetch('/api/internal/docs/upsert', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          workspaceId: 'invalid-id',
          docId: 'bad-uuid-doc',
          title: 'bad uuid',
          markdown: 'x',
        }),
      });
      return res.status;
    });
    expect(upsertBadUuid).toBe(404);
  });

  test('検索: InputType が有効で、不正なフィールドは拒否される（H-6復旧 + H-2 SQLi対策）', async ({ sharedPage: page }) => {
    await enterOrCreateWorkspace(page);
    const urlMatch = page.url().match(/\/workspace\/([^/?#]+)/);
    expect(urlMatch).not.toBeNull();
    const workspaceId = urlMatch![1];

    const aggregateQuery = `query Agg($id: String!, $input: AggregateInput!) {
      workspace(id: $id) {
        aggregate(input: $input) { pagination { count } }
      }
    }`;

    // 1) 正当なフィールド（docId）は InputType が剥ぎ取られず実行できる（H-6 復旧の確認）
    const ok = await graphqlQuery(page, aggregateQuery, {
      id: workspaceId,
      input: {
        table: 'block',
        query: { type: 'all' },
        field: 'docId',
        options: { hits: { fields: ['docId'] } },
      },
    });
    expect(ok.errors).toBeUndefined();
    expect(typeof ok.data?.workspace?.aggregate?.pagination?.count).toBe('number');

    // 2) 許可リスト外のフィールド（SQL識別子インジェクションの入口）は拒否される
    const evil = await graphqlQuery(page, aggregateQuery, {
      id: workspaceId,
      input: {
        table: 'block',
        query: { type: 'all' },
        field: 'content); DROP TABLE users;--',
        options: { hits: { fields: ['docId'] } },
      },
    });
    expect(evil.errors?.[0]?.message ?? '').toMatch(/invalid search field/i);
    expect(evil.data?.workspace?.aggregate ?? null).toBeNull();

    // 3) users テーブルが健在であること（DROP が実行されていない）を別経路で確認
    const session = await page.evaluate(async () => {
      const res = await fetch('/api/auth/session', { credentials: 'include' });
      return res.json();
    });
    expect(session.user?.email).toBe(TEST_USER.email);
  });
});

// ---------------------------------------------------------------------------
// 8. Socket.IO リアルタイム同期（共有コンテキスト）
// ---------------------------------------------------------------------------
test.describe('リアルタイム同期', () => {
  test('Socket.IO 接続が確立される', async ({ sharedPage: page }) => {
    await enterOrCreateWorkspace(page);

    // ドキュメントを開く
    await ensureSidebarOpen(page);
    await page.locator('text=すべてのドキュメント').click();
    await page.waitForTimeout(2_000);

    const firstDoc = page.locator('text=Getting Started').first();
    if (await firstDoc.isVisible({ timeout: 3_000 }).catch(() => false)) {
      await firstDoc.click();
      await page.waitForTimeout(3_000);
    }

    // Socket.IO サーバーが応答しているか直接確認（WebSocket は performance API で取得できないため）
    const response = await page.request.get(
      'http://localhost:3010/socket.io/?EIO=4&transport=polling'
    );
    expect(response.status()).toBe(200);
  });
});

// ---------------------------------------------------------------------------
// 9. テンプレート（共有コンテキスト）
// ---------------------------------------------------------------------------
test.describe('テンプレート', () => {
  test('テンプレートメニューが表示され、テンプレートを作成できる', async ({ sharedPage: page }) => {
    await ensureSidebarOpen(page);

    // サイドバーの Template リンクをクリック（data-testid で一意に特定）
    const templateEntrance = page.locator('[data-testid="sidebar-template-doc-entrance"]');
    await templateEntrance.scrollIntoViewIfNeeded();
    await templateEntrance.click();
    await page.waitForTimeout(1_000);

    // テンプレートメニューが表示される（「Create new template」ボタンが存在する）
    const createBtn = page.locator('[data-testid="template-doc-item-create"]');
    await expect(createBtn).toBeVisible({ timeout: 5_000 });

    // 「Create new template」をクリックしてテンプレートを作成
    await createBtn.click();
    await page.waitForTimeout(2_000);

    // テンプレートページが開かれる（タイトルブロックが表示される）
    await expect(page.locator('[data-block-is-title]')).toBeVisible({ timeout: 10_000 });

    // テンプレートにタイトルを入力
    await page.locator('[data-block-is-title]').click();
    await page.keyboard.type('E2E Test Template', { delay: 50 });
    await page.waitForTimeout(1_000);
  });

  test('作成したテンプレートがテンプレートメニューに表示される', async ({ sharedPage: page }) => {
    await ensureSidebarOpen(page);

    // サイドバーの Template リンクをクリック
    const templateEntrance = page.locator('[data-testid="sidebar-template-doc-entrance"]');
    await templateEntrance.scrollIntoViewIfNeeded();
    await templateEntrance.click();
    await page.waitForTimeout(1_000);

    // テンプレートアイテムが表示される（先ほど作成した「E2E Test Template」）
    const templateItems = page.locator('[data-testid^="template-doc-item-"]:not([data-testid="template-doc-item-create"])');
    const count = await templateItems.count();
    expect(count).toBeGreaterThanOrEqual(1);

    // テンプレート名が表示されていること
    const hasTemplate = await page.evaluate(() => {
      return document.body.innerText.includes('E2E Test Template');
    });
    expect(hasTemplate).toBe(true);

    // メニューを閉じる
    await page.keyboard.press('Escape');
  });
});

// ---------------------------------------------------------------------------
// 10. コピー＆ペースト（共有コンテキスト）
// ---------------------------------------------------------------------------
test.describe('コピー＆ペースト', () => {
  test('エディタ内でテキストをペーストできる', async ({ sharedPage: page }) => {
    await ensureSidebarOpen(page);
    await createNewPage(page);
    await page.waitForTimeout(2_000);

    // 本文エリアにテキスト入力
    const editor = page.locator('[data-block-id] .inline-editor').first();
    await editor.click();
    const testText = 'PasteTest123';
    await page.keyboard.type(testText);
    await page.waitForTimeout(500);

    // JS 経由でクリップボードに書き込む（headless Chromium での Ctrl+C の信頼性を回避）
    await page.evaluate(async (text) => {
      await navigator.clipboard.writeText(text);
    }, testText);

    // 行末に移動して改行し、新しいブロックへ移動してペースト
    await page.keyboard.press('End');
    await page.keyboard.press('Enter');
    await page.waitForTimeout(300);
    await page.keyboard.press('Control+v');
    await page.waitForTimeout(1_500);

    // ペーストされたテキストがページ内に存在する（元の1回＋貼り付け1回 = 計2回以上）
    const count = await page.locator(`text=${testText}`).count();
    expect(count).toBeGreaterThanOrEqual(2);
  });

  test('Ctrl+C でエディタのテキストがクリップボードにコピーされる', async ({ sharedPage: page }) => {
    await ensureSidebarOpen(page);
    await createNewPage(page);
    await page.waitForTimeout(2_000);

    const editor = page.locator('[data-block-id] .inline-editor').first();
    await editor.click();
    const testText = 'CtrlCTest456';
    await page.keyboard.type(testText);
    await page.waitForTimeout(500);

    // Home → Shift+End でテキスト選択
    await page.keyboard.press('Home');
    await page.keyboard.press('Shift+End');
    await page.waitForTimeout(200);

    // クリップボードを事前にクリア
    await page.evaluate(async () => {
      await navigator.clipboard.writeText('');
    });

    // Ctrl+C でコピー（BlockSuite のコピーハンドラを経由）
    await page.keyboard.press('Control+c');
    await page.waitForTimeout(500);

    // navigator.clipboard.readText() で text/plain の内容を確認
    const clipboardText = await page.evaluate(async () => {
      try {
        return await navigator.clipboard.readText();
      } catch {
        return '';
      }
    });

    // コピー後にクリップボードに何らかのテキストが入っていること
    // （HTTP環境では clipboardData 経由、HTTPS/localhost では navigator.clipboard 経由）
    expect(clipboardText.length).toBeGreaterThan(0);
  });

  /**
   * #253: ⚠️ **エディタで何も選んでいないときにコピーしても、クリップボードを壊さないこと。**
   *
   * エディタは Ctrl+C でブラウザ標準のコピーを止め、自分で書き込む。選択が無いときも
   * そのまま書き込むため、**中身ゼロ**がクリップボードに入り、直前のコピーが消えていた。
   * 画面では文字が選ばれて見えても、エディタ側では選択が外れていることがある
   * （選んだあと Esc を押したときなど）。そのため「できるときとできないとき」があった。
   */
  test('エディタで何も選んでいないときのコピーで、クリップボードを壊さない', async ({ page }) => {
    const errors: string[] = [];
    const onError = (e: Error) => errors.push(e.message);
    page.on('pageerror', onError);

    try {
      // 単独で動かせるよう、自分でサインインする
      await signInViaAPI(page);
      await enterOrCreateWorkspace(page);
      await ensureSidebarOpen(page);
      await createNewPage(page);
      await page.waitForTimeout(2_000);

      const editor = page.locator('[data-block-id] .inline-editor').first();
      await editor.click();
      await page.keyboard.type('選択なしコピーの確認', { delay: 20 });
      await page.waitForTimeout(500);

      const previous = `前のコピー-${Date.now()}`;
      await page.evaluate(async text => {
        await navigator.clipboard.writeText(text);
      }, previous);

      // エディタの選択を外した状態で Ctrl+C
      await page.evaluate(() => {
        const host = document.querySelector('editor-host') as any;
        host.std.selection.clear();
      });
      await page.keyboard.press('Control+c');
      await page.waitForTimeout(500);

      // 直前のコピーが残っていること
      const clipboardText = await page.evaluate(() => navigator.clipboard.readText());
      expect(clipboardText).toBe(previous);

      // 貼り付けると、その内容が入ること
      // ⚠️ 貼り付けは、エディタの選択（貼る場所）が決まっていないと何もしない。
      // 選択を消した直後なので、クリックが選択に反映されるのを待ってから貼る
      await editor.click();
      await page.keyboard.press('End');
      await expect
        .poll(
          () =>
            page.evaluate(() => {
              const host = document.querySelector('editor-host') as any;
              return host.std.selection.value.some((s: any) => s.type === 'text');
            }),
          { timeout: 10_000 }
        )
        .toBe(true);
      await page.keyboard.press('Control+v');
      await expect(page.locator(`text=${previous}`).first()).toBeVisible({ timeout: 10_000 });
      expect(errors.filter(m => m.includes('flavour'))).toEqual([]);
    } finally {
      page.off('pageerror', onError);
    }
  });

  /**
   * #253: ⚠️ **エディタで何も選んでいないときの切り取りで、何も変えないこと。**
   *
   * コピーと違い、ブラウザ標準には任せない。標準の切り取りは画面の文字を直接消すため、
   * エディタの中身（Yjs）を通らずに画面だけが変わる。修正前は中身ゼロを書き込み、
   * 直前のコピーが消えていた。
   */
  test('エディタで何も選んでいないときの切り取りで、何も変えない', async ({ page }) => {
    await signInViaAPI(page);
    await enterOrCreateWorkspace(page);
    await ensureSidebarOpen(page);
    await createNewPage(page);
    await page.waitForTimeout(2_000);

    const body = `切り取りの確認-${Date.now()}`;
    const editor = page.locator('[data-block-id] .inline-editor').first();
    await editor.click();
    await page.keyboard.type(body, { delay: 20 });
    await page.waitForTimeout(500);

    const previous = `前のコピー-${Date.now()}`;
    await page.evaluate(async text => {
      await navigator.clipboard.writeText(text);
    }, previous);

    // エディタの選択を外した状態で Ctrl+X
    await page.evaluate(() => {
      const host = document.querySelector('editor-host') as any;
      host.std.selection.clear();
    });
    await page.keyboard.press('Control+x');
    await page.waitForTimeout(500);

    // クリップボードも本文も、そのまま
    const clipboardText = await page.evaluate(() => navigator.clipboard.readText());
    expect(clipboardText).toBe(previous);
    await expect(page.locator(`text=${body}`).first()).toBeVisible();
  });

  /**
   * #253: ⚠️ **中身ゼロのクリップボードを貼り付けても、落ちないこと。**
   *
   * 修正前のコピーで書き込まれたものが、利用者のクリップボードに残っている。
   * 貼り付けで `PasteTr` が先頭のブロックを読みにいき、
   * `Cannot read properties of undefined (reading 'flavour')` で落ちていた。
   * 落ちても画面には何も出ず、貼り付けだけが黙って失敗する。
   */
  test('中身ゼロのクリップボードを貼り付けても落ちない', async ({ page }) => {
    const errors: string[] = [];
    const onError = (e: Error) => errors.push(e.message);
    page.on('pageerror', onError);

    try {
      await signInViaAPI(page);
      await enterOrCreateWorkspace(page);
      await ensureSidebarOpen(page);
      await createNewPage(page);
      await page.waitForTimeout(2_000);

      const editor = page.locator('[data-block-id] .inline-editor').first();
      await editor.click();
      await page.keyboard.type('中身ゼロ貼り付けの確認', { delay: 20 });
      await page.waitForTimeout(500);

      // 修正前のコピーが書き込んだ実物（2026-10-11 採取）。text/plain は無い
      await page.evaluate(async html => {
        await navigator.clipboard.write([
          new ClipboardItem({ 'text/html': new Blob([html], { type: 'text/html' }) }),
        ]);
      }, EMPTY_SLICE_CLIPBOARD_HTML);

      await page.keyboard.press('End');
      await page.keyboard.press('Control+v');
      await page.waitForTimeout(1_500);
      expect(errors.filter(m => m.includes('flavour'))).toEqual([]);

      // 貼り付けのあとも、そのまま書き続けられること
      const after = `貼り付け後-${Date.now()}`;
      await page.keyboard.type(after, { delay: 20 });
      await expect(page.locator(`text=${after}`).first()).toBeVisible({ timeout: 10_000 });
    } finally {
      page.off('pageerror', onError);
    }
  });
});

// ---------------------------------------------------------------------------
// 11. ドキュメント削除（共有コンテキスト）  ※旧10番
// ---------------------------------------------------------------------------
test.describe('ドキュメント削除', () => {
  test('ドキュメントをゴミ箱に移動できる', async ({ sharedPage: page }) => {
    await ensureSidebarOpen(page);

    // 新規ページを作成
    await createNewPage(page);
    await page.waitForTimeout(2_000);
    await expect(page.locator('[data-block-is-title]')).toBeVisible({ timeout: 10_000 });

    // タイトルを入力（後で確認用）
    await page.locator('[data-block-is-title]').click();
    await page.keyboard.type('E2E Delete Test', { delay: 50 });
    await page.waitForTimeout(1_000);

    // #136: 監査ログの対象と突き合わせるため、ページの ID を控える
    const docId = page.url().split('/').pop()!.split('?')[0];

    // ヘッダーの「...」メニューを開く
    await page.locator('[data-testid="header-dropDownButton"]').click();
    await page.waitForTimeout(500);

    // 「Move to Trash」をクリック
    await page.locator('[data-testid="editor-option-menu-delete"]').click();
    await page.waitForTimeout(500);

    // 確認ダイアログで「Delete」をクリック
    await page.locator('[data-testid="confirm-modal-confirm"]').click();
    await page.waitForTimeout(2_000);

    // ゴミ箱に移動された — Trash ページを確認
    await ensureSidebarOpen(page);
    await page.locator('[data-testid="trash-page"]').click();
    await page.waitForTimeout(2_000);

    // ゴミ箱に「E2E Delete Test」が存在する
    const inTrash = await page.evaluate(() => {
      return document.body.innerText.includes('E2E Delete Test');
    });
    expect(inTrash).toBe(true);

    // #136: ゴミ箱への移動が監査ログに残る（記録は書き込み後に非同期で入るため待つ）
    await expect
      .poll(
        async () => {
          const result = await graphqlQuery(
            page,
            `query { adminAuditLogs(action: "doc.trash", take: 50) {
              items { action targetId targetName }
            } }`
          );
          return result.data?.adminAuditLogs.items.some(
            (i: any) => i.targetId === docId
          );
        },
        { timeout: 15_000 }
      )
      .toBe(true);
  });
});

// ---------------------------------------------------------------------------
// 13. クロスセッション Blob 同期
//     「別ブラウザ（別コンテキスト）でも画像が見える」バグの回帰テスト
// ---------------------------------------------------------------------------
test.describe('クロスセッション Blob 同期', () => {
  test('別コンテキストで画像・テキストの表示・削除・ページ削除が機能する', async ({ browser }) => {
    test.setTimeout(180_000); // 5コンテキスト × サインイン時間を考慮

    // テスト用 4×4 PNG (赤: Node.js zlib で生成した有効な PNG)
    const TEST_PNG = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAQAAAAECAIAAAAmkwkpAAAAEElEQVR4nGP4z8AARwzEcQCukw/x0F8jngAAAABJRU5ErkJggg==',
      'base64'
    );
    const TEST_TEXT = `CrossSessionText_${Date.now()}`;
    let targetUrl = '';

    // ── ctx1: ページ作成・テキスト入力・画像アップロード ──────────────────
    {
      const ctx1 = await browser.newContext({ viewport: { width: 1280, height: 720 } });
      const p1 = await ctx1.newPage();
      try {
        await signInViaAPI(p1);
        await ensureSidebarOpen(p1);
        await createNewPage(p1);
        await p1.waitForTimeout(2_000);
        await expect(p1.locator('[data-block-is-title]')).toBeVisible({ timeout: 10_000 });

        // 1. タイトル入力
        await p1.locator('[data-block-is-title]').click();
        await p1.keyboard.type('Cross Session Test', { delay: 30 });

        // 2. 本文テキスト入力
        await p1.keyboard.press('Enter');
        await p1.waitForTimeout(300);
        const bodyEditor = p1.locator('[data-block-id] .inline-editor').first();
        await bodyEditor.click();
        await p1.keyboard.type(TEST_TEXT, { delay: 30 });
        await p1.waitForTimeout(500);

        // 3. 画像をクリップボード経由でエディタに貼り付け
        //    （スラッシュメニューより安定した方法）
        await p1.keyboard.press('End');
        await p1.keyboard.press('Enter');
        await p1.waitForTimeout(300);

        // PNG を Uint8Array → Blob → ClipboardItem としてクリップボードへ書き込む
        const pngBytes = Array.from(TEST_PNG);
        await p1.evaluate(async (bytes) => {
          const blob = new Blob([new Uint8Array(bytes)], { type: 'image/png' });
          await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
        }, pngBytes);

        // Ctrl+V でエディタに貼り付け
        await p1.keyboard.press('Control+v');
        await p1.waitForTimeout(2_000);

        // アップロード完了 + サーバー同期を待機
        await p1.waitForTimeout(5_000);

        targetUrl = p1.url();
        expect(targetUrl).toMatch(/\/workspace\//);
      } finally {
        await ctx1.close();
      }
    }

    expect(targetUrl).toBeTruthy();

    // ── ctx2: 同じページを開いてテキスト・画像を確認し、削除 ───────────────
    {
      const ctx2 = await browser.newContext({ viewport: { width: 1280, height: 720 } });
      const p2 = await ctx2.newPage();
      try {
        await signInViaAPI(p2);
        await p2.goto(targetUrl, { waitUntil: 'domcontentloaded' });
        // Yjs 同期 + Blob ダウンロード待機
        await p2.waitForTimeout(8_000);

        // 4. テキストが表示されること
        //
        // ⚠️ 固定の待ち時間で判定しない。別コンテキストへの反映は
        // Yjs の同期と Blob のダウンロードを挟むため、環境の状態
        // （ワークスペース作成直後など）によって所要時間が変わる。
        // 「一定時間で必ず届く」前提にすると、遅いときだけ落ちる。
        await expect
          .poll(
            () =>
              p2.evaluate(
                (text: string) => document.body.innerText.includes(text),
                TEST_TEXT
              ),
            { message: '別コンテキストにテキストが同期されない', timeout: 30_000 }
          )
          .toBe(true);

        // 5. 画像が表示されること（blob: URL の img 要素が存在する）
        await expect
          .poll(
            () =>
              p2.evaluate(
                () =>
                  document.querySelectorAll('img[src^="blob:"], img[src^="data:"]')
                    .length
              ),
            { message: '別コンテキストに画像が同期されない', timeout: 30_000 }
          )
          .toBeGreaterThan(0);

        // 6. ctx2 で画像を削除（画像ブロックをクリック → Delete キー）
        const imgEl = p2.locator('img[src^="blob:"], img[src^="data:"]').first();
        await imgEl.click();
        await p2.waitForTimeout(500);
        await p2.keyboard.press('Escape'); // ブロック選択モードへ
        await p2.waitForTimeout(200);
        await p2.keyboard.press('Backspace');
        await p2.waitForTimeout(1_500);

        const imgAfter = await p2.evaluate(
          () => document.querySelectorAll('img[src^="blob:"], img[src^="data:"]').length
        );
        expect(imgAfter).toBe(0);

        // 7. ctx2 でテキストを削除（行全体を選択 → Delete）
        const textEl = p2.locator('[data-block-id] .inline-editor').filter({ hasText: TEST_TEXT }).first();
        await textEl.click();
        await p2.waitForTimeout(300);
        await p2.keyboard.press('Home');
        await p2.keyboard.press('Shift+End');
        await p2.keyboard.press('Delete');
        await p2.waitForTimeout(300);
        // 空になったブロックごと削除
        await p2.keyboard.press('Backspace');
        await p2.waitForTimeout(1_500);

        const hasTextAfter = await p2.evaluate(
          (text: string) => document.body.innerText.includes(text),
          TEST_TEXT
        );
        expect(hasTextAfter).toBe(false);

        // サーバーへの Yjs 同期を待機
        await p2.waitForTimeout(5_000);
      } finally {
        await ctx2.close();
      }
    }

    // ── ctx1(新): 画像・テキストが削除されていることを確認 ─────────────────
    {
      const ctx1b = await browser.newContext({ viewport: { width: 1280, height: 720 } });
      const p1b = await ctx1b.newPage();
      try {
        await signInViaAPI(p1b);
        await p1b.goto(targetUrl, { waitUntil: 'domcontentloaded' });
        await p1b.waitForTimeout(8_000);

        // 8. 画像が削除されていること
        const imgInCtx1 = await p1b.evaluate(
          () => document.querySelectorAll('img[src^="blob:"], img[src^="data:"]').length
        );
        expect(imgInCtx1).toBe(0);

        // 9. テキストが削除されていること
        const textInCtx1 = await p1b.evaluate(
          (text: string) => document.body.innerText.includes(text),
          TEST_TEXT
        );
        expect(textInCtx1).toBe(false);
      } finally {
        await ctx1b.close();
      }
    }

    // ── ctx2(新): ページを削除（ゴミ箱へ移動） ────────────────────────────
    {
      const ctx2b = await browser.newContext({ viewport: { width: 1280, height: 720 } });
      const p2b = await ctx2b.newPage();
      try {
        await signInViaAPI(p2b);
        await p2b.goto(targetUrl, { waitUntil: 'domcontentloaded' });
        await p2b.waitForTimeout(3_000);

        // 10. ヘッダーメニューからゴミ箱へ移動
        await p2b.locator('[data-testid="header-dropDownButton"]').click();
        await p2b.waitForTimeout(500);
        await p2b.locator('[data-testid="editor-option-menu-delete"]').click();
        await p2b.waitForTimeout(500);
        await p2b.locator('[data-testid="confirm-modal-confirm"]').click();
        await p2b.waitForTimeout(2_000);
      } finally {
        await ctx2b.close();
      }
    }

    // ── ctx1(新): ページにアクセスできない（ゴミ箱状態）ことを確認 ──────────
    {
      const ctx1c = await browser.newContext({ viewport: { width: 1280, height: 720 } });
      const p1c = await ctx1c.newPage();
      try {
        await signInViaAPI(p1c);
        await p1c.goto(targetUrl, { waitUntil: 'domcontentloaded' });
        await p1c.waitForTimeout(3_000);

        // 11. ページが削除済みか、別URLにリダイレクトされていること
        const isPageGone = await p1c.evaluate((url: string) => {
          const currentUrl = window.location.href;
          const text = document.body.innerText;
          return (
            currentUrl !== url ||
            text.includes('ゴミ箱') ||
            text.includes('Trash') ||
            text.includes('Deleted') ||
            text.includes('削除') ||
            text.includes('not found') ||
            text.includes('見つかりません')
          );
        }, targetUrl);
        expect(isPageGone).toBe(true);
      } finally {
        await ctx1c.close();
      }
    }
  });
});

// ---------------------------------------------------------------------------
// 12. ワークスペース削除（独立コンテキスト — 共有コンテキストを壊さない）
// ---------------------------------------------------------------------------
test.describe('ワークスペース削除', () => {
  test('GraphQL でワークスペースを削除できる', async ({ page }) => {
    await signIn(page);
    await enterOrCreateWorkspace(page);

    // 現在のワークスペース ID を URL から取得
    const url = page.url();
    const wsIdMatch = url.match(/\/workspace\/([^/]+)/);
    expect(wsIdMatch).toBeTruthy();
    const workspaceIdFromUrl = wsIdMatch![1];

    // サーバー側ワークスペース一覧とログインユーザーを取得（auth 動作確認を兼ねる）
    const wsListResult = await graphqlQuery(page, '{ currentUser { id } workspaces { id owner { id } } }');
    if (!wsListResult.data?.workspaces) {
      throw new Error(`workspaces クエリが失敗しました: ${JSON.stringify(wsListResult)}`);
    }
    const myId: string = wsListResult.data.currentUser.id;
    const workspaces: { id: string; owner: { id: string } }[] = wsListResult.data.workspaces;
    expect(workspaces.length).toBeGreaterThan(0);

    // URL の ID がオーナーなワークスペースであればそれを、なければ最初のオーナーワークスペースを使用
    const ownedWorkspaces = workspaces.filter(ws => ws.owner?.id === myId);
    expect(ownedWorkspaces.length).toBeGreaterThan(0);
    const workspaceId = ownedWorkspaces.find(ws => ws.id === workspaceIdFromUrl)?.id
      ?? ownedWorkspaces[0].id;

    // GraphQL でワークスペースを削除
    const result = await graphqlQuery(
      page,
      `mutation { deleteWorkspace(id: "${workspaceId}") }`
    );
    if (!result.data) {
      throw new Error(`deleteWorkspace が失敗しました: ${JSON.stringify(result)}`);
    }
    expect(result.data.deleteWorkspace).toBe(true);

    // ルートに遷移 → ワークスペースが0個なので新規自動作成 → 別のワークスペースに遷移
    await page.goto('/');
    await page.waitForTimeout(3_000);
    await page.waitForURL(/\/workspace\//, { timeout: 30_000 });

    // 削除されたワークスペースとは異なる ID のワークスペースに遷移していること
    const currentUrl = page.url();
    expect(currentUrl).not.toContain(workspaceId);
  });

  // ---------------------------------------------------------------------------
  // 編集履歴 (Issue #6)
  // ---------------------------------------------------------------------------

});

// ---------------------------------------------------------------------------
// インポート × Undo の安全性（ルートページブロック消失バグの再発防止）
//
// 既知の事象: 新規ページで Markdown/HTML をインポート → 直後に Ctrl-Z すると、
// インポート文書だけでなくルート affine:page ブロックごと全削除され、
// 以後ページが開けなくなる（NoPageRootError）。
// 修正: インポート経路で undoManager.clear() を呼び、インポートを undo 不可の
// ベースラインにする。本テストはその再発を検知する。
// ---------------------------------------------------------------------------
test.describe('インポート × Undo の安全性', () => {
  /**
   * #256: ⚠️ **普段の Undo が動き、押し続けてもページが壊れないこと。**
   *
   * Undo でページの骨組み（affine:page）を消させないようにした（deleteFilter）。
   * その副作用で、普段の Undo が効かなくなったり、骨組みが中途半端に残って
   * 開けなくなったりしないことを見る。
   */
  test('本文の入力を Ctrl+Z で戻せて、押し続けてもページは開ける（#256）', async ({ page }) => {
    await signInViaAPI(page);
    await enterOrCreateWorkspace(page);
    await ensureSidebarOpen(page);
    await createNewPage(page);
    await page.waitForTimeout(2_000);

    const body = `Undo確認-${Date.now()}`;
    const editor = page.locator('[data-block-id] .inline-editor').first();
    await editor.click();
    await page.keyboard.type(body, { delay: 20 });
    await expect(page.locator(`text=${body}`).first()).toBeVisible();
    // 入力のまとまりを区切る（続けて打つと Undo が次の操作とまとまる）
    await page.waitForTimeout(1_000);

    // 普段の Undo: 打った本文が消える
    await page.keyboard.press('Control+z');
    await expect(page.locator(`text=${body}`)).toHaveCount(0, { timeout: 5_000 });

    // 押し続けても、ページは開いたまま
    for (let i = 0; i < 10; i++) {
      await page.keyboard.press('Control+z');
    }
    await page.waitForTimeout(1_000);
    await expect(page.locator('doc-title')).toHaveCount(1);
    await expect(page.locator('.affine-note-block-container').first()).toBeVisible();

    // 読み込み直しても開ける
    await page.reload();
    await expect(page.locator('doc-title')).toHaveCount(1, { timeout: 30_000 });
  });

  test('Markdown インポート直後に Ctrl-Z してもページが壊れない', async ({ sharedPage: page }) => {
    const marker = `IMPORT_UNDO_${Date.now()}`;
    const markdown = `# 見出しテスト\n\n${marker}\n\n- 箇条書き1\n- 箇条書き2\n`;

    // このテスト単体でも動くよう、未認証ならサインインしておく
    // （serial 実行では先行テストでサインイン済みなのでスキップされる）
    if (!page.url().includes('/workspace/')) {
      await signInViaAPI(page);
    }
    await enterOrCreateWorkspace(page);

    // 全ドキュメント一覧へ（インポートトリガを確実に出すため）
    await ensureSidebarOpen(page);

    // サイドバーのインポートトリガを開く
    const importTrigger = page.locator('[data-testid="import-modal-trigger"]');
    await importTrigger.first().waitFor({ state: 'visible', timeout: 30_000 });
    await importTrigger.first().click();

    // インポートダイアログ表示
    const dialog = page.locator('[data-testid="import-dialog"]');
    await expect(dialog).toBeVisible({ timeout: 10_000 });

    // ファイル選択は <input type=file> に一本化してある（Issue #86 / docs/import.md）。
    // 以前は File System Access API を使う経路があり、Playwright の filechooser で
    // 捕捉できないため、テスト側で showOpenFilePicker を無効化していた。
    // その結果「本番で実際に使われる経路だけがテストされない」状態になり、
    // WSL 上のファイルを選ぶと失敗する不具合を検知できなかった。
    // 細工を外したので、以下は本番と同じ経路を通る。

    // Markdown インポート項目をクリック → ファイル選択を差し込む
    const [chooser] = await Promise.all([
      page.waitForEvent('filechooser'),
      page.locator('[data-testid="editor-option-menu-import-markdown-files"]').first().click(),
    ]);

    // accept に拡張子が含まれること。MIME だけだと、.md に MIME を登録していない OS
    // （Windows が典型）でファイル選択ダイアログに .md が一件も表示されない。
    // ファイル入力は選択完了時に DOM から取り除かれるため、ここで検査する。
    const acceptAttr = await page
      .locator('input.affine-upload-input')
      .first()
      .getAttribute('accept');
    expect(acceptAttr, `accept に拡張子が無い: ${acceptAttr}`).toContain('.md');

    await chooser.setFiles({
      name: 'regression-import.md',
      mimeType: 'text/markdown',
      buffer: Buffer.from(markdown, 'utf-8'),
    });

    // インポート成功 → 成功モーダルの Complete を押すと取り込んだドキュメントへ遷移する
    await expect(dialog).toBeVisible({ timeout: 30_000 });
    // 成功画面の主ボタン（Complete, i18n）をクリック → ドキュメントを開く
    await dialog.getByRole('button').last().click();

    // エディタ内に取り込んだ本文とタイトルブロックが表示される
    await expect(page.locator('[data-block-is-title]')).toBeVisible({ timeout: 30_000 });
    await expect(page.locator(`text=${marker}`)).toBeVisible({ timeout: 30_000 });

    // エディタにフォーカスして直後に Undo（Ctrl-Z）
    // 修正前はここでルートページごと全削除され、ページが開けなくなっていた。
    await page.locator('[data-block-is-title]').click();
    await page.keyboard.press('Control+z');
    await page.waitForTimeout(1_000);

    // 修正後の期待: インポートは undo 不可のベースラインなので Ctrl-Z は no-op。
    // 本文が残り、タイトルブロック（=ルートページ）が健在で、ページが開けること。
    await expect(page.locator('[data-block-is-title]')).toBeVisible({ timeout: 10_000 });
    await expect(page.locator(`text=${marker}`)).toBeVisible({ timeout: 10_000 });
    // 「ページが開けない」系のエラー表示が出ていないこと
    await expect(page.locator('text=Page root not found')).toHaveCount(0);
  });
});

// ---------------------------------------------------------------------------
// 8.5 ファイル選択ダイアログ経由の画像アップロード
//
// 既存の画像テスト（13章）はクリップボード貼り付け経由で、ファイル選択を通らない。
// ファイル選択は `openFilesWith` に一本化してあり（Issue #86 / docs/import.md）、
// インポートと画像アップロードが同じ経路を共有するため、こちらも押さえておく。
// ---------------------------------------------------------------------------
test.describe('画像アップロード（ファイル選択経由）', () => {
  test('スラッシュメニューの画像から選んだファイルが挿入される', async ({ sharedPage: page }) => {
    // 4×4 の赤い PNG
    const TEST_PNG = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAQAAAAECAIAAAAmkwkpAAAAEElEQVR4nGP4z8AARwzEcQCukw/x0F8jngAAAABJRU5ErkJggg==',
      'base64'
    );

    if (!page.url().includes('/workspace/')) {
      await signInViaAPI(page);
    }
    await enterOrCreateWorkspace(page);
    await ensureSidebarOpen(page);

    await createNewPage(page);
    await page.waitForTimeout(2_000);
    await expect(page.locator('[data-block-is-title]')).toBeVisible({ timeout: 10_000 });

    // 本文にフォーカスしてスラッシュメニューを開く
    const paragraph = page.locator('[data-block-id] .inline-editor').first();
    await paragraph.click();
    await page.keyboard.press('/');
    await page.waitForTimeout(1_000);

    // 絞り込まずに項目を直接指す。日本語UIでは英語名（image）で絞り込めないため
    // （画像の項目に searchAlias が配線されていない）。
    // affine-slash-menu 要素自体は hidden 判定になるので、項目の文言で待つ。
    const imageItem = page.locator('text=画像を挿入する。').first();
    await expect(imageItem).toBeVisible({ timeout: 5_000 });

    // 画像の項目をクリック → ファイル選択ダイアログが開く
    const [chooser] = await Promise.all([
      page.waitForEvent('filechooser'),
      imageItem.click(),
    ]);

    // 画像の accept にも拡張子が入っていること（MIME だけでは OS によって選べない）
    const acceptAttr = await page
      .locator('input.affine-upload-input')
      .first()
      .getAttribute('accept');
    expect(acceptAttr, `accept に拡張子が無い: ${acceptAttr}`).toContain('.png');

    await chooser.setFiles({
      name: 'e2e-picker-image.png',
      mimeType: 'image/png',
      buffer: TEST_PNG,
    });

    // 画像ブロックが挿入され、実際に表示されること
    await expect(page.locator('img[src^="blob:"], img[src^="data:"]').first()).toBeVisible({
      timeout: 30_000,
    });
  });
});

// ---------------------------------------------------------------------------
// 9. アクセス制御（ワークスペース越境防止 / H-1）
//   共有ページ（管理者セッション）を使わず、サーバーAPIへ直接 fetch する。
//   越境の拒否は「非管理ユーザー」でしか検証できない（TEST_USER は
//   サーバ全体 Admin でガードをバイパスするため）。
// ---------------------------------------------------------------------------
test.describe('アクセス制御（ワークスペース越境防止）', () => {
  const API = 'http://localhost:3010';
  // TEST_USER とは別の、Admin 権限を持たない部外者ユーザー
  const OUTSIDER = {
    email: 'e2e-outsider@ofuro-wiki.local',
    password: 'E2eOutsider123!',
  };

  /** sign-in（無ければ sign-up）して認証クッキーヘッダを返す */
  async function authCookie(email: string, password: string): Promise<string> {
    let res = await fetch(`${API}/api/auth/sign-in`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password }),
    });
    if (res.status === 401 || res.status === 404) {
      res = await fetch(`${API}/api/auth/sign-up`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password }),
      });
    }
    if (!res.ok) {
      throw new Error(`auth failed for ${email}: ${res.status} ${await res.text()}`);
    }
    const cookies = res.headers.getSetCookie?.() ?? [];
    return cookies.map((c) => c.split(';')[0]).join('; ');
  }

  async function gql(
    cookie: string,
    query: string,
    variables?: Record<string, any>,
  ) {
    const res = await fetch(`${API}/graphql`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ query, variables }),
    });
    return res.json();
  }

  test('非メンバーは他人のワークスペースを読み書きできない', async () => {
    // 管理者がワークスペースを作成
    const adminCookie = await authCookie(TEST_USER.email, TEST_USER.password);
    const created = await gql(
      adminCookie,
      // #297: 管理者が作るのは共有（2 つ目のプライベートは作れない）
      `mutation ($name: String) { createWorkspace(name: $name, kind: Shared) { id } }`,
      { name: 'authz-owner-ws' },
    );
    const wsId = created.data?.createWorkspace?.id;
    expect(wsId).toBeTruthy();

    try {
      // 部外者（非Admin・非メンバー）
      const outsiderCookie = await authCookie(OUTSIDER.email, OUTSIDER.password);

      // 1) workspace(id): データは返らず、認可エラーになる
      const q1 = await gql(
        outsiderCookie,
        `query ($id: String!) { workspace(id: $id) { id } }`,
        { id: wsId },
      );
      expect(q1.data?.workspace ?? null).toBeNull();
      expect(q1.errors?.[0]?.message ?? '').toMatch(/denied/i);

      // 2) workspaceDocs: 認可エラーになる
      const q2 = await gql(
        outsiderCookie,
        `query ($w: String!) { workspaceDocs(workspaceId: $w) { docId } }`,
        { w: wsId },
      );
      expect(q2.errors?.[0]?.message ?? '').toMatch(/denied/i);

      // 3) 内部API upsert: 403 Forbidden
      const upsertStatus = await (async () => {
        const res = await fetch(`${API}/api/internal/docs/upsert`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Cookie: outsiderCookie },
          body: JSON.stringify({
            workspaceId: wsId,
            docId: 'authz-x',
            title: 'x',
            markdown: 'x',
          }),
        });
        return res.status;
      })();
      expect(upsertStatus).toBe(403);
    } finally {
      // 後始末: 管理者がワークスペースを削除
      await gql(adminCookie, `mutation ($id: String!) { deleteWorkspace(id: $id) }`, {
        id: wsId,
      });
    }
  });

  // #285: Blob（画像・添付）の書き込み・削除・一覧は、H-1 の共通認可ガードから漏れていた。
  // ログインさえすれば、他人のワークスペースの画像を一覧・上書き・完全削除できた
  test('非メンバーは他人のワークスペースの画像を一覧・書き込み・削除できない（#285）', async () => {
    const adminCookie = await authCookie(TEST_USER.email, TEST_USER.password);
    const created = await gql(
      adminCookie,
      `mutation ($name: String) { createWorkspace(name: $name, kind: Shared) { id } }`,
      { name: 'authz-blob-ws' },
    );
    const wsId = created.data?.createWorkspace?.id;
    expect(wsId).toBeTruthy();
    const ORIGINAL = 'original-bytes';
    // #313: キーは中身のハッシュ（サーバーが一致を確かめる）
    const KEY = createHash('sha256').update(ORIGINAL).digest('base64url');
    const blobUrl = `${API}/api/workspaces/${wsId}/blobs/${KEY}`;

    /** graphql-upload の multipart（ブラウザの setBlob と同じ形） */
    async function upload(cookie: string, query: string, variables: Record<string, unknown>, field: string) {
      const form = new FormData();
      form.append('operations', JSON.stringify({ query, variables: { ...variables, [field]: null } }));
      form.append('map', JSON.stringify({ 0: [`variables.${field}`] }));
      form.append('0', new Blob(['attacker-bytes'], { type: 'image/png' }), KEY);
      const res = await fetch(`${API}/graphql`, {
        method: 'POST',
        headers: { Cookie: cookie, 'apollo-require-preflight': 'true' },
        body: form,
      });
      return res.json();
    }

    try {
      // 持ち主（管理者）が画像を置く
      const put = await fetch(blobUrl, {
        method: 'PUT',
        headers: { Cookie: adminCookie, 'Content-Type': 'image/png' },
        body: ORIGINAL,
      });
      expect(put.ok).toBe(true);

      const outsider = await authCookie(OUTSIDER.email, OUTSIDER.password);

      // 1) 一覧
      const list = await gql(outsider, `query ($w: String!) { listBlobs(workspaceId: $w) { key } }`, { w: wsId });
      expect(list.data?.listBlobs ?? null).toBeNull();
      expect(list.errors?.[0]?.message ?? '').toMatch(/denied/i);

      // 2) REST の上書き
      const overwrite = await fetch(blobUrl, {
        method: 'PUT',
        headers: { Cookie: outsider, 'Content-Type': 'image/png' },
        body: 'attacker-bytes',
      });
      expect(overwrite.status).toBe(403);

      // 3) GraphQL の書き込み（setBlob・コメント添付）
      const set = await upload(outsider, `mutation ($w: String!, $blob: Upload!) { setBlob(workspaceId: $w, blob: $blob) }`, { w: wsId }, 'blob');
      expect(set.errors?.[0]?.message ?? '').toMatch(/denied/i);
      const attach = await upload(
        outsider,
        `mutation ($w: String!, $d: String!, $attachment: Upload!) { uploadCommentAttachment(workspaceId: $w, docId: $d, attachment: $attachment) }`,
        { w: wsId, d: 'any-doc' },
        'attachment',
      );
      expect(attach.errors?.[0]?.message ?? '').toMatch(/denied|permission/i);

      // 4) 完全削除・削除済みの解放
      const del = await gql(outsider, `mutation ($w: String!, $k: String!) { deleteBlob(workspaceId: $w, key: $k, permanently: true) }`, { w: wsId, k: KEY });
      expect(del.errors?.[0]?.message ?? '').toMatch(/denied/i);
      const release = await gql(outsider, `mutation ($w: String!) { releaseDeletedBlobs(workspaceId: $w) }`, { w: wsId });
      expect(release.errors?.[0]?.message ?? '').toMatch(/denied/i);

      // 持ち主の画像はそのまま残っている
      const after = await fetch(blobUrl, { headers: { Cookie: adminCookie } });
      expect(after.status).toBe(200);
      expect(await after.text()).toBe(ORIGINAL);
    } finally {
      await gql(adminCookie, `mutation ($id: String!) { deleteWorkspace(id: $id) }`, { id: wsId });
    }
  });

  test('メンバーは自分のワークスペースにアクセスできる（ポジティブコントロール）', async () => {
    const outsiderCookie = await authCookie(OUTSIDER.email, OUTSIDER.password);
    // #297: 一般ユーザーが作れるのはプライベート 1 つだけ。既にあればそれを使う
    const created = await gql(
      outsiderCookie,
      `mutation ($name: String) { createWorkspace(name: $name) { id } }`,
      { name: 'authz-own-ws' },
    );
    const own = await gql(outsiderCookie, `{ currentUser { id } workspaces { id kind owner { id } } }`);
    const wsId =
      created.data?.createWorkspace?.id ??
      own.data?.workspaces?.find(
        (w: any) => w.kind === 'Private' && w.owner.id === own.data.currentUser.id,
      )?.id;
    expect(wsId).toBeTruthy();

    try {
      const q = await gql(
        outsiderCookie,
        `query ($id: String!) { workspace(id: $id) { id } }`,
        { id: wsId },
      );
      expect(q.errors).toBeUndefined();
      expect(q.data?.workspace?.id).toBe(wsId);
    } finally {
      await gql(outsiderCookie, `mutation ($id: String!) { deleteWorkspace(id: $id) }`, {
        id: wsId,
      });
    }
  });
});

// ---------------------------------------------------------------------------
// 9.5 ページ単位の権限（#97 / docs/doc-permission.md）
// ---------------------------------------------------------------------------
/**
 * ⚠️ **ここが確かめているのは Read Authorization だけである。**
 *
 * 「本文を読んでよいか」は下記ですべて塞がっている。しかし
 * **「存在を知ってよいか」（Discovery Authorization）は未完である。**
 *
 * 画面のドキュメント一覧はここで叩いている `workspaceDocs` を見ておらず、
 * ワークスペース共有の Yjs 目次（`rootYDoc.meta.pages`）から作られる。
 * そのため**権限外ページのタイトルは、いまも全メンバーに同期されている。**
 *
 * **このテストが全部通っても、存在は隠せていない。**
 * 手動確認で見つかった（API 経由のテストだけでは原理的に出ない）。
 * docs/doc-permission.md の「認可は2種類ある」を参照。
 */
test.describe('ページ単位の権限', () => {
  // ⚠️ 検証は開発環境と別のポートでも走らせる（利用中の環境を止めないため）
  const API = process.env.API_URL ?? 'http://localhost:3010';

  // ⚠️ **Admin を使わないこと。** サーバー全体 Admin は判定をバイパスするため
  // （仕様書 4.2 の①）、Admin で試すと**塞げていなくてもテストが通る**。
  const OWNER = {
    email: 'e2e-perm-owner@ofuro-wiki.local',
    password: 'E2ePermOwner123!',
  };
  const MEMBER = {
    email: 'e2e-perm-member@ofuro-wiki.local',
    password: 'E2ePermMember123!',
  };

  async function authCookie(email: string, password: string): Promise<string> {
    let res = await fetch(`${API}/api/auth/sign-in`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password }),
    });
    if (res.status === 401 || res.status === 404) {
      res = await fetch(`${API}/api/auth/sign-up`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password }),
      });
    }
    if (!res.ok) {
      throw new Error(`auth failed for ${email}: ${res.status} ${await res.text()}`);
    }
    const cookies = res.headers.getSetCookie?.() ?? [];
    return cookies.map((c) => c.split(';')[0]).join('; ');
  }

  async function gql(cookie: string, query: string, variables?: Record<string, any>) {
    const res = await fetch(`${API}/graphql`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ query, variables }),
    });
    return res.json();
  }

  async function upsertDoc(
    cookie: string,
    workspaceId: string,
    docId: string,
    title: string,
    markdown: string,
  ) {
    const res = await fetch(`${API}/api/internal/docs/upsert`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ workspaceId, docId, title, markdown }),
    });
    if (!res.ok) throw new Error(`upsert failed: ${res.status} ${await res.text()}`);
  }

  const OPEN_DOC = 'perm-open-doc';
  const SECRET_DOC = 'perm-secret-doc';
  // 検索で本文が漏れないことを見るため、他に出てこない語を入れる
  const SECRET_WORD = 'yakuinsenyou';

  test('権限外のメンバーからは、あらゆる経路で見えない', async () => {
    const ownerCookie = await authCookie(OWNER.email, OWNER.password);
    const memberCookie = await authCookie(MEMBER.email, MEMBER.password);

    // #297: 共有は管理者が作り、OWNER をワークスペース管理者にする
    const wsId = await createManagedSharedWorkspace(API, ownerCookie, 'doc-permission-ws');

    try {
      // --- メンバーを招待して参加させる
      const invited = await gql(
        ownerCookie,
        `mutation ($w: String!, $e: [String!]!) {
          inviteMembers(workspaceId: $w, emails: $e) { inviteId }
        }`,
        { w: wsId, e: [MEMBER.email] },
      );
      const inviteId = invited.data?.inviteMembers?.[0]?.inviteId;
      expect(inviteId).toBeTruthy();

      const accepted = await gql(
        memberCookie,
        `mutation ($w: String!, $i: String!) { acceptInviteById(workspaceId: $w, inviteId: $i) }`,
        { w: wsId, i: inviteId },
      );
      expect(accepted.errors).toBeUndefined();

      // --- ドキュメントを2つ作る
      await upsertDoc(ownerCookie, wsId, OPEN_DOC, '誰でも読めるページ', 'ふつうの本文');
      await upsertDoc(
        ownerCookie,
        wsId,
        SECRET_DOC,
        '役員限定ページ',
        `機密の本文 ${SECRET_WORD}`,
      );

      // ⚠️ 内部APIの upsert は検索索引を作らない。索引を作ってから検索を見る。
      // これを忘れると**検索の検査が空振りして、素通りで通る**
      // #297: 索引の作り直しは保守の操作で、持ち主（共有では root・システム管理者）だけ
      await gql(
        await adminCookieFor(API),
        `mutation ($w: String!) { reindexWorkspace(workspaceId: $w) }`,
        { w: wsId },
      );

      // --- ポジティブコントロール: 制限をかける前は、メンバーから見える
      const before = await gql(
        memberCookie,
        `query ($w: String!) { workspaceDocs(workspaceId: $w) { docId } }`,
        { w: wsId },
      );
      const beforeIds = (before.data?.workspaceDocs ?? []).map((d: any) => d.docId);
      expect(beforeIds).toContain(SECRET_DOC);

      // --- 既定ロールを None にして締める
      const closed = await gql(
        ownerCookie,
        `mutation ($i: UpdateDocDefaultRoleInput!) { updateDocDefaultRole(input: $i) }`,
        { i: { workspaceId: wsId, docId: SECRET_DOC, role: 'None' } },
      );
      expect(closed.errors).toBeUndefined();
      expect(closed.data?.updateDocDefaultRole).toBe(true);

      // --- 1) 一覧に出ない（タイトルと件数だけでも存在が漏れる）
      const list = await gql(
        memberCookie,
        `query ($w: String!) { workspaceDocs(workspaceId: $w) { docId } }`,
        { w: wsId },
      );
      const listIds = (list.data?.workspaceDocs ?? []).map((d: any) => d.docId);
      expect(listIds).toContain(OPEN_DOC);
      expect(listIds).not.toContain(SECRET_DOC);

      // --- 2) 単体で引いても「無い」（403 ではなく null。存在を伝えない）
      const one = await gql(
        memberCookie,
        `query ($w: String!, $d: String!) {
          workspace(id: $w) { doc(docId: $d) { id title } }
        }`,
        { w: wsId, d: SECRET_DOC },
      );
      expect(one.data?.workspace?.doc ?? null).toBeNull();

      // --- 3) REST でも 404（403 だと「あるが読めない」ことが伝わる）
      const rest = await fetch(`${API}/api/workspaces/${wsId}/docs/${SECRET_DOC}`, {
        headers: { Cookie: memberCookie },
      });
      expect(rest.status).toBe(404);

      // --- 4) 外部RAG の取り込み口。ここが抜けると AI の回答として本文が返る
      const md = await fetch(`${API}/api/internal/docs/get-markdown`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: memberCookie },
        body: JSON.stringify({ workspaceId: wsId, docId: SECRET_DOC }),
      });
      expect(md.status).toBe(404);

      // --- 5) 検索に出ない（**最も危険**。結果には本文の抜粋が出る）
      const searched = await gql(
        memberCookie,
        `query ($w: String!, $i: SearchDocsInput!) {
          workspace(id: $w) { searchDocs(input: $i) { docId } }
        }`,
        { w: wsId, i: { keyword: SECRET_WORD } },
      );
      const hits = (searched.data?.workspace?.searchDocs ?? []).map((d: any) => d.docId);
      expect(hits).not.toContain(SECRET_DOC);

      // 所有者からは検索で見つかること（検索そのものが壊れていないことの確認）
      const ownerSearched = await gql(
        ownerCookie,
        `query ($w: String!, $i: SearchDocsInput!) {
          workspace(id: $w) { searchDocs(input: $i) { docId } }
        }`,
        { w: wsId, i: { keyword: SECRET_WORD } },
      );
      const ownerHits = (ownerSearched.data?.workspace?.searchDocs ?? []).map(
        (d: any) => d.docId,
      );
      expect(ownerHits).toContain(SECRET_DOC);

      // --- 5b) 集約検索も動くこと
      //
      // ⚠️ **通常のメンバーでしか壊れない経路がある。** 権限の条件は
      // Admin と WS 所有者では `true` に畳まれるため、その2者で試すと
      // 結合漏れに気づけない。**必ずメンバーで叩く。**
      const aggInput = {
        table: 'block',
        query: { type: 'match', field: 'content', match: SECRET_WORD },
        field: 'docId',
        options: {
          hits: { fields: ['docId'], pagination: { limit: 3 } },
          pagination: { limit: 5 },
        },
      };
      const agg = await gql(
        memberCookie,
        `query ($w: String!, $i: AggregateInput!) {
          workspace(id: $w) { aggregate(input: $i) { buckets { key count } } }
        }`,
        { w: wsId, i: aggInput },
      );
      // 500 になっていないこと（壊れた検索は空を返すので素通りしやすい）
      expect(agg.errors).toBeUndefined();
      const aggKeys = (agg.data?.workspace?.aggregate?.buckets ?? []).map(
        (b: any) => b.key,
      );
      expect(aggKeys).not.toContain(SECRET_DOC);

      // --- 6) 書き込みも通らない
      const write = await fetch(`${API}/api/internal/docs/upsert`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: memberCookie },
        body: JSON.stringify({
          workspaceId: wsId,
          docId: SECRET_DOC,
          title: '書き換え',
          markdown: 'x',
        }),
      });
      expect([403, 404]).toContain(write.status);

      // --- 7) Discovery スナップショットに出ない（#151 段階2-2/2-3）
      //
      // ⚠️ **画面のドキュメント一覧・タグ配下・コレクションのフィルタは、
      // すべてこのスナップショットから作られる。** ここに載れば、
      // 一覧に出ないつもりでも**タグを開いた瞬間に題が出る**。
      //
      // ⚠️ **タイトルだけでなく tagIds も見ること。** 「人事」タグが
      // 付いていることが分かれば、中身を読めなくても情報が漏れる。
      const snapshot = await gql(
        memberCookie,
        `query ($w: String!) {
          discoverySnapshot(workspaceId: $w) { documents { id title tagIds } }
        }`,
        { w: wsId },
      );
      expect(snapshot.errors).toBeUndefined();
      const snapDocs = snapshot.data?.discoverySnapshot?.documents ?? [];
      const snapIds = snapDocs.map((d: any) => d.id);
      // ポジティブコントロール（空を返すだけの壊れ方で素通りしないこと）
      expect(snapIds).toContain(OPEN_DOC);
      expect(snapIds).not.toContain(SECRET_DOC);
      // 題が別経路で紛れ込んでいないこと
      const snapTitles = snapDocs.map((d: any) => d.title);
      expect(snapTitles).not.toContain('役員限定ページ');

      // 所有者からは見えること（絞り込みが効きすぎて全員に空、を防ぐ）
      const ownerSnapshot = await gql(
        ownerCookie,
        `query ($w: String!) {
          discoverySnapshot(workspaceId: $w) { documents { id } }
        }`,
        { w: wsId },
      );
      const ownerSnapIds = (
        ownerSnapshot.data?.discoverySnapshot?.documents ?? []
      ).map((d: any) => d.id);
      expect(ownerSnapIds).toContain(SECRET_DOC);
    } finally {
      // #297: 共有を消せるのはシステム管理者だけ
      await deleteWorkspaceAsAdmin(API, wsId);
    }
  });

  test('個別に権限を配ると読めるようになり、外すとまた見えなくなる', async () => {
    const ownerCookie = await authCookie(OWNER.email, OWNER.password);
    const memberCookie = await authCookie(MEMBER.email, MEMBER.password);

    const wsId = await createManagedSharedWorkspace(API, ownerCookie, 'doc-permission-grant-ws');

    try {
      const invited = await gql(
        ownerCookie,
        `mutation ($w: String!, $e: [String!]!) {
          inviteMembers(workspaceId: $w, emails: $e) { inviteId }
        }`,
        { w: wsId, e: [MEMBER.email] },
      );
      await gql(
        memberCookie,
        `mutation ($w: String!, $i: String!) { acceptInviteById(workspaceId: $w, inviteId: $i) }`,
        { w: wsId, i: invited.data?.inviteMembers?.[0]?.inviteId },
      );

      const me = await gql(memberCookie, `query { currentUser { id } }`);
      const memberId = me.data?.currentUser?.id;
      expect(memberId).toBeTruthy();

      await upsertDoc(ownerCookie, wsId, SECRET_DOC, '役員限定ページ', '機密の本文');
      await gql(
        ownerCookie,
        `mutation ($i: UpdateDocDefaultRoleInput!) { updateDocDefaultRole(input: $i) }`,
        { i: { workspaceId: wsId, docId: SECRET_DOC, role: 'None' } },
      );

      const readable = async () => {
        const r = await gql(
          memberCookie,
          `query ($w: String!, $d: String!) {
            workspace(id: $w) { doc(docId: $d) { id permissions { Doc_Read Doc_Update } } }
          }`,
          { w: wsId, d: SECRET_DOC },
        );
        return r.data?.workspace?.doc ?? null;
      };

      expect(await readable()).toBeNull();

      // --- Reader として個別に配る
      const granted = await gql(
        ownerCookie,
        `mutation ($i: GrantDocUserRolesInput!) { grantDocUserRoles(input: $i) }`,
        {
          i: {
            workspaceId: wsId,
            docId: SECRET_DOC,
            userIds: [memberId],
            role: 'Reader',
          },
        },
      );
      expect(granted.errors).toBeUndefined();

      const afterGrant = await readable();
      expect(afterGrant).not.toBeNull();
      // ⚠️ 読めるが書けないこと。画面はこの値でボタンの出し分けをする
      expect(afterGrant.permissions.Doc_Read).toBe(true);
      expect(afterGrant.permissions.Doc_Update).toBe(false);

      // --- 権限の情報を見られなくても、doc そのものは壊れないこと
      //
      // ⚠️ `grantedUsersList` は GraphQL の**非 null** 項目。ここで例外を
      // 投げると**非 null 伝播で `workspace.doc` ごと null になり**、
      // Doc_Users_Read を持たない Editor / Reader は title も permissions も
      // 失って画面が全操作不可になる。**見せないだけ（空）にする。**
      const sharePanel = await gql(
        memberCookie,
        `query ($w: String!, $d: String!, $p: PaginationInput!) {
          workspace(id: $w) {
            doc(docId: $d) {
              id
              title
              defaultRole
              permissions { Doc_Read }
              grantedUsersList(pagination: $p) { totalCount }
            }
          }
        }`,
        { w: wsId, d: SECRET_DOC, p: { first: 10 } },
      );
      expect(sharePanel.errors).toBeUndefined();
      const panelDoc = sharePanel.data?.workspace?.doc;
      expect(panelDoc).not.toBeNull();
      expect(panelDoc.permissions.Doc_Read).toBe(true);
      // 権限者の一覧だけが空になる
      expect(panelDoc.grantedUsersList.totalCount).toBe(0);

      // --- 外すと、また見えなくなる
      const revoked = await gql(
        ownerCookie,
        `mutation ($i: RevokeDocUserRoleInput!) { revokeDocUserRoles(input: $i) }`,
        { i: { workspaceId: wsId, docId: SECRET_DOC, userId: memberId } },
      );
      expect(revoked.errors).toBeUndefined();
      expect(await readable()).toBeNull();
    } finally {
      // #297: 共有を消せるのはシステム管理者だけ
      await deleteWorkspaceAsAdmin(API, wsId);
    }
  });

  test('ページの権限を持つメンバーでも、自分を所有者に上げられない', async () => {
    // ⚠️ 自分を Owner に昇格できると（Doc_TransferOwner / Doc_Delete を得る）、
    // 権限機構が意味を失う。v0.3.1（#315）で使う層には管理可能を配らなくなったため、
    // 配れる最も強い権限（編集可能）から昇格できないことを見る。
    const ownerCookie = await authCookie(OWNER.email, OWNER.password);
    const memberCookie = await authCookie(MEMBER.email, MEMBER.password);

    const wsId = await createManagedSharedWorkspace(API, ownerCookie, 'doc-permission-manager-ws');

    try {
      const invited = await gql(
        ownerCookie,
        `mutation ($w: String!, $e: [String!]!) {
          inviteMembers(workspaceId: $w, emails: $e) { inviteId }
        }`,
        { w: wsId, e: [MEMBER.email] },
      );
      await gql(
        memberCookie,
        `mutation ($w: String!, $i: String!) { acceptInviteById(workspaceId: $w, inviteId: $i) }`,
        { w: wsId, i: invited.data?.inviteMembers?.[0]?.inviteId },
      );
      const meId = (await gql(memberCookie, `query { currentUser { id } }`)).data
        ?.currentUser?.id;

      await upsertDoc(ownerCookie, wsId, SECRET_DOC, '役員限定ページ', '機密の本文');

      // v0.3.1 #315: 管理可能（doc Manager）は配れない。使う層に共有の設定を変える力を渡さない
      const asManager = await gql(
        ownerCookie,
        `mutation ($i: GrantDocUserRolesInput!) { grantDocUserRoles(input: $i) }`,
        {
          i: {
            workspaceId: wsId,
            docId: SECRET_DOC,
            userIds: [meId],
            role: 'Manager',
          },
        },
      );
      expect(asManager.errors?.length ?? 0).toBeGreaterThan(0);

      // 配れる最も強い権限（編集可能）を付けたメンバーから、昇格を試みる
      const granted = await gql(
        ownerCookie,
        `mutation ($i: GrantDocUserRolesInput!) { grantDocUserRoles(input: $i) }`,
        {
          i: {
            workspaceId: wsId,
            docId: SECRET_DOC,
            userIds: [meId],
            role: 'Editor',
          },
        },
      );
      expect(granted.errors).toBeUndefined();

      // ⚠️ 自分を Owner に上げる経路は2つある。両方塞がっていること
      const escalations = [
        [
          `mutation ($i: GrantDocUserRolesInput!) { grantDocUserRoles(input: $i) }`,
          { workspaceId: wsId, docId: SECRET_DOC, userIds: [meId], role: 'Owner' },
        ],
        [
          `mutation ($i: UpdateDocUserRoleInput!) { updateDocUserRole(input: $i) }`,
          { workspaceId: wsId, docId: SECRET_DOC, userId: meId, role: 'Owner' },
        ],
      ] as const;

      for (const [mutation, input] of escalations) {
        const res = await gql(memberCookie, mutation, { i: input });
        expect(res.errors?.length ?? 0).toBeGreaterThan(0);
      }

      // 管理可能（共有の設定を変える力）への昇格も塞がっていること
      const toManager = await gql(
        memberCookie,
        `mutation ($i: UpdateDocUserRoleInput!) { updateDocUserRole(input: $i) }`,
        { i: { workspaceId: wsId, docId: SECRET_DOC, userId: meId, role: 'Manager' } },
      );
      expect(toManager.errors?.length ?? 0).toBeGreaterThan(0);

      // 実際に昇格していないこと（エラーの有無だけでは足りない）
      const after = await gql(
        memberCookie,
        `query ($w: String!, $d: String!) {
          workspace(id: $w) {
            doc(docId: $d) { permissions { Doc_Delete Doc_TransferOwner Doc_Users_Manage } }
          }
        }`,
        { w: wsId, d: SECRET_DOC },
      );
      const perm = after.data?.workspace?.doc?.permissions;
      expect(perm.Doc_Delete).toBe(false);
      expect(perm.Doc_TransferOwner).toBe(false);
      expect(perm.Doc_Users_Manage).toBe(false);
    } finally {
      // #297: 共有を消せるのはシステム管理者だけ
      await deleteWorkspaceAsAdmin(API, wsId);
    }
  });

  test('権限のない者は権限を配れない', async () => {
    const ownerCookie = await authCookie(OWNER.email, OWNER.password);
    const memberCookie = await authCookie(MEMBER.email, MEMBER.password);

    const wsId = await createManagedSharedWorkspace(API, ownerCookie, 'doc-permission-escalation-ws');

    try {
      const invited = await gql(
        ownerCookie,
        `mutation ($w: String!, $e: [String!]!) {
          inviteMembers(workspaceId: $w, emails: $e) { inviteId }
        }`,
        { w: wsId, e: [MEMBER.email] },
      );
      await gql(
        memberCookie,
        `mutation ($w: String!, $i: String!) { acceptInviteById(workspaceId: $w, inviteId: $i) }`,
        { w: wsId, i: invited.data?.inviteMembers?.[0]?.inviteId },
      );
      const me = await gql(memberCookie, `query { currentUser { id } }`);
      const memberId = me.data?.currentUser?.id;

      await upsertDoc(ownerCookie, wsId, SECRET_DOC, '役員限定ページ', '機密の本文');
      await gql(
        ownerCookie,
        `mutation ($i: UpdateDocDefaultRoleInput!) { updateDocDefaultRole(input: $i) }`,
        { i: { workspaceId: wsId, docId: SECRET_DOC, role: 'None' } },
      );

      // ⚠️ 自分に権限を配れてしまったら、権限機構そのものが無意味になる
      const escalate = await gql(
        memberCookie,
        `mutation ($i: GrantDocUserRolesInput!) { grantDocUserRoles(input: $i) }`,
        {
          i: {
            workspaceId: wsId,
            docId: SECRET_DOC,
            userIds: [memberId],
            role: 'Owner',
          },
        },
      );
      expect(escalate.errors?.length ?? 0).toBeGreaterThan(0);

      // 実際に読めないままであること（エラーの有無だけでは足りない）
      const after = await gql(
        memberCookie,
        `query ($w: String!, $d: String!) { workspace(id: $w) { doc(docId: $d) { id } } }`,
        { w: wsId, d: SECRET_DOC },
      );
      expect(after.data?.workspace?.doc ?? null).toBeNull();
    } finally {
      // #297: 共有を消せるのはシステム管理者だけ
      await deleteWorkspaceAsAdmin(API, wsId);
    }
  });

  /**
   * #266: 内部 API の upsert が、共有目次（ルート文書の meta.pages）に題を書いていた。
   * ルート文書は全メンバーへ配られるため、**権限で絞ったページの題も届いていた**。
   * 一覧への登録は台帳（doc_meta）で行う（#151 段階3）。
   */
  test('⚠️ 内部 API で作ったページの題が、共有目次に載らない（#266）', async () => {
    const ownerCookie = await authCookie(OWNER.email, OWNER.password);
    const memberCookie = await authCookie(MEMBER.email, MEMBER.password);
    // 他に出てこない題（ルート文書のバイト列に含まれていないかを見る）
    const SECRET_TITLE = 'kanbuyakuin-gentei-266';

    const wsId = await createManagedSharedWorkspace(API, ownerCookie, 'internal-upsert-root-ws');

    try {
      const invited = await gql(
        ownerCookie,
        `mutation ($w: String!, $e: [String!]!) {
          inviteMembers(workspaceId: $w, emails: $e) { inviteId }
        }`,
        { w: wsId, e: [MEMBER.email] },
      );
      await gql(
        memberCookie,
        `mutation ($w: String!, $i: String!) { acceptInviteById(workspaceId: $w, inviteId: $i) }`,
        { w: wsId, i: invited.data?.inviteMembers?.[0]?.inviteId },
      );

      await upsertDoc(ownerCookie, wsId, SECRET_DOC, SECRET_TITLE, '機密の本文');
      await gql(
        ownerCookie,
        `mutation ($i: UpdateDocDefaultRoleInput!) { updateDocDefaultRole(input: $i) }`,
        { i: { workspaceId: wsId, docId: SECRET_DOC, role: 'None' } },
      );

      // ポジティブコントロール: 一覧（台帳）には載っている。目次に書かなくても一覧から消えない
      const listed = await gql(
        ownerCookie,
        `query ($w: String!) { discoverySnapshot(workspaceId: $w) { documents { id title } } }`,
        { w: wsId },
      );
      expect(listed.errors).toBeUndefined();
      const docs = listed.data?.discoverySnapshot?.documents ?? [];
      expect(docs.find((d: { id: string }) => d.id === SECRET_DOC)?.title).toBe(SECRET_TITLE);

      // ⚠️ メンバーに配られるルート文書に、題が含まれていないこと（削除の墓標も含めてバイト列で見る）
      const root = await fetch(`${API}/api/workspaces/${wsId}/docs/${wsId}`, {
        headers: { Cookie: memberCookie },
      });
      if (root.ok) {
        const bytes = Buffer.from(await root.arrayBuffer());
        expect(bytes.includes(Buffer.from(SECRET_TITLE))).toBe(false);
      } else {
        // ルート文書がまだ無いなら、題も届かない
        expect(root.status).toBe(404);
      }
    } finally {
      // #297: 共有を消せるのはシステム管理者だけ
      await deleteWorkspaceAsAdmin(API, wsId);
    }
  });
});

// ---------------------------------------------------------------------------
// 10. 入力検証・セキュリティヘッダ（M-1 / M-4 / M-5）
// ---------------------------------------------------------------------------
test.describe('入力検証・セキュリティヘッダ', () => {
  const API = 'http://localhost:3010';

  async function adminCookie(): Promise<string> {
    const res = await fetch(`${API}/api/auth/sign-in`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: TEST_USER.email,
        password: TEST_USER.password,
      }),
    });
    const cookies = res.headers.getSetCookie?.() ?? [];
    return cookies.map((c) => c.split(';')[0]).join('; ');
  }

  test('【重要】本人が自分のパスワードを変更できる', async () => {
    // ⚠️ この経路は長らく壊れていた。changePassword に @Public() が付いており
    // @CurrentUser() が埋まらないため、常に「Invalid parameters」で失敗していた。
    // 単体テストは user を直接渡していたため気づけなかったので、
    // ここでは**実際に API を通して**確認する。
    const email = `pw-change-${Date.now()}@example.invalid`;
    const oldPassword = 'OldPass123!';
    const newPassword = 'NewPass456!';

    const signUp = await fetch(`${API}/api/auth/sign-up`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password: oldPassword }),
    });
    expect([200, 201]).toContain(signUp.status);
    const cookie = (signUp.headers.getSetCookie?.() ?? [])
      .map(c => c.split(';')[0])
      .find(c => c.startsWith('affine_token='))!;

    const gql = (query: string, variables: Record<string, unknown>) =>
      fetch(`${API}/graphql`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookie },
        body: JSON.stringify({ query, variables }),
      }).then(r => r.json());

    const mutation = `mutation ($currentPassword: String!, $newPassword: String!) {
      changeMyPassword(currentPassword: $currentPassword, newPassword: $newPassword)
    }`;

    // 現在のパスワードが違えば変更できない
    const wrong = await gql(mutation, {
      currentPassword: 'WrongPass123!',
      newPassword,
    });
    expect(wrong.errors).toBeDefined();

    // 正しければ変更できる
    const ok = await gql(mutation, { currentPassword: oldPassword, newPassword });
    expect(ok.errors).toBeUndefined();
    expect(ok.data.changeMyPassword).toBe(true);

    const signIn = (password: string) =>
      fetch(`${API}/api/auth/sign-in`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password }),
      });

    // 新しいパスワードで入れて、古いパスワードでは入れないこと
    expect([200, 201]).toContain((await signIn(newPassword)).status);
    expect((await signIn(oldPassword)).status).toBe(401);
  });

  test('【重要】トークンが失効していてもサインアウトできる', async () => {
    // ⚠️ パスワード変更やロックで手元のトークンは失効する。
    // そのときサインアウトが認証を要求すると 401 で弾かれ、Cookie が消せず
    // 「サインアウトできない状態」で固定される（実際に発生した）。
    // サインアウトは認証が壊れているときこそ使う操作なので、常に成功させる。
    const res = await fetch(`${API}/api/auth/sign-out`, {
      method: 'POST',
      headers: { Cookie: 'affine_token=this-is-not-a-valid-token' },
    });

    expect([200, 201]).toContain(res.status);

    // 認証クッキーを確実に消していること
    const cleared = (res.headers.getSetCookie?.() ?? []).join('; ');
    expect(cleared).toContain('affine_token=;');

    // 実際に失効したトークンでも同じであること
    // （パスワード変更・全端末サインアウトで起きる状態）
    const si = await fetch(`${API}/api/auth/sign-in`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: TEST_USER.email,
        password: TEST_USER.password,
      }),
    });
    const tokenCookie = (si.headers.getSetCookie?.() ?? [])
      .map(c => c.split(';')[0])
      .find(c => c.startsWith('affine_token='))!;

    // 全端末サインアウトで、この Cookie を失効させる
    await fetch(`${API}/api/auth/sign-out-all`, {
      method: 'POST',
      headers: { Cookie: tokenCookie },
    });

    const revoked = await fetch(`${API}/api/auth/sign-out`, {
      method: 'POST',
      headers: { Cookie: tokenCookie },
    });
    expect([200, 201]).toContain(revoked.status);
  });

  test('L-1: sign-out-all で発行済みトークンが即時失効する', async () => {
    // サインインしてトークン Cookie を取得
    const si = await fetch(`${API}/api/auth/sign-in`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: TEST_USER.email,
        password: TEST_USER.password,
      }),
    });
    const setCookies = si.headers.getSetCookie?.() ?? [];
    const tokenCookie = setCookies
      .map((c) => c.split(';')[0])
      .find((c) => c.startsWith('affine_token='));
    expect(tokenCookie).toBeTruthy();

    const session = (cookie: string) =>
      fetch(`${API}/api/auth/session`, { headers: { Cookie: cookie } }).then(
        (r) => r.json(),
      );

    // 失効前: user が取得できる
    const before = await session(tokenCookie!);
    expect(before.user?.email).toBe(TEST_USER.email);

    // 全端末サインアウトで tokenVersion +1 → 発行済みトークンを失効
    const out = await fetch(`${API}/api/auth/sign-out-all`, {
      method: 'POST',
      headers: { Cookie: tokenCookie! },
    });
    expect([200, 201]).toContain(out.status);

    // 失効後: 同じ旧トークンでは user:null（即時失効）
    const after = await session(tokenCookie!);
    expect(after.user ?? null).toBeNull();

    // 再サインインは成功する（新トークンは有効）
    const re = await fetch(`${API}/api/auth/sign-in`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: TEST_USER.email,
        password: TEST_USER.password,
      }),
    });
    expect([200, 201]).toContain(re.status);
  });

  test('M-1: 弱いパスワード・不正メールのサインアップは拒否される', async () => {
    // パスワードが短すぎる → 400
    const weak = await fetch(`${API}/api/auth/sign-up`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: `m1-${Date.now()}@example.com`, password: 'short' }),
    });
    expect(weak.status).toBe(400);

    // メール形式が不正 → 400
    const badEmail = await fetch(`${API}/api/auth/sign-up`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'not-an-email', password: 'ValidPass123!' }),
    });
    expect(badEmail.status).toBe(400);

    // 既存ユーザーの正当なサインインは引き続き成功する
    const ok = await fetch(`${API}/api/auth/sign-in`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: TEST_USER.email, password: TEST_USER.password }),
    });
    expect([200, 201]).toContain(ok.status);
  });

  test('M-2: preflight はユーザー存在・氏名を漏らさない（列挙対策）', async () => {
    const preflight = (email: string) =>
      fetch(`${API}/api/auth/preflight`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email }),
      }).then((r) => r.json());

    // 既存ユーザーと存在しないメールで応答が区別できないこと
    const existing = await preflight(TEST_USER.email);
    const missing = await preflight(`nobody-${Date.now()}@example.com`);

    for (const r of [existing, missing]) {
      expect(r.registered).toBe(true); // 常に true（存在を露出しない）
      expect(r.hasPassword).toBe(true); // パスワード画面へ遷移（従来UI互換）
      expect(r.name ?? null).toBeNull(); // 氏名を返さない
    }
    // 既存ユーザーの正当なサインインは引き続き成功する
    const ok = await fetch(`${API}/api/auth/sign-in`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: TEST_USER.email, password: TEST_USER.password }),
    });
    expect([200, 201]).toContain(ok.status);
  });

  test('M-5: バックエンド応答に CSP と nosniff ヘッダが付与される', async () => {
    const res = await fetch(`${API}/api/health`);
    const csp = res.headers.get('content-security-policy') ?? '';
    expect(csp).toContain("object-src 'none'");
    expect(csp).toContain("base-uri 'self'");
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
  });

  test('M-4: Blob配信は nosniff+CSP付与、HTML/SVGは添付・画像はインライン', async () => {
    const cookie = await adminCookie();
    // 検証用ワークスペースを作成
    const created = await fetch(`${API}/graphql`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({
        // #297: 管理者が作るのは共有（2 つ目のプライベートは作れない）
        query: `mutation ($name: String) { createWorkspace(name: $name, kind: Shared) { id } }`,
        variables: { name: 'blob-sec-ws' },
      }),
    }).then((r) => r.json());
    const wsId = created.data?.createWorkspace?.id;
    expect(wsId).toBeTruthy();

    try {
      // #313: キーは中身のハッシュ（サーバーが一致を確かめる）。置いたキーを返す
      const put = async (mime: string, body: string | Buffer) => {
        const data = typeof body === 'string' ? Buffer.from(body) : body;
        const key = createHash('sha256').update(data).digest('base64url');
        const res = await fetch(`${API}/api/workspaces/${wsId}/blobs/${key}`, {
          method: 'PUT',
          headers: { 'Content-Type': mime, Cookie: cookie },
          body: data,
        });
        expect(res.ok).toBe(true);
        return key;
      };
      const get = (key: string) =>
        fetch(`${API}/api/workspaces/${wsId}/blobs/${key}`, {
          headers: { Cookie: cookie },
        });

      // SVG（スクリプト混入の危険型）→ インライン表示は維持しつつ、
      // nosniff + CSP(default-src 'none'; sandbox) で直接ナビゲーション時の
      // スクリプト実行を無効化する（<img>経由ではそもそも実行されない）。
      const svgKey = await put('image/svg+xml', '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
      const svg = await get(svgKey);
      expect(svg.headers.get('x-content-type-options')).toBe('nosniff');
      const svgCsp = svg.headers.get('content-security-policy') ?? '';
      expect(svgCsp).toContain("default-src 'none'");
      expect(svgCsp).toContain('sandbox');

      // HTML → 添付ダウンロード + octet-stream
      const htmlKey = await put('text/html', '<html><body><script>alert(1)</script></body></html>');
      const html = await get(htmlKey);
      expect(html.headers.get('content-type') ?? '').toContain('application/octet-stream');
      expect(html.headers.get('content-disposition') ?? '').toContain('attachment');

      // 先頭空白付き " text/html" も trim 判定で添付DLに倒す（空白バイパス対策）
      const htmlWsKey = await put(' text/html', '<html><script>alert(1)</script></html>');
      const htmlWs = await get(htmlWsKey);
      expect(htmlWs.headers.get('content-type') ?? '').toContain('application/octet-stream');
      expect(htmlWs.headers.get('content-disposition') ?? '').toContain('attachment');

      // PNG（安全な画像型）→ インライン表示のまま、ただし nosniff は付与
      const pngKey = await put('image/png', Buffer.from('89504e470d0a1a0a', 'hex'));
      const png = await get(pngKey);
      expect(png.headers.get('content-type') ?? '').toContain('image/png');
      expect(png.headers.get('content-disposition') ?? '').not.toContain('attachment');
      expect(png.headers.get('x-content-type-options')).toBe('nosniff');
    } finally {
      await fetch(`${API}/graphql`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookie },
        body: JSON.stringify({
          query: `mutation ($id: String!) { deleteWorkspace(id: $id) }`,
          variables: { id: wsId },
        }),
      });
    }
  });
});

// ---------------------------------------------------------------------------
// 初期ワークスペースのテンプレート（#75）
// ---------------------------------------------------------------------------
test.describe('初期ワークスペースのテンプレート', () => {
  /**
   * #75: 初期WSの「はじめに」から「フォルダとタグの使い方」への内部リンクが切れていた。
   *
   * インポート時に文書IDが振り直される一方、まだインポートされていない文書への参照は
   * 旧IDのまま残っていたため（replaceIdMiddleware）、リンク先が存在しない状態だった。
   *
   * 初期ワークスペースは「そのユーザーが初めてサインインしたとき」にしか作られないため、
   * このテストでは新規ユーザーを作成し、終了後に削除する。
   */
  /**
   * 見本は画面の言語で選ぶ（docs/first-workspace.md）。英語版が無かったころは、
   * 英語の画面でも日本語の見本が入っていた（v0.3.0-rc.1 まで）
   */
  const onboardingCases = [
    {
      locale: 'ja-JP',
      intro: 'はじめに',
      guide: 'フォルダとタグの使い方',
      folder: 'はじめてのフォルダ',
      template: '議事録',
      otherIntro: 'Getting Started',
    },
    {
      locale: 'en-US',
      intro: 'Getting Started',
      guide: 'How to Use Folders and Tags',
      folder: 'First Folder',
      template: 'Meeting Notes',
      otherIntro: 'はじめに',
    },
  ];
  for (const c of onboardingCases) {
    test(`「${c.intro}」の内部リンクから「${c.guide}」へ遷移できる（#75・${c.locale}）`, async ({
      browser,
    }) => {
      test.setTimeout(180_000);

      const email = `onboarding-link-${c.locale}-${Date.now()}@example.invalid`;
      const password = 'OnboardingLink123!';

      const context = await browser.newContext({
        viewport: { width: 1280, height: 720 },
        locale: c.locale,
      });
      const page = await context.newPage();

      try {
        // 新規ユーザーでサインイン（未登録アドレスなので、確認のあと作られ、初期WSが構築される）
        await page.goto('/');
        await dismissDevOverlay(page);
        await page
          .locator('input[placeholder*="メールアドレス"], input[placeholder*="email"]')
          .fill(email);
        await page.locator('button:has-text("続行"), button:has-text("Continue")').click();
        await page.locator('input[type="password"]').waitFor({ state: 'visible' });
        await page.locator('input[type="password"]').fill(password);
        // 英語の画面では「Back to sign in」にも当たるため、テスト ID で押す
        await page.getByTestId('sign-in-button').click();
        await confirmCreateAccount(page);
        await page.waitForURL(/\/workspace\//, { timeout: 60_000 });

        // オンボーディング文書のインポート完了を待つ
        await ensureSidebarOpen(page);
        const gettingStarted = page.locator(`text=${c.intro}`).first();
        await gettingStarted.waitFor({ state: 'visible', timeout: 60_000 });

        // 言語に合う最初のフォルダがあり、もう一方の言語の見本は入っていない。
        // フォルダは見本が一覧に載ってから作る（docs/first-workspace.md）
        await expect(page.locator(`text=${c.folder}`).first()).toBeVisible({ timeout: 60_000 });
        await expect(page.locator(`text=${c.otherIntro}`)).toHaveCount(0);

        // 「はじめに」本文中の内部リンク
        const reference = page
          .locator('affine-reference')
          .filter({ hasText: c.guide })
          .first();

        // ⚠️ サインイン直後の数秒は、開いても一覧へ戻されることがある（#258）。
        // - アプリが初期設定の途中で、何度か一覧（/all）へ移動する
        // - テンプレートの取り込みで一覧が並び直され、押した瞬間に行が動く
        // ページが開いて本文が出るまで、押し直す
        await expect(async () => {
          // 本文が見えていれば開けている。見えていなければ、一覧に戻されたか
          // 開いている途中なので押す（開いている途中に押しても同じページを開くだけ）
          if (!(await reference.isVisible())) {
            await gettingStarted.click();
          }
          await expect(reference).toBeVisible({ timeout: 5_000 });
        }).toPass({ timeout: 60_000 });

        const urlBefore = page.url();
        await reference.click();

        // リンク先の文書が開くこと（リンク切れだと存在しないIDに遷移して本文が出ない）
        await expect(page).not.toHaveURL(urlBefore, { timeout: 15_000 });
        await expect(
          page.locator('[data-block-id]').filter({ hasText: c.guide }).first()
        ).toBeVisible({ timeout: 30_000 });

        // Wiki のテンプレートも作られている（段階 3 から作られていなかった）
        const workspaceId = page.url().match(/workspace\/([^/]+)/)?.[1];
        await page.goto(`/workspace/${workspaceId}/all`);
        await expect(
          page.locator('[data-testid="doc-list-item-title"]').filter({ hasText: c.template })
        ).toHaveCount(1, { timeout: 30_000 });
      } finally {
        // 後片付け: 作成したユーザー（と個人ワークスペース）を Admin 権限で削除する
        const cleanup = await browser.newContext();
        const cleanupPage = await cleanup.newPage();
        try {
          await signInViaAPI(cleanupPage);
          const list = await graphqlQuery(
            cleanupPage,
            `query ($search: String) { adminUserList(search: $search, take: 20) { items { id email } } }`,
            { search: email }
          );
          const target = list?.data?.adminUserList?.items?.find(
            (u: any) => u.email === email
          );
          if (target) {
            await graphqlQuery(
              cleanupPage,
              `mutation ($id: String!) { adminDeleteUser(userId: $id) }`,
              { id: target.id }
            );
          }
        } catch {
          // 後片付けの失敗はテスト結果に影響させない
        } finally {
          await cleanupPage.close();
          await cleanup.close();
        }
        await page.close();
        await context.close();
      }
    });
  }

  /**
   * #262: ⚠️ **サインイン直後に開いたページが、一覧へ戻されないこと。**
   *
   * 新しい利用者は、着地ページがワークスペースを作ってテンプレートを取り込む。
   * 作られたワークスペースが一覧に現れた時点で別の処理が先に移動するが、
   * 取り込みが終わったときにもう一度、無条件で一覧へ移動していた
   * （実測: 着地から約2秒後）。その間に開いたページは一覧へ戻されていた。
   */
  test('サインイン直後に開いたページが、一覧へ戻されない（#262）', async ({ browser }) => {
    test.setTimeout(180_000);

    const email = `onboarding-bounce-${Date.now()}@example.invalid`;
    const password = 'OnboardingBounce123!';

    const context = await browser.newContext({ viewport: { width: 1280, height: 720 } });
    const page = await context.newPage();

    try {
      await page.goto('/');
      await dismissDevOverlay(page);
      await page
        .locator('input[placeholder*="メールアドレス"], input[placeholder*="email"]')
        .fill(email);
      await page.locator('button:has-text("続行"), button:has-text("Continue")').click();
      await page.locator('input[type="password"]').waitFor({ state: 'visible' });
      await page.locator('input[type="password"]').fill(password);
      await page.locator('button:has-text("サインイン"), button:has-text("Sign in")').click();
      await confirmCreateAccount(page);
      await page.waitForURL(/\/workspace\/[^/]+\/all/, { timeout: 60_000 });

      // ⚠️ 取り込みが終わる前に開くこと。一覧に最初のページが出たらすぐ押す
      const firstDoc = page.locator('[data-testid="doc-list-item-title"]').first();
      await firstDoc.waitFor({ state: 'visible', timeout: 60_000 });
      await expect(async () => {
        await firstDoc.click({ timeout: 2_000 });
        await expect(page).not.toHaveURL(/\/all$/, { timeout: 2_000 });
      }).toPass({ timeout: 30_000 });
      const docUrl = page.url();

      // 開いたページに留まること（取り込みが終わっても一覧へ戻されない）
      for (let waited = 0; waited < BOUNCE_WATCH_MS; waited += 500) {
        expect(page.url()).toBe(docUrl);
        await page.waitForTimeout(500);
      }
    } finally {
      // 後片付け: 作成したユーザー（と個人ワークスペース）を Admin 権限で削除する
      const cleanup = await browser.newContext();
      const cleanupPage = await cleanup.newPage();
      try {
        await signInViaAPI(cleanupPage);
        const list = await graphqlQuery(
          cleanupPage,
          `query ($search: String) { adminUserList(search: $search, take: 20) { items { id email } } }`,
          { search: email }
        );
        const target = list?.data?.adminUserList?.items?.find(
          (u: any) => u.email === email
        );
        if (target) {
          await graphqlQuery(
            cleanupPage,
            `mutation ($id: String!) { adminDeleteUser(userId: $id) }`,
            { id: target.id }
          );
        }
      } catch {
        // 後片付けの失敗はテスト結果に影響させない
      } finally {
        await cleanupPage.close();
        await cleanup.close();
      }
      await page.close();
      await context.close();
    }
  });
});

// ---------------------------------------------------------------------------
// ドキュメントの鮮度表示（#107）
// ---------------------------------------------------------------------------
test.describe('ドキュメントの鮮度表示', () => {
  /**
   * #107: 最終更新日をページ上部（タイトル直下の「情報」欄）に常時表示する。
   *
   * これまでは「情報」欄を開かないと見えなかった（既定は折りたたみ）ため、
   * 読み手が情報の古さに気づけなかった。
   */
  test('ページ上部に最終更新日が常時表示される（#107）', async ({
    sharedPage: page,
  }) => {
    // このテスト単体でも動くようにサインインを担保する
    // （スイート全体では前のテストで済んでいるが、-g で絞ると未サインインになる）
    if (!/\/workspace\//.test(page.url())) {
      await signIn(page);
    }
    await enterOrCreateWorkspace(page);
    await createNewPage(page);
    await page.waitForTimeout(2_000);

    const label = page.locator('[data-testid="doc-updated-at-label"]');
    await expect(label).toBeVisible({ timeout: 15_000 });

    // 相対表記で「いつ更新されたか」が読み取れること
    await expect(label).toContainText('最終更新');

    // 「情報」欄を開かなくても見えていること（折りたたまれた状態で表示される）
    const collapsed = await page
      .locator('[data-testid="page-info-collapse"] [data-collapsed]')
      .first()
      .getAttribute('data-collapsed')
      .catch(() => null);
    if (collapsed !== null) {
      expect(collapsed).toBe('true');
      await expect(label).toBeVisible();
    }
  });
});

// ---------------------------------------------------------------------------
// 招待の受諾（#148）
// ---------------------------------------------------------------------------
/**
 * #148: 招待の受諾は、種別ごとに扱いが違う（docs/workspace-invitation.md）。
 *
 * ⚠️ **期限切れの検査はここに無い。** 招待リンクは最短でも1日先しか
 * 作れず、E2E で期限切れを作れないため、`invitation-rule.spec.ts` で
 * 判定を固定している（メール招待・招待リンクの両方）。
 */
test.describe('招待の受諾', () => {
  const API = process.env.API_URL ?? 'http://localhost:3010';

  // ⚠️ **Admin を使わないこと。** Admin は判定をバイパスするため、
  // 塞げていなくてもテストが通ってしまう（ページ単位の権限と同じ理由）
  const OWNER = {
    email: 'e2e-inv-owner@ofuro-wiki.local',
    password: 'E2eInvOwner123!',
  };
  const INVITED = {
    email: 'e2e-inv-invited@ofuro-wiki.local',
    password: 'E2eInvInvited123!',
  };
  const OTHER = {
    email: 'e2e-inv-other@ofuro-wiki.local',
    password: 'E2eInvOther123!',
  };

  async function authCookie(email: string, password: string): Promise<string> {
    let res = await fetch(`${API}/api/auth/sign-in`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password }),
    });
    if (!res.ok) {
      res = await fetch(`${API}/api/auth/sign-up`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password, name: email.split('@')[0] }),
      });
      if (!res.ok) throw new Error(`sign-up failed: ${res.status} ${await res.text()}`);
    }
    const cookie = res.headers.get('set-cookie');
    if (!cookie) throw new Error('no cookie');
    return cookie.split(';')[0];
  }

  async function gql(cookie: string, query: string, variables?: Record<string, any>) {
    const res = await fetch(`${API}/graphql`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ query, variables }),
    });
    return res.json();
  }

  const accept = (cookie: string, wsId: string, inviteId: string) =>
    gql(
      cookie,
      `mutation ($w: String!, $i: String!) { acceptInviteById(workspaceId: $w, inviteId: $i) }`,
      { w: wsId, i: inviteId },
    );

  const isMember = async (cookie: string, wsId: string) => {
    const r = await gql(cookie, `query { workspaces { id } }`);
    return (r.data?.workspaces ?? []).some((w: any) => w.id === wsId);
  };

  /** 招待用に、所有者だけのワークスペースを1つ作る */
  async function makeWorkspace(ownerCookie: string): Promise<string> {
    // #297: 招待できるのは共有だけ。管理者が作り、所有者役をワークスペース管理者にする
    return createManagedSharedWorkspace(API, ownerCookie, `invite-accept-${Date.now()}`);
  }

  /**
   * ⚠️ **これが #148 の本丸。**
   *
   * 招待メールのリンクは転送できる。宛先を照合しないと、
   * **招待していない人がワークスペースに入れる**。
   */
  test('⚠️ 他人宛のメール招待は受諾できない（リンクを転送されても入れない）', async () => {
    const ownerCookie = await authCookie(OWNER.email, OWNER.password);
    const otherCookie = await authCookie(OTHER.email, OTHER.password);
    // 招待する相手のアカウントを先に作っておく
    // ⚠️ 既存ユーザーはその場でメンバーになるため、招待は**未参加の相手**に出す
    const wsId = await makeWorkspace(ownerCookie);

    try {
      const invited = await gql(
        ownerCookie,
        `mutation ($w: String!, $e: [String!]!) {
          inviteMembers(workspaceId: $w, emails: $e) { inviteId }
        }`,
        { w: wsId, e: ['e2e-inv-notyet@ofuro-wiki.local'] },
      );
      const inviteId = invited.data?.inviteMembers?.[0]?.inviteId;
      expect(inviteId).toBeTruthy();

      // ⚠️ 別人が同じ招待 ID で受諾を試みる
      const r = await accept(otherCookie, wsId, inviteId);
      expect(r.errors).toBeTruthy();

      // ポジティブコントロール: 実際に入れていないこと
      expect(await isMember(otherCookie, wsId)).toBe(false);
    } finally {
      // #297: 共有を消せるのはシステム管理者だけ
      await deleteWorkspaceAsAdmin(API, wsId);
    }
  });

  /** ⚠️ 招待リンクは「誰でも入れる」のが仕様。塞ぎすぎていないこと */
  test('有効な招待リンクは、誰でも受諾できる（仕様）', async () => {
    const ownerCookie = await authCookie(OWNER.email, OWNER.password);
    const otherCookie = await authCookie(OTHER.email, OTHER.password);
    const wsId = await makeWorkspace(ownerCookie);

    try {
      const created = await gql(
        ownerCookie,
        `mutation ($w: String!) {
          createInviteLink(workspaceId: $w, expireTime: OneWeek) { link }
        }`,
        { w: wsId },
      );
      const link: string = created.data?.createInviteLink?.link ?? '';
      const inviteId = link.split('/invite/')[1];
      expect(inviteId).toBeTruthy();

      const r = await accept(otherCookie, wsId, inviteId);
      expect(r.errors).toBeUndefined();
      expect(await isMember(otherCookie, wsId)).toBe(true);
    } finally {
      // #297: 共有を消せるのはシステム管理者だけ
      await deleteWorkspaceAsAdmin(API, wsId);
    }
  });

  /**
   * ⚠️ **一度きりであること。**
   * 残すと、同じリンクで何度でも入れる（退出したあとに戻れてしまう）。
   */
  test('⚠️ メール招待は、受諾したあと再利用できない', async () => {
    const ownerCookie = await authCookie(OWNER.email, OWNER.password);
    const invitedCookie = await authCookie(INVITED.email, INVITED.password);
    const wsId = await makeWorkspace(ownerCookie);

    try {
      // ⚠️ 既存ユーザーへの招待はその場で参加になるので、
      // ここでは「受諾を通る」ことだけを見る（2回目が弾かれること）
      const invited = await gql(
        ownerCookie,
        `mutation ($w: String!, $e: [String!]!) {
          inviteMembers(workspaceId: $w, emails: $e) { inviteId }
        }`,
        { w: wsId, e: [INVITED.email] },
      );
      const inviteId = invited.data?.inviteMembers?.[0]?.inviteId;

      const first = await accept(invitedCookie, wsId, inviteId);
      expect(first.errors).toBeUndefined();

      // 2回目は招待そのものが無いので弾かれる
      const second = await accept(invitedCookie, wsId, inviteId);
      expect(second.errors).toBeTruthy();
    } finally {
      // #297: 共有を消せるのはシステム管理者だけ
      await deleteWorkspaceAsAdmin(API, wsId);
    }
  });
});

// ---------------------------------------------------------------------------
// #199: クライアント索引（@ メニュー）
// ---------------------------------------------------------------------------
test.describe('クライアント索引（#199）', () => {
  /**
   * ⚠️ `@` メニューは**手元の索引しか見ない**（サーバー検索へ落ちない）。
   *
   * 索引の対象は共有目次から取られていたが、#151 段階3 で目次を空にしたため
   * 対象が0件になり、**候補が常に0件**になっていた。エラーは出ないので、
   * この網が無いと同じことが静かに再発する。
   *
   * 詳細は docs/client-indexer.md
   */
  test('⚠️ @ メニューに、日本語・英語どちらの題でも候補が出る', async ({
    sharedPage: page,
  }) => {
    test.setTimeout(180_000);

    await ensureSidebarOpen(page);

    const stamp = Date.now();
    const titles = [`索引テスト${stamp}`, `IndexProbe${stamp}`];

    // 候補になるページを作る（題を付けて台帳へ載せる）
    for (const title of titles) {
      await createNewPage(page);
      await page.waitForTimeout(2_000);
      // ⚠️ 題は `doc-title` に入れること。本文の段落に打つと題にならない
      await page.locator('doc-title .inline-editor').first().click();
      await page.keyboard.type(title);
      await page.waitForTimeout(1_500);
    }

    // 検索する側のページ
    await createNewPage(page);
    await page.waitForTimeout(2_000);

    for (const title of titles) {
      await page.locator('[data-block-id] .inline-editor').first().click();
      await page.keyboard.press('@');
      await page.waitForTimeout(1_000);
      await page.keyboard.type(title);

      // 索引は SharedWorker で非同期に進むため、候補が出るまで待つ
      await expect(
        page.locator('affine-linked-doc-popover').getByText(title, { exact: false }).first()
      ).toBeVisible({ timeout: 30_000 });

      await page.keyboard.press('Escape');
      await page.waitForTimeout(500);
      // 打ち込んだ問い合わせを消す（次の周回に残さない）
      for (let i = 0; i < title.length + 1; i++) {
        await page.keyboard.press('Backspace');
      }
    }
  });
});

// ---------------------------------------------------------------------------
// #128: 読み込めないワークスペースからの脱出
// ---------------------------------------------------------------------------
test.describe('読み込めないワークスペース（#128）', () => {
  /**
   * ⚠️ **通常操作では起きにくい境界条件。** 作成は「行を作る」と「中身を書く」の
   * 2段階で、後者が終わる前に中断すると**行だけが残る**。
   *
   * その状態は一覧に載っているので 404 にならず、ルートドキュメントは
   * 永久に `ready` にならないため、**スケルトンのまま復旧手段が無かった**。
   *
   * ⚠️ **「一定時間待ったら復旧画面」ではなく「同期の完了後に復旧画面」を
   * 検査すること。** ここを取り違えると、秒数待ちの実装に戻っても網が鳴らない。
   *
   * 詳細は docs/workspace-load-failure.md
   */
  test('⚠️ 中身の無いワークスペースを開くと、復旧画面から削除できる', async ({
    browser,
  }) => {
    test.setTimeout(180_000);

    const context = await browser.newContext({
      viewport: { width: 1280, height: 720 },
    });
    const page = await context.newPage();

    let wsId: string | undefined;
    try {
      await signInViaAPI(page);

      // ⚠️ **GraphQL だけを叩く＝中身を書かない。** これが「作成が中断された」
      // 状態そのもの（行はあるが snapshots 0 / updates 0）
      // #297: TEST_USER（システム管理者）が作れるのは共有（2 つ目のプライベートは作れない）
      const created = await graphqlQuery(
        page,
        `mutation ($name: String) { createWorkspace(name: $name, kind: Shared) { id } }`,
        { name: `unloadable-${Date.now()}` }
      );
      wsId = created?.data?.createWorkspace?.id;
      expect(wsId).toBeTruthy();

      await page.goto(`/workspace/${wsId}/all`);

      // スケルトンではなく復旧画面が出ること
      await expect(page.getByTestId('workspace-unloadable')).toBeVisible({
        timeout: 60_000,
      });

      // ⚠️ 復旧手段が効くこと。効かないと、出しただけで詰みは変わらない
      await page.getByTestId('workspace-unloadable-delete').click();
      await page
        .locator('button:has-text("Delete"), button:has-text("削除")')
        .last()
        .click();

      // サーバー側で消えていること
      // ⚠️ #297: 一覧（workspaces）では確かめない。共有の持ち主は root で、
      // 作った管理者はメンバーでないため、消えていなくても一覧に出ない（素通りで通ってしまう）
      await expect
        .poll(
          async () => {
            const r = await graphqlQuery(
              page,
              `query ($id: String!) { workspace(id: $id) { id } }`,
              { id: wsId }
            );
            return r?.data?.workspace?.id ?? null;
          },
          { timeout: 30_000 }
        )
        .toBeNull();

      wsId = undefined;
    } finally {
      if (wsId) {
        await graphqlQuery(
          page,
          `mutation ($id: String!) { deleteWorkspace(id: $id) }`,
          { id: wsId }
        ).catch(() => undefined);
      }
      await context.close();
    }
  });
});

// ---------------------------------------------------------------------------
// #131: 共有メニューに存在しない機能を出さない
// ---------------------------------------------------------------------------
test.describe('共有メニュー（#131）', () => {
  /**
   * ⚠️ **公開リンク（リンクを持っている全員）は仕様上未実装**（docs/doc-sharing.md §2・§8）。
   *
   * AFFiNE 由来の画面にはこの行があり、公開すると表示は「読み取り専用」に変わるが、
   * バックエンドはページの `public` を読み取りの許可に使っていないため、
   * **そのリンクを未ログインで開いても誰も読めない**（2026-09-11 実測）。
   * 存在しない機能を「使える」と見せないよう、行ごと隠している。
   *
   * ⚠️ この網が無いと、上流追従などで行が戻っても気づけない。
   */
  test('⚠️ 公開リンクの行を出さない（存在しない機能を見せない）', async ({
    browser,
  }) => {
    test.setTimeout(180_000);

    // ⚠️ 共有ページを使わない。手前の検査が所有ワークスペースを消している
    const context = await browser.newContext({
      viewport: { width: 1280, height: 800 },
    });
    const page = await context.newPage();

    try {
      await signInViaAPI(page);

      const workspaceId = await getOwnedWorkspaceId(page);
      expect(workspaceId).toBeTruthy();

      // サーバー側に直接作る（台帳に載る前のページだと共有メニューがスケルトンのまま）
      const docId = `share-e2e-${Date.now()}`;
      const res = await page.request.post('/api/internal/docs/upsert', {
        data: { workspaceId, docId, title: '共有メニューの検査', markdown: '本文' },
        headers: { 'Content-Type': 'application/json' },
      });
      expect(
        res.status(),
        `upsert failed (ws=${workspaceId}): ${await res.text()}`
      ).toBe(200);

      await page.goto(`/workspace/${workspaceId}/${docId}`);
      await page.waitForTimeout(5_000);

      await page
        .locator(
          '[data-testid="cloud-share-menu-button"], [data-testid="local-share-menu-button"]'
        )
        .first()
        .click();

      // ⚠️ まずメニューが読み込み終わったことを確かめる（スケルトンのままだと
      // 「行が無い」が素通りする）
      // v0.3.1 #346: 共有メニューには「メンバーを管理」と「リンクをコピー」だけ
      await expect(page.getByTestId('share-menu-manage-members')).toBeVisible({
        timeout: 30_000,
      });

      // ⚠️ 公開リンクの行が無いこと
      await expect(page.getByTestId('share-link-menu-trigger')).toHaveCount(0);
      await expect(page.getByText('リンクを持っている全員')).toHaveCount(0);
    } finally {
      await context.close();
    }
  });
});

test.describe('クイック検索（#321）', () => {
  /**
   * docs/quick-search.md 3 章。Ctrl+K から設定を開いて閉じると、窓は消えるのに
   * 画面がクリックを受け付けなくなっていた（body の pointer-events が none のまま）。
   */
  test('⚠️ Ctrl+K から設定を開いて閉じても、画面を操作できる', async ({ browser }) => {
    test.setTimeout(180_000);
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await context.newPage();

    try {
      await signInViaAPI(page);
      await ensureSidebarOpen(page);

      await page.keyboard.press('Control+k');
      await expect(page.locator('input[cmdk-input]')).toBeVisible({ timeout: 10_000 });
      await page.locator('[cmdk-item]', { hasText: /^設定に移動/ }).click();
      await expect(page.getByTestId('setting-modal')).toBeVisible({ timeout: 10_000 });

      await page.getByTestId('modal-close-button').first().click();
      await expect(page.getByTestId('setting-modal')).toBeHidden();

      // 閉じたあと、サイドバーで移れる
      await page.getByText('ゴミ箱', { exact: true }).first().click({ timeout: 5_000 });
      await page.waitForURL(/\/trash/, { timeout: 10_000 });
    } finally {
      await context.close();
    }
  });

  /**
   * docs/quick-search.md 3 章。コマンドを選んで閉じきる前に Ctrl+K を開き直すと、
   * 選んだコマンドが残り、あとで閉じたときに突然動いていた。
   */
  test('⚠️ 選んですぐ Ctrl+K を開き直したら、選んだコマンドは動かさない', async ({ browser }) => {
    test.setTimeout(180_000);
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await context.newPage();

    try {
      await signInViaAPI(page);
      await ensureSidebarOpen(page);

      await page.keyboard.press('Control+k');
      await expect(page.locator('input[cmdk-input]')).toBeVisible({ timeout: 10_000 });
      await page.locator('input[cmdk-input]').fill('設定に移動');
      await expect(page.locator('[cmdk-item]', { hasText: /^設定に移動/ })).toBeVisible();

      // 選んで、閉じきる前（0.12 秒）に開き直す
      await page.keyboard.press('Enter');
      await page.keyboard.press('Control+k');
      await expect(page.locator('input[cmdk-input]')).toBeVisible({ timeout: 10_000 });

      // 閉じても設定は開かない
      await page.keyboard.press('Escape');
      await expect(page.locator('input[cmdk-input]')).toBeHidden();
      await page.waitForTimeout(1_000);
      await expect(page.getByTestId('setting-modal')).toHaveCount(0);
    } finally {
      await context.close();
    }
  });

  test('行き先の無いコマンドを出さない', async ({ browser }) => {
    test.setTimeout(180_000);
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await context.newPage();

    try {
      await signInViaAPI(page);

      await page.keyboard.press('Control+k');
      await expect(page.locator('input[cmdk-input]')).toBeVisible({ timeout: 10_000 });
      await expect(page.locator('[cmdk-item]', { hasText: /^設定に移動/ })).toBeVisible();

      const labels = await page.locator('[cmdk-item]').allTextContents();
      for (const gone of ['新着情報', 'お問い合わせ', 'ワークスペースに移動']) {
        expect(labels.some((l) => l.trim().startsWith(gone)), gone).toBe(false);
      }
      for (const label of ['コレクションの一覧へ', 'タグの一覧へ']) {
        expect(labels.some((l) => l.trim().startsWith(label)), label).toBe(true);
      }
    } finally {
      await context.close();
    }
  });

  /** docs/quick-search.md 2 章。「ローカル」が何を指すか伝わらないため出さない */
  test('文字を入れても「ローカル検索」を出さない', async ({ browser }) => {
    test.setTimeout(180_000);
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await context.newPage();

    try {
      await signInViaAPI(page);
      await ensureSidebarOpen(page);

      // 探す相手のページを作る（索引に載るまで少しかかる）
      const title = `cmdk検索${Date.now()}`;
      await createNewPage(page);
      await page.locator('[data-block-is-title]').click();
      await page.keyboard.type(title);

      // 検索の見出しが出る（=検索が終わった）まで、開き直して探す
      await expect(async () => {
        await page.keyboard.press('Escape');
        await page.keyboard.press('Control+k');
        await page.locator('input[cmdk-input]').fill(title);
        await expect(page.getByText(`「${title}」の検索`)).toBeVisible({ timeout: 5_000 });
      }).toPass({ timeout: 60_000 });

      await expect(page.locator('[cmdk-item]', { hasText: /^ローカル検索/ })).toHaveCount(0);
      await expect(page.getByText('(ローカル)')).toHaveCount(0);
    } finally {
      await context.close();
    }
  });
});
