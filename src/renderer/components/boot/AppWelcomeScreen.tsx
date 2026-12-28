import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { getBranding } from '@shared/branding';
import instituteMark from '../../../../build/icons/shi-res-mark.png';
import { i18nService } from '../../services/i18n';

export const WELCOME_EXIT_DURATION_MS = 250;

interface Props {
  exiting: boolean;
  failed?: boolean;
  onExitComplete(): void;
}

export function AppWelcomeScreen({ exiting, failed = false, onExitComplete }: Props) {
  const branding = getBranding();
  const [markFailed, setMarkFailed] = useState(false);
  const [reducedMotion, setReducedMotion] = useState(
    () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false,
  );
  const finished = useRef(false);
  const complete = useEffectEvent(() => {
    if (finished.current) return;
    finished.current = true;
    onExitComplete();
  });

  useEffect(() => {
    const media = window.matchMedia?.('(prefers-reduced-motion: reduce)');
    if (!media) return;
    const change = () => setReducedMotion(media.matches);
    media.addEventListener('change', change);
    return () => media.removeEventListener('change', change);
  }, []);

  useEffect(() => {
    if (!exiting) return;
    const timer = window.setTimeout(() => complete(), reducedMotion ? 0 : WELCOME_EXIT_DURATION_MS);
    return () => window.clearTimeout(timer);
  }, [exiting, reducedMotion]);

  return (
    <main
      className="theme-welcome-screen flex min-h-0 flex-1 flex-col items-center overflow-auto px-6 py-8 text-center"
      data-ending-style={exiting ? '' : undefined}
      data-testid="app-welcome"
    >
      <div className="my-auto flex w-full flex-col items-center gap-6">
        {!markFailed && (
          <img
            src={instituteMark}
            width={199}
            height={150}
            alt=""
            className="theme-welcome-art h-auto w-24 select-none"
            draggable={false}
            decoding="async"
            fetchPriority="high"
            onError={() => setMarkFailed(true)}
          />
        )}
        <div className="flex flex-col gap-2">
          <h1 className="theme-welcome-title">
            {i18nService.getLanguage() === 'zh' ? branding.productName : branding.englishName}
          </h1>
          <p className="theme-home-caption">{i18nService.t('welcomeInstituteName')}</p>
        </div>
        <p role="status" className="theme-home-caption">
          {i18nService.t(failed ? 'welcomeFailed' : exiting ? 'welcomeReady' : 'welcomePreparing')}
        </p>
      </div>
    </main>
  );
}
