import { Skeleton } from '@shared/components/ui/skeleton';
import { cn } from '@shared/lib/utils';
import type { ReactNode } from 'react';

export const MARKETPLACE_INDEX_GRID_COLUMNS =
  'grid grid-cols-[minmax(0,1.6fr)_minmax(112px,148px)_minmax(128px,164px)_minmax(120px,auto)] @2xl/marketplace:grid-cols-[minmax(170px,1.6fr)_minmax(128px,156px)_minmax(148px,172px)_minmax(128px,144px)] @4xl/marketplace:grid-cols-[minmax(200px,1.8fr)_minmax(140px,176px)_minmax(160px,188px)_minmax(88px,108px)_minmax(136px,152px)] items-center gap-3 px-4';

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
        'min-h-14 py-3 transition-colors duration-150',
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
        <Skeleton className="h-1 w-full rounded-full" />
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
