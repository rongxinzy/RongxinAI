import { Skeleton } from '@shared/components/ui/skeleton';
import { cn } from '@shared/lib/utils';
import type { ReactNode } from 'react';

export const MARKETPLACE_INDEX_GRID_COLUMNS =
  'grid grid-cols-[minmax(180px,2fr)_minmax(116px,152px)_minmax(124px,156px)_minmax(132px,auto)] @4xl/marketplace:grid-cols-[minmax(220px,2fr)_minmax(136px,176px)_minmax(144px,168px)_minmax(112px,140px)_minmax(132px,152px)] items-center gap-3 px-4';

/** Shared hairline row geometry for loaded editorial index rows and loading skeletons. */
export function MarketplaceCardLayout({
  children,
  loading = false,
  className,
}: {
  children: ReactNode;
  loading?: boolean;
  className?: string;
}) {
  return (
    <div
      role="row"
      data-marketplace-model-card={loading ? undefined : 'true'}
      aria-hidden={loading || undefined}
      className={cn(
        MARKETPLACE_INDEX_GRID_COLUMNS,
        'min-h-16 py-3 transition-colors duration-150',
        !loading && 'hover:bg-accent',
        className,
      )}
    >
      {children}
    </div>
  );
}

export function MarketplaceModelCardSkeleton() {
  return (
    <MarketplaceCardLayout loading>
      <div className="flex min-w-0 items-center gap-2.5">
        <Skeleton className="size-7 shrink-0 rounded-md" />
        <div className="flex min-w-0 flex-1 flex-col gap-1.5">
          <Skeleton className="h-4 w-40" />
          <Skeleton className="h-3 w-56 max-w-full" />
        </div>
      </div>
      <Skeleton className="h-8 w-full" />
      <div className="flex flex-col gap-1.5">
        <div className="flex justify-between gap-2">
          <Skeleton className="h-3 w-14" />
          <Skeleton className="h-3 w-10" />
        </div>
        <Skeleton className="h-0.75 w-full rounded-full" />
      </div>
      <div className="hidden flex-col items-end gap-1.5 @4xl/marketplace:flex">
        <Skeleton className="h-3 w-12" />
        <Skeleton className="h-3 w-16" />
      </div>
      <div className="flex items-center justify-end gap-1.5">
        <Skeleton className="size-8 shrink-0" />
        <Skeleton className="h-8 w-20 shrink-0" />
      </div>
    </MarketplaceCardLayout>
  );
}
