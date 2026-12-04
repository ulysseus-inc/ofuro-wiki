import { BadRequestException } from '@nestjs/common';
import {
  BlobService,
  sha256base64url as keyOf,
} from '../../../src/modules/blob/blob.service';

/**
 * #313: 削除の印が付いた画像を、別の中身で上書きさせない（docs/permission-matrix.md 2.2）。
 *
 * 印を付けるだけの削除はメンバーにも許す。そのあと同じキーで別の中身を上げると、
 * 貼ってある全ページの画像が差し替わり、元に戻せない（＝完全な削除と同じ結果）。
 * まだ無いキーを別の中身で先取りされても同じ結果になる。キーが中身のハッシュでなければ断る。
 */
const WS = 'ws-1';

const ORIGINAL = Buffer.from('元の画像');
const KEY = keyOf(ORIGINAL);

function make(existing: { deleted: boolean } | null) {
  const prisma = {
    blob: {
      findUnique: jest
        .fn()
        .mockResolvedValue(existing ? { key: KEY, ...existing } : null),
      upsert: jest.fn().mockResolvedValue({}),
    },
  };
  const storage = { put: jest.fn().mockResolvedValue('path') };
  return {
    service: new BlobService(prisma as never, storage as never),
    prisma,
    storage,
  };
}

describe('削除の印が付いた画像の上書き（#313）', () => {
  it('【重要】別の中身では上書きしない（元の画像が残る）', async () => {
    const { service, storage, prisma } = make({ deleted: true });

    await expect(
      service.setClientBlob(
        WS,
        Buffer.from('差し替えた画像'),
        'image/png',
        KEY,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(storage.put).not.toHaveBeenCalled();
    expect(prisma.blob.upsert).not.toHaveBeenCalled();
  });

  it('同じ画像を貼り直したら、戻す', async () => {
    const { service, prisma } = make({ deleted: true });

    await expect(
      service.setClientBlob(WS, ORIGINAL, 'image/png', KEY),
    ).resolves.toBe(KEY);
    expect(prisma.blob.upsert).toHaveBeenCalled();
  });

  it('【重要】まだ無いキーも、中身のハッシュでなければ断る（先取りさせない）', async () => {
    const { service, storage } = make(null);

    await expect(
      service.setClientBlob(WS, Buffer.from('偽の画像'), 'image/png', KEY),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(storage.put).not.toHaveBeenCalled();
  });

  it('中身のハッシュのキーは受け付ける・キーが無ければサーバーで作る', async () => {
    const { service, storage } = make(null);
    const data = Buffer.from('新しい画像');

    await expect(
      service.setClientBlob(WS, data, 'image/png', keyOf(data)),
    ).resolves.toBe(keyOf(data));
    await expect(service.setClientBlob(WS, data, 'image/png')).resolves.toBe(
      keyOf(data),
    );
    expect(storage.put).toHaveBeenCalledTimes(2);
  });

  it('【重要】取り込み（setBlob）は照合しない。古いキーが 1 つ合わなくても止めない', async () => {
    const { service, storage } = make(null);

    await expect(
      service.setBlob(WS, Buffer.from('古い版の画像'), 'image/png', 'old-key'),
    ).resolves.toBe('old-key');
    expect(storage.put).toHaveBeenCalled();
  });

  it('既にある画像（印なし）は、古い形式のキーでも断らず、何も書き換えない', async () => {
    const { service, storage, prisma } = make({ deleted: false });

    await expect(
      service.setClientBlob(WS, Buffer.from('送り直し'), 'image/png', KEY),
    ).resolves.toBe(KEY);
    expect(storage.put).not.toHaveBeenCalled();
    expect(prisma.blob.upsert).not.toHaveBeenCalled();
  });
});
