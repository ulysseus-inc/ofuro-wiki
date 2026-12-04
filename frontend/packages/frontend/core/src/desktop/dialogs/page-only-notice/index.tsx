import { ConfirmModal } from '@ofuro/component';
import type {
  DialogComponentProps,
  WORKSPACE_DIALOG_SCHEMA,
} from '@ofuro/core/modules/dialogs';
import { useI18n } from '@ofuro/i18n';

/**
 * v0.3.1 #315: ページ単位の編集権限ではできない操作をしたときに出す
 * （docs/permission-matrix.md 3.2）。黙って何も起きない、にしないため。
 */
export const PageOnlyNoticeDialog = ({
  close,
}: DialogComponentProps<WORKSPACE_DIALOG_SCHEMA['page-only-notice']>) => {
  const t = useI18n();
  return (
    <ConfirmModal
      open
      onOpenChange={open => {
        if (!open) {
          close();
        }
      }}
      title={t['com.affine.page-permission.page-only.title']()}
      description={t['com.affine.page-permission.page-only.description']()}
      onCancel={false}
      confirmText={t['Confirm']()}
      confirmButtonOptions={{ variant: 'primary' }}
      onConfirm={() => close()}
      data-testid="page-only-notice"
    />
  );
};
