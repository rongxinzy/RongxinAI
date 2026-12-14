import { Progress } from '@shared/components/ui/progress';

import type { LlamaCppInstallProgress } from '../../../../shared/llamacpp';
import { i18nService } from '../../../services/i18n';
import { progressBarPercent } from '../utils/progress';

export function InstallProgressBar({
  progress,
  className = '',
}: {
  progress?: LlamaCppInstallProgress;
  className?: string;
}) {
  const percent = progressBarPercent(progress);
  return (
    <Progress
      aria-label={i18nService.t('marketplaceInstallPulling')}
      className={className}
      value={percent}
    />
  );
}
