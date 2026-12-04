// jest は .mjs を読めないため差し替える（test/scripts/graphql-enums.spec.ts と同じ）
jest.mock('graphql-upload/GraphQLUpload.mjs', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { GraphQLScalarType } = require('graphql');
  return {
    __esModule: true,
    default: new GraphQLScalarType({ name: 'Upload' }),
  };
});

import { ForbiddenException } from '@nestjs/common';
import { BlobResolver } from '../../../src/modules/blob/blob.resolver';
import {
  WORKSPACE_ROLE_KEY,
  type WorkspaceRoleRequirement,
} from '../../../src/common/decorators/workspace-role.decorator';

/**
 * #313: 画像の完全な削除は、ワークスペース管理者以上（docs/permission-matrix.md 2.2）。
 *
 * データが消えて戻せないため、画面で隠すだけでなくサーバーで断る。
 * 印を付けるだけの削除（戻せる）はメンバーのまま。
 */
const WS = '11111111-1111-4111-8111-111111111111';
const KEY = 'blob-key';

function make(role: string | null) {
  const blobService = {
    deleteBlob: jest.fn().mockResolvedValue(true),
    deleteBlobPermanently: jest.fn().mockResolvedValue(true),
    releaseDeletedBlobs: jest.fn().mockResolvedValue(true),
  };
  // 実効の役割（共有のシステム管理者は owner で返る）
  const workspaceService = {
    effectiveRole: jest.fn().mockResolvedValue(role),
  };
  const resolver = new BlobResolver(
    blobService as never,
    workspaceService as never,
  );
  return { resolver, blobService };
}

const requirementOf = (name: keyof BlobResolver) =>
  Reflect.getMetadata(
    WORKSPACE_ROLE_KEY,
    BlobResolver.prototype[name],
  ) as WorkspaceRoleRequirement;

describe('画像の完全な削除はワークスペース管理者以上（#313）', () => {
  it('【重要】メンバーは完全に削除できない（消さない）', async () => {
    const { resolver, blobService } = make('member');

    await expect(
      resolver.deleteBlob({ id: 'u' }, WS, KEY, true),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(blobService.deleteBlobPermanently).not.toHaveBeenCalled();
  });

  it('メンバーも、印を付けるだけの削除はできる', async () => {
    const { resolver, blobService } = make('member');

    await expect(resolver.deleteBlob({ id: 'u' }, WS, KEY)).resolves.toBe(true);
    expect(blobService.deleteBlob).toHaveBeenCalledWith(WS, KEY);
  });

  it('役割が無い（null）なら完全に削除できない', async () => {
    const { resolver, blobService } = make(null);

    await expect(
      resolver.deleteBlob({ id: 'u' }, WS, KEY, true),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(blobService.deleteBlobPermanently).not.toHaveBeenCalled();
  });

  it.each(['admin', 'owner'])('%s は完全に削除できる', async (role) => {
    const { resolver, blobService } = make(role);

    await expect(resolver.deleteBlob({ id: 'u' }, WS, KEY, true)).resolves.toBe(
      true,
    );
    expect(blobService.deleteBlobPermanently).toHaveBeenCalledWith(WS, KEY);
  });

  it('【重要】削除済みの一括解放は、ワークスペース管理者以上', () => {
    expect(requirementOf('releaseDeletedBlobs').minRole).toBe('admin');
  });

  it('印を付けるだけの削除の入口は、メンバーのまま', () => {
    expect(requirementOf('deleteBlob').minRole).toBe('member');
  });
});
