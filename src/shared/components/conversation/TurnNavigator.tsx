import { cn } from '@shared/lib/utils';
import { Button } from '@shared/components/ui/button';
import { HoverCard, HoverCardContent, HoverCardTrigger } from '@shared/components/ui/hover-card';
import { useLayoutEffect, useRef } from 'react';

export const TURN_NAVIGATOR_MIN_TURNS = 6;

export interface TurnNavigatorItem {
  id: string;
  index: number;
  label: string;
  state?: 'idle' | 'streaming' | 'approval' | 'error';
}

export interface TurnNavigatorProps {
  items: TurnNavigatorItem[];
  activeTurnId?: string | null;
  onSelectTurn: (turnId: string, index: number) => void;
  className?: string;
  label?: string;
}

/**
 * Subtle right-edge jump rail rendered for long sessions (>= 6 turns).
 */
export function TurnNavigator({
  items,
  activeTurnId,
  onSelectTurn,
  className,
  label = 'Conversation turns',
}: TurnNavigatorProps) {
  const navRef = useRef<HTMLElement>(null);
  const hasEnoughTurns = items.length >= TURN_NAVIGATOR_MIN_TURNS;

  useLayoutEffect(() => {
    const nav = navRef.current;
    if (!nav) return;
    const revealCurrent = () => {
      if (!nav.clientHeight || nav.scrollHeight <= nav.clientHeight) return;
      const current = nav.querySelector<HTMLElement>('[aria-current="step"]');
      if (!current) return;
      const top = current.offsetTop;
      const bottom = top + current.offsetHeight;
      if (top < nav.scrollTop) nav.scrollTop = top;
      if (bottom > nav.scrollTop + nav.clientHeight) nav.scrollTop = bottom - nav.clientHeight;
    };
    revealCurrent();
    const observer = new ResizeObserver(revealCurrent);
    observer.observe(nav);
    return () => observer.disconnect();
  }, [activeTurnId, hasEnoughTurns]);

  if (!hasEnoughTurns) return null;

  return (
    <nav
      ref={navRef}
      aria-label={label}
      className={cn(
        'relative hidden max-h-full flex-col items-end gap-1 overflow-y-auto overscroll-contain py-2 select-none xl:flex',
        className,
      )}
    >
      {items.map(item => {
        const isActive = activeTurnId === item.id;
        return (
          <HoverCard key={item.id}>
            <HoverCardTrigger
              render={
                <Button
                  variant="ghost"
                  size="icon"
                  type="button"
                  aria-label={item.label}
                  onClick={() => onSelectTurn(item.id, item.index)}
                  aria-current={isActive ? 'step' : undefined}
                  data-turn-state={item.state}
                >
                  <span className="theme-conversation-turn-marker" />
                </Button>
              }
            />
            <HoverCardContent side="left" alignOffset={0}>
              <p className="line-clamp-3 wrap-anywhere">{item.label}</p>
            </HoverCardContent>
          </HoverCard>
        );
      })}
    </nav>
  );
}
