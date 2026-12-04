import { ForbiddenException } from '@nestjs/common';
import { CommentService } from '../../../src/modules/comment/comment.service';
import type { DocAction } from '../../../src/modules/permission/doc-role';

/**
 * #312: ⚠️ **コメントは、ページの権限で決める**（docs/doc-permission.md 6.1・permission-matrix.md 2.2）。
 *
 * v0.3.0 までは、ワークスペースのメンバーなら、絞ったページのコメントも読めた。
 * 「権限の無いページは存在ごと見せない」という製品の約束が、コメントの経路で破れていた。
 *
 * | 利用者 | このページでできること |
 * |---|---|
 * | editor  | 読む・書く・解決（編集可能） |
 * | reader  | 読むだけ（読み取り専用） |
 * | blocked | 何もできない（アクセス不可） |
 * | manager | すべて（管理する層） |
 */
const WS = 'ws-1';
const DOC = 'doc-1';

const ALLOWED: Record<string, DocAction[]> = {
  editor: ['Doc_Read', 'Doc_Comments_Read', 'Doc_Comments_Create', 'Doc_Comments_Resolve'],
  reader: ['Doc_Read', 'Doc_Comments_Read'],
  blocked: [],
  manager: [
    'Doc_Read',
    'Doc_Comments_Read',
    'Doc_Comments_Create',
    'Doc_Comments_Resolve',
    'Doc_Comments_Delete',
  ],
};

/** blocked が書いたコメント（権限を外される前に書いた） */
const COMMENT = { id: 'c-1', workspaceId: WS, docId: DOC, userId: 'blocked' };
const REPLY = { id: 'r-1', userId: 'blocked', comment: { workspaceId: WS, docId: DOC } };

function make() {
  const prisma = {
    comment: {
      count: jest.fn().mockResolvedValue(1),
      findMany: jest.fn().mockResolvedValue([]),
      findUnique: jest.fn().mockResolvedValue(COMMENT),
      create: jest.fn().mockResolvedValue({
        id: 'c-2',
        content: {},
        resolved: false,
        createdAt: new Date(),
        updatedAt: new Date(),
        user: { id: 'editor', name: 'E', avatarUrl: null },
        replies: [],
      }),
      update: jest.fn().mockResolvedValue({}),
      delete: jest.fn().mockResolvedValue({}),
    },
    reply: {
      findUnique: jest.fn().mockResolvedValue(REPLY),
      create: jest.fn().mockResolvedValue({
        id: 'r-2',
        commentId: 'c-1',
        content: {},
        createdAt: new Date(),
        updatedAt: new Date(),
        user: { id: 'editor', name: 'E', avatarUrl: null },
      }),
      update: jest.fn().mockResolvedValue({}),
      delete: jest.fn().mockResolvedValue({}),
    },
  };
  const permission = {
    can: jest.fn(async (_ws: string, _doc: string, userId: string, action: DocAction) =>
      (ALLOWED[userId] ?? []).includes(action),
    ),
    canRead: jest.fn(async (_ws: string, _doc: string, userId: string) =>
      (ALLOWED[userId] ?? []).includes('Doc_Read'),
    ),
    getWorkspaceRole: jest.fn().mockResolvedValue('member'),
  };
  return { service: new CommentService(prisma as any, permission as any), prisma };
}

describe('コメントはページの権限で決める（#312）', () => {
  it('【重要】読めないページのコメントは一覧に出ない（存在も伝えない）', async () => {
    const { service, prisma } = make();

    const list = await service.listComments(WS, DOC, undefined, 'blocked');
    const changes = await service.listCommentChanges(WS, DOC, { first: 10 }, 'blocked');

    expect(list.totalCount).toBe(0);
    expect(list.edges).toEqual([]);
    expect(changes.totalCount).toBe(0);
    expect(prisma.comment.findMany).not.toHaveBeenCalled();
  });

  it('読めるページのコメントは一覧に出る', async () => {
    const { service, prisma } = make();

    await service.listComments(WS, DOC, undefined, 'reader');

    expect(prisma.comment.findMany).toHaveBeenCalled();
  });

  it('読み取り専用のページには、コメント・返信を書けない', async () => {
    const { service } = make();

    await expect(
      service.createComment('reader', { workspaceId: WS, docId: DOC, content: {} } as any),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(
      service.createReply('reader', { commentId: 'c-1', content: {} } as any),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('編集可能のページには書ける', async () => {
    const { service } = make();

    await expect(
      service.createComment('editor', { workspaceId: WS, docId: DOC, content: {} } as any),
    ).resolves.toBeDefined();
  });

  it('解決は編集可能以上', async () => {
    const { service } = make();

    await expect(
      service.resolveComment('reader', { id: 'c-1', resolved: true } as any),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(
      service.resolveComment('editor', { id: 'c-1', resolved: true } as any),
    ).resolves.toBe(true);
  });

  it('他人のコメント・返信を消せるのは管理する層だけ', async () => {
    const { service } = make();

    await expect(service.deleteComment('editor', 'c-1')).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    await expect(service.deleteReply('editor', 'r-1')).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    await expect(service.deleteComment('manager', 'c-1')).resolves.toBe(true);
  });

  it('【重要】外された人は、自分が前に書いたコメントも直せない・消せない', async () => {
    const { service } = make();

    await expect(
      service.updateComment('blocked', { id: 'c-1', content: {} } as any),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(service.deleteComment('blocked', 'c-1')).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    await expect(
      service.updateReply('blocked', { id: 'r-1', content: {} } as any),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(service.deleteReply('blocked', 'r-1')).rejects.toBeInstanceOf(
      ForbiddenException,
    );
  });
});
