import { useCallback } from 'react';
import { db } from '../services/db.ts';
import { rbac, UserProfile } from '../services/rbac.ts';
import { notifyDocumentSaved } from '../services/saveConfirmation.ts';
import { CompanyProfile } from '../models/company.ts';

export interface UseCompanyActionsOptions {
  showToast?: (message: string) => void;
  activeUserRole?: UserProfile['role'];
  onRequireRoleSwitch?: () => void;
  onCompanyChanged?: (updated: CompanyProfile) => void;
}

export function useCompanyActions({
  activeUserRole,
  onRequireRoleSwitch,
  onCompanyChanged,
}: UseCompanyActionsOptions) {
  const handleSaveCompany = useCallback(
    (updated: CompanyProfile) => {
      const role = activeUserRole ?? rbac.getActiveUser().role;
      if (!rbac.canEditCompanySettings(role)) {
        alert(
          'Permission Denied: Only Business Owners can edit company profile and settings. Please switch user role.'
        );
        onRequireRoleSwitch?.();
        return;
      }
      db.saveCompany(updated);
      notifyDocumentSaved({ kind: 'Company Profile' });
      onCompanyChanged?.(updated);
    },
    [activeUserRole, onRequireRoleSwitch, onCompanyChanged]
  );

  return { handleSaveCompany };
}
