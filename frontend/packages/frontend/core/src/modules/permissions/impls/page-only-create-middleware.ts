import type { DocCreateMiddleware } from '../../doc';
import type { DocCreateOptions } from '../../doc/types';
import type { WorkspaceDialogService } from '../../dialogs';
import type { GuardService } from '../services/guard';

/** 新しいページを作れないとき、作成を止めるための例外 */
export class PageCreateDeniedError extends Error {
  constructor() {
    super('Workspace_CreateDoc is not allowed');
    this.name = 'PageCreateDeniedError';
  }
}

/**
 * v0.3.1 #315: ページを作れない人（メンバー（読み取り専用））が、新しいページを作ろうとしたら止める
 * （docs/permission-matrix.md 3.2）。
 *
 * ⚠️ ページ個別の編集可能で書けるようになると、エディタから子ページ・リンク先を
 * 作る操作に手が届く。作った先はサーバーが断るため、手元にだけ残る。
 * ページを作る経路は 50 か所以上あるため、作る前に必ず通るここで止める。
 *
 * 判定はワークスペースの `Workspace_CreateDoc`。読み込む前（undefined）は止めない
 * （サーバーが断るため、ここで先回りして断る必要は無い）。
 */
export class PageOnlyDocCreateMiddleware implements DocCreateMiddleware {
  private canCreate: boolean | undefined = undefined;

  constructor(
    guardService: GuardService,
    private readonly dialogService: WorkspaceDialogService
  ) {
    guardService.can$('Workspace_CreateDoc').subscribe(value => {
      this.canCreate = value;
    });
    // ⚠️ revalidateCan はワークスペースの権限を取っても can$ に反映しない。
    // can() は読み込んで can$ にも反映するため、こちらで先に読み込む。
    // 値そのもの（未設定は false）は使わない: ローカルのワークスペースを止めてしまう
    guardService.can('Workspace_CreateDoc').catch(() => {
      // 読めなければ止めない（サーバーが断る）
    });
  }

  beforeCreate(options: DocCreateOptions): DocCreateOptions {
    if (this.canCreate !== false) {
      return options;
    }
    this.dialogService.open('page-only-notice', {});
    throw new PageCreateDeniedError();
  }
}
