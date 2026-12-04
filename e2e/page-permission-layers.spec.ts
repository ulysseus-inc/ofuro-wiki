import { test, expect, type Page } from '@playwright/test';
import {
  addToShared,
  deleteWorkspaceAsAdmin,
  dismissDevOverlay,
  importSharedWorkspace,
  waitForWorkspaceInitialized,
} from './helpers';

/**
 * v0.3.1 #315・#346: ページの権限を、管理する層と使う層に分けて判定する
 * （docs/permission-matrix.md 0.1・3.1・3.2、docs/doc-sharing.md 7 章）。
 *
 * - 人ごとのアクセス不可で、その人だけ外せる（管理する層は外せない）
 * - 読み取り専用のメンバーは、一般アクセスでは上げない。個別の編集可能でページの中だけ書ける
 * - 管理可能は配れない
 * - 「メンバーを管理」に全員の権限と理由が並ぶ。使う層の共有メニューはリンクのコピーだけ
 *
 * ⚠️ システム管理者を役に使わないこと。判定を素通りするため、塞げていなくても通る。
 */

const API = process.env.API_URL || 'http://localhost:3010';

const MANAGER = {
  email: 'e2e-layer-manager@ofuro-wiki.local',
  password: 'E2eLayerManager123!',
};
const MEMBER = {
  email: 'e2e-layer-member@ofuro-wiki.local',
  password: 'E2eLayerMember123!',
};
const READER = {
  email: 'e2e-layer-reader@ofuro-wiki.local',
  password: 'E2eLayerReader123!',
};

/** sign-in（無ければ sign-up）して認証クッキーを返す */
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

async function gql(cookie: string, query: string, variables?: Record<string, unknown>) {
  const res = await fetch(`${API}/graphql`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookie },
    body: JSON.stringify({ query, variables }),
  });
  return res.json();
}

async function upsertDoc(cookie: string, wsId: string, docId: string, title: string) {
  const res = await fetch(`${API}/api/internal/docs/upsert`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookie },
    body: JSON.stringify({ workspaceId: wsId, docId, title, markdown: '本文' }),
  });
  if (!res.ok) {
    throw new Error(`upsert failed: ${res.status} ${await res.text()}`);
  }
}

async function grant(cookie: string, wsId: string, docId: string, userId: string, role: string) {
  return gql(
    cookie,
    `mutation ($i: GrantDocUserRolesInput!) { grantDocUserRoles(input: $i) }`,
    { i: { workspaceId: wsId, docId, userIds: [userId], role } },
  );
}

async function userId(cookie: string): Promise<string> {
  return (await gql(cookie, `{ currentUser { id } }`)).data.currentUser.id;
}

/** そのページで、その人ができること（画面に渡る可否） */
async function permissionsOf(cookie: string, wsId: string, docId: string) {
  const r = await gql(
    cookie,
    `query ($w: String!, $d: String!) {
      workspace(id: $w) { doc(docId: $d) { permissions { Doc_Read Doc_Update Doc_Trash Doc_Users_Manage } } }
    }`,
    { w: wsId, d: docId },
  );
  return r.data?.workspace?.doc?.permissions ?? null;
}

/** 管理する層・メンバー（編集可能）・メンバー（読み取り専用）が居る共有を作る */
async function setup() {
  const manager = await authCookie(MANAGER.email, MANAGER.password);
  const member = await authCookie(MEMBER.email, MEMBER.password);
  const reader = await authCookie(READER.email, READER.password);

  const wsId = await importSharedWorkspace(API, `e2e-layer-${Date.now()}`);
  await addToShared(API, wsId, manager, 'Admin');
  await addToShared(API, wsId, member, 'Write');
  await addToShared(API, wsId, reader, 'Read');

  return {
    wsId,
    manager,
    member,
    reader,
    memberId: await userId(member),
    readerId: await userId(reader),
    managerId: await userId(manager),
  };
}

async function openAs(page: Page, who: { email: string; password: string }, url: string) {
  const res = await page.request.post('/api/auth/sign-in', {
    data: { email: who.email, password: who.password },
    headers: { 'Content-Type': 'application/json' },
  });
  expect(res.ok()).toBe(true);
  await page.goto(url);
  await dismissDevOverlay(page);
  await waitForWorkspaceInitialized(page);
}

test.describe('ページの権限: 管理する層と使う層（#315・#346）', () => {
  test('人ごとのアクセス不可で、その人だけ外れる。管理者は外れない', async () => {
    const s = await setup();
    try {
      const docId = `layer-exclude-${Date.now()}`;
      await upsertDoc(s.manager, s.wsId, docId, '1 人だけ外すページ');

      expect((await grant(s.manager, s.wsId, docId, s.memberId, 'None')).errors).toBeUndefined();
      expect((await grant(s.manager, s.wsId, docId, s.managerId, 'None')).errors).toBeUndefined();

      // 外した人: 一覧にも単体にも REST にも出ない
      const list = await gql(
        s.member,
        `query ($w: String!) { workspaceDocs(workspaceId: $w) { docId } }`,
        { w: s.wsId },
      );
      expect((list.data?.workspaceDocs ?? []).map((d: any) => d.docId)).not.toContain(docId);
      expect(await permissionsOf(s.member, s.wsId, docId)).toBeNull();
      const rest = await fetch(`${API}/api/workspaces/${s.wsId}/docs/${docId}`, {
        headers: { Cookie: s.member },
      });
      expect(rest.status).toBe(404);

      // 外していない人（読み取り専用）は読める
      expect((await permissionsOf(s.reader, s.wsId, docId))?.Doc_Read).toBe(true);

      // 管理する層は、アクセス不可を付けても外れない
      expect((await permissionsOf(s.manager, s.wsId, docId))?.Doc_Read).toBe(true);
    } finally {
      await deleteWorkspaceAsAdmin(API, s.wsId);
    }
  });

  test('読み取り専用のメンバーは、一般アクセスでは書けず、個別の編集可能でページの中だけ書ける', async () => {
    const s = await setup();
    try {
      const docId = `layer-reader-${Date.now()}`;
      await upsertDoc(s.manager, s.wsId, docId, '1 ページだけ書かせる');

      // 一般アクセス（既定）を編集可能にしても、読み取り専用のメンバーは読むだけ
      const opened = await gql(
        s.manager,
        `mutation ($i: UpdateDocDefaultRoleInput!) { updateDocDefaultRole(input: $i) }`,
        { i: { workspaceId: s.wsId, docId, role: 'Editor' } },
      );
      expect(opened.errors).toBeUndefined();
      expect(await permissionsOf(s.reader, s.wsId, docId)).toMatchObject({
        Doc_Read: true,
        Doc_Update: false,
      });

      // 個別の編集可能: 書ける。ゴミ箱・共有の設定は不可
      expect((await grant(s.manager, s.wsId, docId, s.readerId, 'Editor')).errors).toBeUndefined();
      expect(await permissionsOf(s.reader, s.wsId, docId)).toMatchObject({
        Doc_Update: true,
        Doc_Trash: false,
        Doc_Users_Manage: false,
      });

      // ページの外（ゴミ箱）はサーバーでも断る
      const meta = await gql(
        s.reader,
        `query ($w: String!) { workspaceDocs(workspaceId: $w) { docId revision } }`,
        { w: s.wsId },
      );
      const rev = (meta.data?.workspaceDocs ?? []).find((d: any) => d.docId === docId)?.revision;
      const trashed = await gql(
        s.reader,
        `mutation ($w: String!, $d: String!, $t: Boolean!, $r: String!) {
          setDocTrash(workspaceId: $w, docId: $d, trash: $t, baseRevision: $r) { __typename }
        }`,
        { w: s.wsId, d: docId, t: true, r: String(rev ?? '0') },
      );
      expect(trashed.errors?.length ?? 0).toBeGreaterThan(0);
    } finally {
      await deleteWorkspaceAsAdmin(API, s.wsId);
    }
  });

  test('管理可能は配れない。一覧は管理する層にだけ返る', async () => {
    const s = await setup();
    try {
      const docId = `layer-manager-${Date.now()}`;
      await upsertDoc(s.manager, s.wsId, docId, '管理可能は配れない');

      const res = await grant(s.manager, s.wsId, docId, s.memberId, 'Manager');
      expect(res.errors?.length ?? 0).toBeGreaterThan(0);

      const listOf = async (cookie: string) =>
        (
          await gql(
            cookie,
            `query ($w: String!, $d: String!) {
              workspace(id: $w) { doc(docId: $d) { pageAccessList { role reason user { email } } } }
            }`,
            { w: s.wsId, d: docId },
          )
        ).data?.workspace?.doc?.pageAccessList;

      const rows = await listOf(s.manager);
      const byEmail = new Map((rows ?? []).map((r: any) => [r.user.email, r]));
      expect(byEmail.get(MANAGER.email)).toMatchObject({ role: 'Owner', reason: 'Admin' });
      expect(byEmail.get(MEMBER.email)).toMatchObject({ role: 'Editor', reason: 'General' });
      expect(byEmail.get(READER.email)).toMatchObject({ role: 'Reader', reason: 'General' });

      // 使う層には返らない（誰が開けるかは運用の情報）
      expect(await listOf(s.member)).toEqual([]);
    } finally {
      await deleteWorkspaceAsAdmin(API, s.wsId);
    }
  });

  test('#312: コメントもページの権限で絞られる', async () => {
    const s = await setup();
    try {
      const docId = `layer-comment-${Date.now()}`;
      await upsertDoc(s.manager, s.wsId, docId, 'コメントも隠す');

      const created = await gql(
        s.manager,
        `mutation ($i: CommentCreateInput!) { createComment(input: $i) { id } }`,
        { i: { workspaceId: s.wsId, docId, docMode: 'page', docTitle: '', content: { text: '機密の指摘' } } },
      );
      expect(created.errors).toBeUndefined();

      const commentsOf = async (cookie: string) =>
        (
          await gql(
            cookie,
            `query ($w: String!, $d: String!) { workspace(id: $w) { comments(docId: $d) { totalCount } } }`,
            { w: s.wsId, d: docId },
          )
        ).data?.workspace?.comments?.totalCount;

      // 外す前は読める
      expect(await commentsOf(s.member)).toBe(1);

      // 外すと、コメントも件数ごと見えない
      expect((await grant(s.manager, s.wsId, docId, s.memberId, 'None')).errors).toBeUndefined();
      expect(await commentsOf(s.member)).toBe(0);

      // 読み取り専用（ページの権限が読むだけ）は、読めるが書けない
      expect(await commentsOf(s.reader)).toBe(1);
      const byReader = await gql(
        s.reader,
        `mutation ($i: CommentCreateInput!) { createComment(input: $i) { id } }`,
        { i: { workspaceId: s.wsId, docId, docMode: 'page', docTitle: '', content: { text: 'x' } } },
      );
      expect(byReader.errors?.length ?? 0).toBeGreaterThan(0);
    } finally {
      await deleteWorkspaceAsAdmin(API, s.wsId);
    }
  });

  test('画面: メンバーを管理に全員と理由が並び、そこから 1 人だけ外せる', async ({ page }) => {
    test.setTimeout(180_000);
    const s = await setup();
    try {
      const docId = `layer-ui-${Date.now()}`;
      await upsertDoc(s.manager, s.wsId, docId, '画面で 1 人だけ外す');
      // その他のワークスペースメンバーを編集可能にしておく（読み取り専用のメンバーが抑えられる形）
      const opened = await gql(
        s.manager,
        `mutation ($i: UpdateDocDefaultRoleInput!) { updateDocDefaultRole(input: $i) }`,
        { i: { workspaceId: s.wsId, docId, role: 'Editor' } },
      );
      expect(opened.errors).toBeUndefined();

      await openAs(page, MANAGER, `/workspace/${s.wsId}/${docId}`);
      await page.locator('[data-testid="cloud-share-menu-button"]').first().click();
      await page.getByTestId('share-menu-manage-members').click({ timeout: 30_000 });

      const list = page.getByTestId('page-access-list');
      await expect(list).toBeVisible({ timeout: 15_000 });
      await expect(page.getByText('その他のワークスペースメンバー')).toBeVisible();
      await expect(page.getByText('ワークスペースのメンバー', { exact: true })).toHaveCount(0);
      await expect(list.getByText('管理者のため開ける').first()).toBeVisible();
      await expect(list.getByText('協力者')).toHaveCount(0);

      // メンバーの行から「アクセス不可」を選ぶ
      const memberRow = page.getByTestId('page-access-row').filter({ hasText: MEMBER.email });
      await expect(memberRow).toContainText('編集可能（その他と同じ）');
      await memberRow.getByTestId('page-access-label').click();
      await page.getByRole('menuitem', { name: 'アクセス不可' }).click();

      await expect(memberRow).toContainText('アクセス不可（個別）', { timeout: 15_000 });
      // メンバー（読み取り専用）は、その他が編集可能でも読み取り専用に抑えられる（理由を分けて出す）
      const readerRow = page.getByTestId('page-access-row').filter({ hasText: READER.email });
      await expect(readerRow).toContainText('読み取り専用（メンバー（読み取り専用））');
      expect(await permissionsOf(s.member, s.wsId, docId)).toBeNull();
    } finally {
      await deleteWorkspaceAsAdmin(API, s.wsId);
    }
  });

  test('画面: 使う層の共有メニューは、リンクのコピーだけ', async ({ page }) => {
    test.setTimeout(180_000);
    const s = await setup();
    try {
      const docId = `layer-ui-member-${Date.now()}`;
      await upsertDoc(s.manager, s.wsId, docId, '使う層の共有メニュー');

      await openAs(page, MEMBER, `/workspace/${s.wsId}/${docId}`);
      await page.locator('[data-testid="cloud-share-menu-button"]').first().click();

      await expect(page.getByTestId('share-menu-copy-link-button')).toBeVisible({ timeout: 30_000 });
      await expect(page.getByTestId('share-menu-manage-members')).toHaveCount(0);
      await expect(page.getByPlaceholder('名前やメールアドレスで探す')).toHaveCount(0);
    } finally {
      await deleteWorkspaceAsAdmin(API, s.wsId);
    }
  });

  test('画面: 個別の編集可能を付けた読み取り専用のメンバーは、本文を書ける（同期で届く）', async ({
    page,
  }) => {
    test.setTimeout(180_000);
    const s = await setup();
    try {
      const docId = `layer-ui-reader-${Date.now()}`;
      await upsertDoc(s.manager, s.wsId, docId, '読み取り専用のメンバーが書く');
      expect((await grant(s.manager, s.wsId, docId, s.readerId, 'Editor')).errors).toBeUndefined();

      await openAs(page, READER, `/workspace/${s.wsId}/${docId}`);
      // ページを作れない確認は、利用者が作ろうとしたときだけ出る。開いただけでは出ない（PR #351 のレビュー）
      await page.waitForTimeout(3_000);
      await expect(page.getByTestId('page-only-notice')).toHaveCount(0);
      await expect(page.getByText('ページ単位の編集権限では、この操作は行えません。')).toHaveCount(0);
      const word = `readerwrote${Date.now()}`;
      await page.locator('.affine-note-block-container').first().click({ timeout: 30_000 });
      await page.keyboard.press('End');
      await page.keyboard.type(` ${word}`, { delay: 30 });

      // サーバーに届いたかを、別の人（管理者）として読んで確かめる
      await expect
        .poll(
          async () => {
            const res = await fetch(`${API}/api/internal/docs/get-markdown`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', Cookie: s.manager },
              body: JSON.stringify({ workspaceId: s.wsId, docId }),
            });
            return JSON.stringify(await res.json());
          },
          { timeout: 30_000 },
        )
        .toContain(word);
    } finally {
      await deleteWorkspaceAsAdmin(API, s.wsId);
    }
  });

  test('#314 画面: 開いていたページの権限を外されると、再読み込みで「見つからない」になる（空のページにならない）', async ({
    page,
  }) => {
    test.setTimeout(180_000);
    const s = await setup();
    try {
      const docId = `layer-revoke-${Date.now()}`;
      const word = `revokebody${Date.now()}`;
      await upsertDoc(s.manager, s.wsId, docId, word);

      await openAs(page, MEMBER, `/workspace/${s.wsId}/${docId}`);
      await expect(page.getByText(word).first()).toBeVisible({ timeout: 30_000 });

      expect((await grant(s.manager, s.wsId, docId, s.memberId, 'None')).errors).toBeUndefined();

      // ⚠️ 同期の読み込みは空のページを返す（#314）。画面は一覧に無いページを開かないので、
      // 空の編集画面ではなく「見つからない」になるはず
      await page.reload();
      await dismissDevOverlay(page);
      await expect(page.getByText(/アクセス権がない、または該当するコンテンツが見つかりません/).first()).toBeVisible({
        timeout: 30_000,
      });
      await expect(page.getByText(word)).toHaveCount(0);
      await expect(page.locator('.affine-note-block-container')).toHaveCount(0);
    } finally {
      await deleteWorkspaceAsAdmin(API, s.wsId);
    }
  });

  test('画面: 読み取り専用のメンバーが新しいページを作ろうとすると、モーダルで止まる', async ({
    page,
  }) => {
    test.setTimeout(180_000);
    const s = await setup();
    try {
      const docId = `layer-ui-create-${Date.now()}`;
      await upsertDoc(s.manager, s.wsId, docId, '新しいページは作れない');
      expect((await grant(s.manager, s.wsId, docId, s.readerId, 'Editor')).errors).toBeUndefined();

      await openAs(page, READER, `/workspace/${s.wsId}/${docId}`);
      const before = page.url();
      await page
        .locator('[data-testid="sidebar-new-page-button"], [data-testid="sidebar-new-page-with-ask-button"]')
        .first()
        .click();

      // 黙って何も起きない、にしない（docs/permission-matrix.md 3.2）
      await expect(page.getByText('ページ単位の編集権限では、この操作は行えません。')).toBeVisible({
        timeout: 15_000,
      });
      await page.getByTestId('confirm-modal-confirm').click();
      expect(page.url()).toBe(before);
    } finally {
      await deleteWorkspaceAsAdmin(API, s.wsId);
    }
  });
});
