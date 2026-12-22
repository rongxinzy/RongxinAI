import { Button } from '@shared/components/ui/button';
import { Card } from '@shared/components/ui/card';
import { Star, X } from 'lucide-react';
import React from 'react';

import { i18nService } from '../../services/i18n';

interface GitHubStarPromptBannerProps {
  onStar: () => void;
  onDismiss: () => void;
}

export const GitHubStarPromptBanner: React.FC<GitHubStarPromptBannerProps> = ({
  onStar,
  onDismiss,
}) => {
  return (
    <div
      role="status"
      aria-live="polite"
      data-testid="github-star-prompt-banner"
      className="pointer-events-none absolute right-4 bottom-4 z-30 w-full max-w-sm"
    >
      <Card size="sm" className="pointer-events-auto p-3.5 shadow-sm">
        <div className="flex items-start gap-2.5">
          <div className="mt-0.5 shrink-0 text-muted-foreground">
            <Star className="size-4" strokeWidth={1.75} aria-hidden="true" />
          </div>
          <div className="min-w-0 flex-1 space-y-1">
            <div className="flex items-start justify-between gap-2">
              <p className="text-sm font-medium text-foreground">
                {i18nService.t('githubStarBannerTitle')}
              </p>
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                onClick={onDismiss}
                aria-label={i18nService.t('close')}
                className="-mt-0.5 -mr-1 shrink-0"
              >
                <X className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
              </Button>
            </div>
            <p className="text-xs text-muted-foreground">
              {i18nService.t('githubStarBannerDescription')}
            </p>
            <div className="flex items-center gap-2 pt-1.5">
              <Button type="button" size="sm" onClick={onStar}>
                <Star className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
                <span>{i18nService.t('githubStarBannerAction')}</span>
              </Button>
              <Button type="button" variant="ghost" size="sm" onClick={onDismiss}>
                {i18nService.t('githubStarBannerDismiss')}
              </Button>
            </div>
          </div>
        </div>
      </Card>
    </div>
  );
};
