import { cn } from '@shared/lib/utils';
import type { ReactNode } from 'react';

interface PageHeaderLayoutProps {
  navigation?: ReactNode;
  content?: ReactNode;
  actions?: ReactNode;
  windowControls?: ReactNode;
  tabs?: ReactNode;
  divider?: boolean;
  overlay?: boolean;
}

/** Presentation only: feature state and native window behavior stay in the caller. */
export function PageHeaderLayout({
  navigation,
  content,
  actions,
  windowControls,
  tabs,
  divider = true,
  overlay = false,
}: PageHeaderLayoutProps) {
  return (
    <header
      className={cn(
        overlay ? 'absolute inset-x-0 top-0 z-20' : 'shrink-0',
        divider && 'bg-background',
      )}
    >
      <div
        className={cn(
          'draggable flex h-12 items-center justify-between gap-3 pl-4 pr-2',
          !tabs && divider && 'border-b border-border',
        )}
      >
        <div className="flex h-8 min-w-0 flex-1 items-center gap-3">
          {navigation}
          {content}
        </div>
        <div className="non-draggable flex shrink-0 items-center gap-1">
          {actions}
          {windowControls}
        </div>
      </div>
      {tabs ? <div className="non-draggable border-b border-border px-4">{tabs}</div> : null}
    </header>
  );
}
