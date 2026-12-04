import { useI18n } from '@ofuro/i18n';
import { ArrowRightSmallIcon } from '@blocksuite/icons/rc';
import clsx from 'clsx';

import * as styles from './styles.css';

export { MemberManagement } from './member-management';

/**
 * 「メンバーを管理」へ進む行。
 *
 * v0.3.1 #346: 以前は個別に設定した人の顔を並べていたが、全員が見られる状態でも
 * 誰も出ず誤解を招いた。誰が開けるかは「メンバーを管理」の一覧で示す。
 */
export const MembersRow = ({ onClick }: { onClick: () => void }) => {
  const t = useI18n();
  return (
    <div
      className={clsx(styles.rowContainerStyle, 'clickable')}
      onClick={onClick}
      data-testid="share-menu-manage-members"
    >
      <div>{t['com.affine.share-menu.invite-editor.manage-members']()}</div>
      <div className={styles.IconButtonStyle}>
        <ArrowRightSmallIcon />
      </div>
    </div>
  );
};
