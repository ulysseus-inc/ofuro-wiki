import { SyncGateway } from '../../../src/modules/sync/sync.gateway';
import { SyncService } from '../../../src/modules/sync/sync.service';

/**
 * #314: 同期の読み込みで、ページの「権限が無い」と「存在しない」を見分けさせない
 * （docs/doc-permission.md 6.1・permission-matrix.md 3）。
 *
 * v0.3.0 までは、権限が無いと ACCESS_DENIED、存在しないと空の ok が返り、
 * ID を試せばページがあるかどうかが分かった。GraphQL・REST はどちらも「無い」と同じ。
 */
const WS = 'ws-1';
const USER = 'user-1';
const HIDDEN = 'hidden-doc';
const MISSING = 'missing-doc';
const CLIENT = 'client-1';

function make() {
  // どのページにも保存済みのデータは無い（存在しないページと同じ）
  const prisma: any = {
    user: { findUnique: jest.fn().mockResolvedValue({ isAdmin: false }) },
    workspaceMember: {
      findUnique: jest
        .fn()
        .mockResolvedValue({ role: 'member', status: 'accepted' }),
    },
    docSnapshot: { findUnique: jest.fn().mockResolvedValue(null) },
    docUpdate: { findMany: jest.fn().mockResolvedValue([]) },
  };
  const permission: any = {
    onInvalidate: jest.fn(),
    can: jest.fn((_ws: string, docId: string) =>
      Promise.resolve(docId !== HIDDEN),
    ),
  };
  const discoveryRevision: any = { onChanged: jest.fn() };
  const awareness: any = { join: jest.fn() };
  const docViews: any = { record: jest.fn().mockResolvedValue(undefined) };

  const syncService = new SyncService(prisma, {} as never, {} as never);
  const gateway = new SyncGateway(
    syncService,
    awareness,
    {} as never,
    {} as never,
    discoveryRevision,
    prisma,
    permission,
    {} as never,
    {} as never,
    {} as never,
    docViews,
    {} as never,
  );
  (gateway as any).connections.set(CLIENT, {
    userId: USER,
    awarenessDocs: new Set<string>(),
  });

  const client: any = { id: CLIENT, join: jest.fn() };
  return { gateway, client, prisma, awareness, docViews };
}

const load = (docId: string, stateVector?: string) => ({
  spaceType: 'workspace',
  spaceId: WS,
  docId,
  stateVector,
});

/** 時刻は呼ぶたびに変わるので比べない */
const withoutTime = (res: any) => {
  if (!res.data) {
    return res;
  }
  const data = { ...res.data };
  delete data.timestamp;
  return { data };
};

describe('同期の読み込みでページの存在を伝えない（#314）', () => {
  it('【重要】権限の無いページは、存在しないページと同じ応答になる', async () => {
    const { gateway, client } = make();

    const hidden = await gateway.handleLoadDoc(client, load(HIDDEN));
    const missing = await gateway.handleLoadDoc(client, load(MISSING));

    expect('error' in hidden).toBe(false);
    expect(withoutTime(hidden)).toEqual(withoutTime(missing));
  });

  it('state vector 付きでも同じ応答になる', async () => {
    const { gateway, client } = make();
    const sv = Buffer.from([0]).toString('base64');

    const hidden = await gateway.handleLoadDoc(client, load(HIDDEN, sv));
    const missing = await gateway.handleLoadDoc(client, load(MISSING, sv));

    expect(withoutTime(hidden)).toEqual(withoutTime(missing));
  });

  it('【重要】保存データがあっても、権限が無ければ存在しないページと同じ応答になる', async () => {
    const { gateway, client, prisma } = make();
    const { Doc, encodeStateAsUpdate } = await import('yjs');
    const doc = new Doc();
    doc.getText('t').insert(0, '秘密の本文');
    prisma.docSnapshot.findUnique.mockImplementation(
      ({ where }: { where: { workspaceId_docId: { docId: string } } }) =>
        Promise.resolve(
          where.workspaceId_docId.docId === HIDDEN
            ? { blob: Buffer.from(encodeStateAsUpdate(doc)) }
            : null,
        ),
    );

    const hidden = await gateway.handleLoadDoc(client, load(HIDDEN));
    const missing = await gateway.handleLoadDoc(client, load(MISSING));

    expect(withoutTime(hidden)).toEqual(withoutTime(missing));
  });

  it('【重要】権限の無いページは、本文を引かない', async () => {
    const { gateway, client, prisma } = make();

    await gateway.handleLoadDoc(client, load(HIDDEN));

    expect(prisma.docSnapshot.findUnique).not.toHaveBeenCalled();
    expect(prisma.docUpdate.findMany).not.toHaveBeenCalled();
  });

  it('awareness への参加も、存在しないページと同じ応答で、部屋には入れない', async () => {
    const { gateway, client, awareness, docViews } = make();

    const hidden = await gateway.handleJoinAwareness(client, load(HIDDEN));
    const missing = await gateway.handleJoinAwareness(client, load(MISSING));

    expect(hidden).toEqual(missing);
    expect(client.join).toHaveBeenCalledTimes(1);
    expect(awareness.join).toHaveBeenCalledTimes(1);
    // 開いた記録も、読めるページの 1 回だけ
    expect(docViews.record).toHaveBeenCalledTimes(1);
  });
});
