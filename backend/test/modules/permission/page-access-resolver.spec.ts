import { DocTypeResolver } from '../../../src/modules/permission/doc-type.resolver';
import { AccessReason } from '../../../src/modules/permission/doc-role';

/**
 * v0.3.1 #346 C: 「メンバーを管理」の一覧を返す項目（docs/doc-sharing.md 7 章）。
 *
 * ⚠️ 誰がページを開けるかは運用の情報。共有の設定を変えられる人
 * （`Doc_Users_Manage`・管理する層）だけに返す。
 */
describe('pageAccessList (#346)', () => {
  const DOC = { id: 'doc-1', workspaceId: 'ws-1' } as any;
  const ME = { id: 'me' };

  const make = (canManage: boolean) => {
    const permission = {
      can: jest.fn().mockResolvedValue(canManage),
      listPageAccess: jest.fn().mockResolvedValue([
        { userId: 'a', role: 'None', reason: AccessReason.Individual },
        { userId: 'b', role: 'Editor', reason: AccessReason.General },
      ]),
    };
    const docService = {
      findUsers: jest.fn().mockResolvedValue([
        { id: 'a', name: 'A', email: 'a@example.com', avatarUrl: null },
        { id: 'b', name: 'B', email: 'b@example.com', avatarUrl: null },
      ]),
    };
    const resolver = new DocTypeResolver(permission as any, docService as any);
    return { resolver, permission };
  };

  it('共有の設定を変えられる人には、全員の権限と理由を返す', async () => {
    const { resolver, permission } = make(true);

    const rows = await resolver.pageAccessList(DOC, ME);

    expect(permission.can).toHaveBeenCalledWith(
      'ws-1',
      'doc-1',
      'me',
      'Doc_Users_Manage',
    );
    expect(rows).toEqual([
      {
        role: 'None',
        reason: AccessReason.Individual,
        user: {
          id: 'a',
          name: 'A',
          email: 'a@example.com',
          avatarUrl: undefined,
        },
      },
      {
        role: 'Editor',
        reason: AccessReason.General,
        user: {
          id: 'b',
          name: 'B',
          email: 'b@example.com',
          avatarUrl: undefined,
        },
      },
    ]);
  });

  it('【重要】変えられない人には空を返す（例外で親を巻き込まない）', async () => {
    const { resolver, permission } = make(false);

    expect(await resolver.pageAccessList(DOC, ME)).toEqual([]);
    expect(permission.listPageAccess).not.toHaveBeenCalled();
  });
});
