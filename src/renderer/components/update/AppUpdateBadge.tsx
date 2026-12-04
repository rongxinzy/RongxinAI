import { Button } from '@shared/components/ui/button';
import { cn } from '@shared/lib/utils';
import { AlertCircle, ArrowUpCircle, Download } from 'lucide-react';
import React from 'react';

import {
  AppUpdateStatus,
  type AppUpdateStatus as AppUpdateStatusValue,
} from '../../../shared/appUpdate/constants';
import { i18nService } from '../../services/i18n';

interface AppUpdateBadgeProps {
  latestVersion: string;
  status: AppUpdateStatusValue;
  onClick: () => void;
}

const AppUpdateBadge: React.FC<AppUpdateBadgeProps> = ({ latestVersion, status, onClick }) => {
  const isError = status === AppUpdateStatus.Error;
  const label =
    status === AppUpdateStatus.Ready
      ? i18nService.t('updateReadyPill')
      : status === AppUpdateStatus.Downloading
        ? i18nService.t('updateDownloadingPill')
        : status === AppUpdateStatus.Verifying
          ? i18nService.t('updateVerifyingPill')
          : status === AppUpdateStatus.Available
            ? i18nService.t('updateOpenDownloadPage')
            : i18nService.t('updateErrorPill');

  return (
    <Button
      type="button"
      variant="secondary"
      onClick={onClick}
      className="non-draggable flex w-full items-center justify-start"
      title={`${label} ${latestVersion}`}
      aria-label={`${label} ${latestVersion}`}
    >
      {isError ? (
        <AlertCircle className="size-4 shrink-0 text-destructive" aria-hidden="true" />
      ) : status === AppUpdateStatus.Available || status === AppUpdateStatus.Downloading ? (
        <Download className="size-4 shrink-0" aria-hidden="true" />
      ) : (
        <ArrowUpCircle className="size-4 shrink-0" aria-hidden="true" />
      )}
      <span className="min-w-0 flex-1 truncate text-left">{label}</span>
      <span
        className={cn(
          'size-1.5 shrink-0 rounded-full',
          isError ? 'bg-destructive' : 'bg-primary',
        )}
        aria-hidden="true"
      />
    </Button>
  );
};

export default AppUpdateBadge;
