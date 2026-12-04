import { notify, Skeleton } from '@ofuro/component';
import { useGuard } from '@ofuro/core/components/guard';
import { DocService } from '@ofuro/core/modules/doc';
import {
  DocGrantedUsersService,
  type PageAccess,
} from '@ofuro/core/modules/permissions';
import { UserFriendlyError } from '@ofuro/error';
import { PageAccessReason } from '@ofuro/graphql';
import { useI18n } from '@ofuro/i18n';
import { ArrowLeftBigIcon } from '@blocksuite/icons/rc';
import { useLiveData, useService } from '@toeverything/infra';
import { useEffect, useMemo } from 'react';

import { MembersPermission } from '../general-access';
import { MemberItem } from './member-item';
import * as styles from './member-management.css';

/**
 * v0.3.1 #346: 「メンバーを管理」（docs/doc-sharing.md 7 章）。ページの権限はここ 1 か所で決める。
 *
 * 上で「その他のワークスペースメンバー」（ページ共通）を決め、下の一覧に全員の結果を並べる。
 * 個別の設定は一覧の行から変える（設定と結果を 1 つの一覧で見せる）。
 *
 * ```
 * ← メンバーを管理
 * その他のワークスペースメンバー
 *   個別に設定していないメンバーの権限 [編集可能 ▾]
 * ─────────
 * root    管理者のため開ける
 * A さん  アクセス不可（個別）     ▾
 * C さん  編集可能（その他と同じ） ▾
 * [人を追加]
 * ```
 */
export const MemberManagement = ({
  hittingPaywall,
  openPaywallModal,
  onClickBack,
  onClickInvite,
}: {
  hittingPaywall: boolean;
  openPaywallModal: () => void;
  onClickBack: () => void;
  onClickInvite: () => void;
}) => {
  const t = useI18n();
  const docGrantedUsersService = useService(DocGrantedUsersService);
  const docService = useService(DocService);
  const canManageUsers = useGuard('Doc_Users_Manage', docService.doc.id);
  const rows = useLiveData(docGrantedUsersService.pageAccess$);

  // 開いたときに読み直す（ほかの人が変えたかもしれない）
  useEffect(() => {
    docGrantedUsersService.refreshPageAccess().catch(error => {
      const err = UserFriendlyError.fromAny(error);
      notify.error({ title: t[`error.${err.name}`](err.data) });
    });
  }, [docGrantedUsersService, t]);

  const sorted = useMemo(() => sortRows(rows ?? []), [rows]);

  return (
    <div className={styles.containerStyle}>
      <div className={styles.headerStyle} onClick={onClickBack}>
        <ArrowLeftBigIcon className={styles.iconStyle} />
        {t['com.affine.share-menu.member-management.header']()}
      </div>

      <div className={styles.sectionTitleStyle}>
        {t['com.affine.share-menu.member-management.others']()}
      </div>
      <MembersPermission
        hittingPaywall={hittingPaywall}
        openPaywallModal={openPaywallModal}
        disabled={!canManageUsers}
      />

      {rows ? (
        <div className={styles.memberListStyle} data-testid="page-access-list">
          {sorted.map(row => (
            <MemberItem key={row.user.id} access={row} />
          ))}
        </div>
      ) : (
        <Skeleton className={styles.scrollableRootStyle} />
      )}
      <div className={styles.footerStyle}>
        {canManageUsers ? (
          <span
            className={styles.addCollaboratorsStyle}
            onClick={onClickInvite}
          >
            {t['com.affine.share-menu.member-management.add-collaborators']()}
          </span>
        ) : null}
      </div>
    </div>
  );
};

/** 並び順: 管理者 → 個別の設定がある人 → その他と同じ人（それぞれ名前順） */
const REASON_ORDER: Record<PageAccessReason, number> = {
  [PageAccessReason.Admin]: 0,
  [PageAccessReason.Individual]: 1,
  [PageAccessReason.General]: 2,
  [PageAccessReason.ReaderLimit]: 2,
};

function sortRows(rows: PageAccess[]) {
  return [...rows].sort((a, b) => {
    const byReason = REASON_ORDER[a.reason] - REASON_ORDER[b.reason];
    if (byReason !== 0) {
      return byReason;
    }
    return (a.user.name ?? '').localeCompare(b.user.name ?? '');
  });
}
