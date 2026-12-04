import { PermissionService } from '../../../src/modules/permission/permission.service';
import { AccessReason } from '../../../src/modules/permission/doc-role';
import type { PrismaService } from '../../../src/prisma.service';

/**
 * v0.3.1 #346 C: 「メンバーを管理」の一覧（docs/doc-sharing.md 7 章）。
 *
 * ワークスペースの全員について、このページの実効ロールと理由を返す。
 * ⚠️ 1 人ずつの判定（`can`）と同じ結果であること。食い違うと、画面では
 * 開けると出ているのに開けない人が生まれる。
 */
const WS = 'ws-1';
const DOC = 'doc-1';

interface Member {
  id: string;
  role: string;
  isAdmin?: boolean;
}

function make(opts: {
  members: Member[];
  perms?: Record<string, string>;
  defaultRole?: string | null;
  kind?: 'shared' | 'private';
}) {
  const { members, perms = {}, defaultRole = null, kind = 'shared' } = opts;
  const prisma = {
    workspaceMember: {
      findMany: jest.fn().mockResolvedValue(
        members.map((m) => ({
          userId: m.id,
          role: m.role,
          user: { isAdmin: m.isAdmin === true },
        })),
      ),
      findUnique: jest.fn().mockImplementation(({ where }) => {
        const m = members.find((x) => x.id === where.workspaceId_userId.userId);
        return Promise.resolve(m ? { role: m.role } : null);
      }),
    },
    user: {
      findUnique: jest.fn().mockImplementation(({ where }) => {
        const m = members.find((x) => x.id === where.id);
        return Promise.resolve({ isAdmin: m?.isAdmin === true });
      }),
    },
    workspace: { findUnique: jest.fn().mockResolvedValue({ kind }) },
    docPermission: {
      findMany: jest
        .fn()
        .mockResolvedValue(
          Object.entries(perms).map(([userId, role]) => ({ userId, role })),
        ),
      findUnique: jest.fn().mockImplementation(({ where }) => {
        const role = perms[where.workspaceId_docId_userId.userId];
        return Promise.resolve(role ? { role } : null);
      }),
    },
    docMeta: {
      findUnique: jest
        .fn()
        .mockResolvedValue(defaultRole ? { defaultRole } : null),
    },
  };
  return new PermissionService(prisma as unknown as PrismaService);
}

const byUser = (rows: { userId: string }[]) =>
  Object.fromEntries(rows.map((r) => [r.userId, r]));

describe('ページを開ける人の一覧 (#346)', () => {
  it('管理する層は「管理者」、ほかは一般アクセスか個別', async () => {
    const service = make({
      members: [
        { id: 'root', role: 'owner' },
        { id: 'wsadmin', role: 'admin' },
        { id: 'c', role: 'member' },
        { id: 'a', role: 'member' },
      ],
      perms: { a: 'None' },
      defaultRole: 'Editor',
    });

    const rows = byUser(await service.listPageAccess(WS, DOC));

    expect(rows.root).toMatchObject({
      role: 'Owner',
      reason: AccessReason.Admin,
    });
    expect(rows.wsadmin).toMatchObject({
      role: 'Owner',
      reason: AccessReason.Admin,
    });
    expect(rows.c).toMatchObject({
      role: 'Editor',
      reason: AccessReason.General,
    });
    expect(rows.a).toMatchObject({
      role: 'None',
      reason: AccessReason.Individual,
    });
  });

  it('共有のシステム管理者は、メンバーでも管理者として出る', async () => {
    const service = make({
      members: [{ id: 's', role: 'member', isAdmin: true }],
      perms: { s: 'None' },
    });

    const rows = byUser(await service.listPageAccess(WS, DOC));

    expect(rows.s).toMatchObject({ role: 'Owner', reason: AccessReason.Admin });
  });

  it('reader は一般アクセスの編集可能でも読み取り専用と出る', async () => {
    const service = make({
      members: [{ id: 'r', role: 'reader' }],
      defaultRole: 'Editor',
    });

    const rows = byUser(await service.listPageAccess(WS, DOC));

    // 「その他と同じ」と出すと事実と違う（その他は編集可能）。抑えられた理由を分ける
    expect(rows.r).toMatchObject({
      role: 'Reader',
      reason: AccessReason.ReaderLimit,
    });
  });

  it('reader でも、その他がアクセス不可ならその他と同じ', async () => {
    const service = make({
      members: [{ id: 'r', role: 'reader' }],
      defaultRole: 'None',
    });

    const rows = byUser(await service.listPageAccess(WS, DOC));

    expect(rows.r).toMatchObject({ role: 'None', reason: AccessReason.General });
  });

  it('既に付いた管理可能は、編集可能（個別）と出る', async () => {
    const service = make({
      members: [{ id: 'm', role: 'member' }],
      perms: { m: 'Manager' },
    });

    const rows = byUser(await service.listPageAccess(WS, DOC));

    expect(rows.m).toMatchObject({
      role: 'Editor',
      reason: AccessReason.Individual,
    });
  });

  it('設定が無ければワークスペースの役割（一般アクセス扱い）', async () => {
    const service = make({
      members: [
        { id: 'm', role: 'member' },
        { id: 'r', role: 'reader' },
      ],
    });

    const rows = byUser(await service.listPageAccess(WS, DOC));

    expect(rows.m).toMatchObject({
      role: 'Editor',
      reason: AccessReason.General,
    });
    expect(rows.r).toMatchObject({
      role: 'Reader',
      reason: AccessReason.General,
    });
  });

  it('【重要】一覧の結果は、1 人ずつの判定と一致する', async () => {
    const members: Member[] = [
      { id: 'root', role: 'owner' },
      { id: 'm1', role: 'member' },
      { id: 'm2', role: 'member' },
      { id: 'r1', role: 'reader' },
      { id: 'r2', role: 'reader' },
      { id: 's', role: 'reader', isAdmin: true },
    ];
    const perms = { m1: 'None', r1: 'Editor', m2: 'Manager' };
    const service = make({ members, perms, defaultRole: 'Editor' });

    const rows = await service.listPageAccess(WS, DOC);

    for (const row of rows) {
      expect({
        userId: row.userId,
        role: await service.getDocRole(WS, DOC, row.userId),
      }).toEqual({ userId: row.userId, role: row.role });
    }
    expect(rows).toHaveLength(members.length);
  });
});
