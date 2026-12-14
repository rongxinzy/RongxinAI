import { Alert, AlertDescription, AlertTitle } from '@shared/components/ui/alert';
import { Button } from '@shared/components/ui/button';
import { FluidTabs, FluidTabsSize } from '@shared/components/ui/fluid-tabs';
import { InputGroup, InputGroupAddon, InputGroupInput } from '@shared/components/ui/input-group';
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@shared/components/ui/select';
import { Separator } from '@shared/components/ui/separator';
import { cn } from '@shared/lib/utils';
import { Monitor, Search } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import {
  type MarketplaceModel,
  type MarketplaceSearchParams,
  type MarketplaceTaskFilter,
} from '../../../../shared/marketplace';
import {
  formatMarketplaceHardwareSummaryParts,
  type MarketplaceHardwareProfile,
} from '../../../../shared/marketplace/scoring';
import { i18nService } from '../../../services/i18n';
import { ListPagination } from '../../common/ListPagination';
import {
  MARKETPLACE_INDEX_GRID_COLUMNS,
  MarketplaceModelCardSkeleton,
} from '../components/MarketplaceCardLayout';
import { MarketplaceModelCard } from '../components/MarketplaceModelCard';
import { MARKETPLACE_PAGE_SIZE } from '../constants';
import { filterMarketplaceModelsForDevice } from '../utils/marketplace';

export function MarketplacePanel({
  loading,
  models,
  hasSearched,
  marketplaceLoading,
  marketplaceError,
  totalCount,
  hasNextPage,
  initialQuery = '',
  installedModelPathMap,
  hardwareSummary,
  installedRuntimeBuild,
  activeDownloadModelId,
  onQueryChange,
  onSearch,
  onInstall,
  onOpenDownloadPanel,
  onOpenRuntimeSettings,
  hardwareSummaryReady,
}: {
  loading: boolean;
  models: MarketplaceModel[];
  hasSearched: boolean;
  marketplaceLoading: boolean;
  marketplaceError: string | null;
  totalCount?: number;
  hasNextPage: boolean;
  // Mount-time value only; the panel owns the query state afterwards so typing
  // does not re-render the whole view. onQueryChange still notifies the parent.
  initialQuery?: string;
  installedModelPathMap: Map<string, string>;
  onQueryChange: (v: string) => void;
  onSearch: (params?: MarketplaceSearchParams) => void;
  hardwareSummary?: MarketplaceHardwareProfile;
  hardwareSummaryReady: boolean;
  installedRuntimeBuild?: number;
  onInstall: (model: MarketplaceModel) => Promise<void>;
  activeDownloadModelId?: string;
  onOpenDownloadPanel: () => void;
  onOpenRuntimeSettings?: () => void;
}) {
  const hasCudaGpu = Boolean(hardwareSummary && hardwareSummary.gpuCount > 0);
  const [query, setQuery] = useState(initialQuery);
  const [taskFilter, setTaskFilter] = useState<MarketplaceTaskFilter>('all');
  const [fitFilter, setFitFilter] = useState<NonNullable<MarketplaceSearchParams['fit']>>(() =>
    hasCudaGpu ? 'compatible' : 'all',
  );
  const [submittedQuery, setSubmittedQuery] = useState('');
  const [page, setPage] = useState(1);
  const marketplaceGridViewportRef = useRef<HTMLDivElement>(null);
  const pageRef = useRef(page);
  const appliedFilterSignatureRef = useRef<string | null>(null);
  const hasObservedSearchRef = useRef(false);
  const userSelectedFitRef = useRef(false);

  useEffect(() => {
    pageRef.current = page;
  }, [page]);

  useEffect(() => {
    if (userSelectedFitRef.current || !hasCudaGpu || fitFilter !== 'all') return;
    setFitFilter('compatible');
  }, [fitFilter, hasCudaGpu]);

  const handleFitFilterChange = useCallback(
    (nextFit: NonNullable<MarketplaceSearchParams['fit']>) => {
      userSelectedFitRef.current = true;
      setFitFilter(nextFit);
    },
    [],
  );

  const visibleModels = useMemo(() => {
    const filtered =
      fitFilter === 'all' ? models : filterMarketplaceModelsForDevice(models, fitFilter);
    const seenKeys = new Set<string>();
    return filtered.filter(model => {
      const key = model.repoId.trim() || model.id.trim();
      if (!key || seenKeys.has(key)) return false;
      seenKeys.add(key);
      return true;
    });
  }, [fitFilter, models]);

  const pageCount = Math.max(
    1,
    totalCount ? Math.ceil(totalCount / MARKETPLACE_PAGE_SIZE) : hasNextPage ? page + 1 : page,
  );
  const currentPage = page;
  const hardwareSummaryParts = formatMarketplaceHardwareSummaryParts(hardwareSummary);
  const hardwareGpuValue =
    hardwareSummaryParts.gpuCount >= 2
      ? `${hardwareSummaryParts.gpuCount}× ${hardwareSummaryParts.gpuNames.join(' / ') || 'GPU'} · ${hardwareSummaryParts.totalVramGiB}GB`
      : hardwareSummaryParts.gpuCount > 0
        ? `${hardwareSummaryParts.gpuCount} · ${hardwareSummaryParts.totalVramGiB}GB${hardwareSummaryParts.gpuNames.length > 0 ? ` ${hardwareSummaryParts.gpuNames.join(' / ')}` : ''}`
        : i18nService.t('marketplaceHardwareNotDetected');
  const hardwareMemoryValue =
    hardwareSummaryParts.systemMemoryGiB !== null
      ? `${hardwareSummaryParts.systemMemoryGiB}GB`
      : i18nService.t('marketplaceHardwareNotDetected');
  const fitHeaderCapacityLabel =
    hardwareSummaryParts.gpuCount > 0 && hardwareSummaryParts.totalVramGiB > 0
      ? `${hardwareSummaryParts.totalVramGiB} GB`
      : hardwareSummaryParts.systemMemoryGiB !== null
        ? `${hardwareSummaryParts.systemMemoryGiB} GB`
        : null;

  useEffect(() => {
    pageRef.current = 1;
    setPage(1);
  }, [query]);

  useEffect(() => {
    if (page > pageCount) {
      pageRef.current = pageCount;
      setPage(pageCount);
    }
  }, [page, pageCount]);

  const handleQueryChange = (value: string) => {
    setQuery(value);
    onQueryChange(value);
  };

  const fitFilterLabel = {
    all: i18nService.t('marketplaceFilterFitAll'),
    recommended: i18nService.t('marketplaceFitExcellent'),
    excellent: i18nService.t('marketplaceFitExcellent'),
    compatible: i18nService.t('marketplaceFitCompatible'),
    // Unreachable: the unsupported filter is removed from the UI; kept for
    // type completeness of the fit filter union.
    unsupported: i18nService.t('marketplaceFitUnsupported'),
  }[fitFilter];

  const searchParamsForPage = useCallback(
    (queryValue = submittedQuery, pageNumber = 1): MarketplaceSearchParams => {
      return {
        query: queryValue,
        pageNumber,
        limit: MARKETPLACE_PAGE_SIZE,
        task: taskFilter,
        fit: fitFilter,
        featuredOnly: false,
      };
    },
    [fitFilter, submittedQuery, taskFilter],
  );

  const handlePageChange = useCallback(
    (nextPage: number) => {
      if (marketplaceLoading) return;
      const boundedPage = Math.min(pageCount, Math.max(1, nextPage));
      pageRef.current = boundedPage;
      setPage(boundedPage);
      onSearch(searchParamsForPage(submittedQuery, boundedPage));
    },
    [marketplaceLoading, onSearch, pageCount, searchParamsForPage, submittedQuery],
  );
  const filterSignature = `${taskFilter}:${fitFilter}`;
  const submitSearch = () => {
    const nextQuery = query.trim();
    setSubmittedQuery(nextQuery);
    appliedFilterSignatureRef.current = filterSignature;
    pageRef.current = 1;
    setPage(1);
    onSearch(searchParamsForPage(nextQuery));
  };

  useEffect(() => {
    if (!hasSearched) {
      hasObservedSearchRef.current = false;
      appliedFilterSignatureRef.current = null;
      setSubmittedQuery('');
      return;
    }
    if (!hasObservedSearchRef.current) {
      hasObservedSearchRef.current = true;
      setSubmittedQuery(query.trim());
      appliedFilterSignatureRef.current = filterSignature;
      return;
    }
    if (appliedFilterSignatureRef.current === filterSignature) return;
    appliedFilterSignatureRef.current = filterSignature;
    pageRef.current = 1;
    setPage(1);
    onSearch(searchParamsForPage());
  }, [filterSignature, hasSearched, onSearch, query, searchParamsForPage]);

  const handleResetFilters = useCallback(() => {
    userSelectedFitRef.current = true;
    appliedFilterSignatureRef.current = 'all:all';
    setQuery('');
    onQueryChange('');
    setSubmittedQuery('');
    setTaskFilter('all');
    setFitFilter('all');
    pageRef.current = 1;
    setPage(1);
    onSearch({
      query: '',
      task: 'all',
      fit: 'all',
      limit: MARKETPLACE_PAGE_SIZE,
      pageNumber: 1,
      featuredOnly: false,
    });
  }, [onQueryChange, onSearch]);

  return (
    <div className="mx-auto flex h-full min-h-0 w-full max-w-5xl flex-col gap-3">
      <form
        className="w-full"
        onSubmit={event => {
          event.preventDefault();
          if (marketplaceLoading) return;
          submitSearch();
        }}
      >
        <div className="flex items-center gap-2">
          <InputGroup className="theme-control-sizing-23 min-w-0 flex-1">
            <InputGroupAddon>
              <Search className="size-4" strokeWidth={1.75} />
            </InputGroupAddon>
            <InputGroupInput
              value={query}
              onChange={event => handleQueryChange(event.target.value)}
              placeholder={i18nService.t('marketplaceSearchPlaceholder')}
              className="theme-part-marketplace-panel-input-group-input-1"
            />
          </InputGroup>
          <Button type="submit" aria-disabled={marketplaceLoading} variant="secondary">
            <Search data-icon="inline-start" className="size-4" strokeWidth={1.75} />
            {i18nService.t('marketplaceSearch')}
          </Button>
        </div>
      </form>

      <div className="flex w-full shrink-0 flex-col gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 font-mono text-xs tabular-nums text-muted-foreground">
          <Monitor className="size-3.5 shrink-0" strokeWidth={1.75} aria-hidden="true" />
          {hardwareSummaryReady ? (
            <>
              <span className="min-w-0 truncate">
                {i18nService.t('marketplaceHardwareGpuLabel')} {hardwareGpuValue}
              </span>
              <Separator orientation="vertical" className="h-3.5 w-px" aria-hidden="true" />
              <span className="shrink-0 whitespace-nowrap">
                {i18nService.t('marketplaceHardwareMemoryLabel')} {hardwareMemoryValue}
              </span>
            </>
          ) : (
            <span>{i18nService.t('marketplaceHardwareDetecting')}</span>
          )}
        </div>

        <div className="flex w-full min-w-0 flex-wrap items-center justify-between gap-x-4 gap-y-2">
          <div className="shrink-0 max-w-full">
            <FluidTabs
              className="w-fit max-w-full"
              inactiveTabClassName="hover:opacity-100"
              listClassName="border border-border-subtle"
              showInactiveHoverIndicator
              size={FluidTabsSize.Small}
              aria-label={i18nService.t('marketplaceFilterTask')}
              value={taskFilter}
              onValueChange={value => setTaskFilter(value as MarketplaceTaskFilter)}
              items={[
                { value: 'all', label: i18nService.t('marketplaceFilterTaskAll') },
                { value: 'chat', label: i18nService.t('marketplaceFilterTaskChat') },
                { value: 'reasoning', label: i18nService.t('marketplaceFilterTaskReasoning') },
                { value: 'code', label: i18nService.t('marketplaceFilterTaskCode') },
                { value: 'vision', label: i18nService.t('marketplaceFilterTaskVision') },
              ]}
            />
          </div>
          <div className="inline-flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
            <span className="font-medium text-muted-foreground">
              {i18nService.t('marketplaceFilterFit')}
            </span>
            <Select
              value={fitFilter}
              onValueChange={value =>
                handleFitFilterChange(value as NonNullable<MarketplaceSearchParams['fit']>)
              }
            >
              <SelectTrigger
                size="sm"
                aria-label={i18nService.t('marketplaceFilterFit')}
                className="theme-page-marketplace-panel-select-trigger-1 min-w-28"
              >
                <SelectValue className="theme-part-marketplace-panel-select-value-1">
                  {fitFilterLabel}
                </SelectValue>
              </SelectTrigger>
              <SelectContent
                side="bottom"
                sideOffset={4}
                alignItemWithTrigger={false}
                collisionAvoidance={{ side: 'none', align: 'shift', fallbackAxisSide: 'none' }}
              >
                <SelectGroup>
                  <SelectItem value="recommended">
                    {i18nService.t('marketplaceFitExcellent')}
                  </SelectItem>
                  <SelectItem value="compatible">
                    {i18nService.t('marketplaceFitCompatible')}
                  </SelectItem>
                  <SelectItem value="all">{i18nService.t('marketplaceFilterFitAll')}</SelectItem>
                </SelectGroup>
              </SelectContent>
            </Select>
            {fitFilter !== 'all' ? (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => handleFitFilterChange('all')}
              >
                {i18nService.t('marketplaceShowAllModels')}
              </Button>
            ) : null}
          </div>
        </div>
      </div>

      {marketplaceError && models.length > 0 ? (
        <Alert>
          <AlertTitle>
            {marketplaceError.startsWith('CATALOG_ERROR:')
              ? i18nService.t('marketplaceSearchStatusCatalogUnavailable')
              : i18nService.t('marketplaceSearchStatusWarning')}
          </AlertTitle>
          <AlertDescription>
            {marketplaceError.replace(/^(?:CATALOG_ERROR|AUTH_ERROR):\s*/, '')}
          </AlertDescription>
        </Alert>
      ) : null}

      {marketplaceLoading && models.length === 0 ? (
        <div
          ref={marketplaceGridViewportRef}
          className="@container/marketplace relative min-h-0 w-full flex-1 overflow-y-auto overflow-x-hidden scrollbar-gutter-stable"
        >
          <MarketplaceIndexSkeleton
            pageSize={MARKETPLACE_PAGE_SIZE}
            fitCapacityLabel={fitHeaderCapacityLabel}
          />
        </div>
      ) : !hasSearched ? null : visibleModels.length === 0 ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-3 py-12 text-center">
          <p className="text-sm text-muted-foreground">{i18nService.t('marketplaceNoModels')}</p>
          <div className="flex flex-wrap items-center justify-center gap-2">
            {fitFilter !== 'all' ? (
              <Button
                type="button"
                size="sm"
                variant="secondary"
                onClick={() => handleFitFilterChange('all')}
              >
                {i18nService.t('marketplaceEmptyShowAll')}
              </Button>
            ) : null}
            <Button type="button" size="sm" variant="ghost" onClick={handleResetFilters}>
              {i18nService.t('marketplaceFilterClear')}
            </Button>
          </div>
        </div>
      ) : (
        <div
          ref={marketplaceGridViewportRef}
          className="@container/marketplace relative min-h-0 w-full flex-1 overflow-y-auto overflow-x-hidden scrollbar-gutter-stable"
        >
          <div
            role="table"
            aria-label={i18nService.t('marketplaceTitle')}
            data-marketplace-spec-index="true"
            className="overflow-hidden rounded-xl border border-border bg-background"
          >
            <MarketplaceIndexHeader fitCapacityLabel={fitHeaderCapacityLabel} />
            <div role="rowgroup" className="divide-y divide-border">
              {visibleModels.map(model => {
                const isInstalled = Boolean(
                  model.installed ||
                  (model.installedPath && installedModelPathMap.has(model.installedPath)),
                );
                return (
                  <MarketplaceModelCard
                    key={model.repoId || model.id}
                    model={model}
                    loading={loading}
                    isInstalled={isInstalled}
                    hardwareSummary={hardwareSummary}
                    installedRuntimeBuild={installedRuntimeBuild}
                    isDownloadActive={model.repoId === activeDownloadModelId}
                    onInstall={onInstall}
                    onOpenDownload={onOpenDownloadPanel}
                    onOpenRuntimeSettings={onOpenRuntimeSettings}
                  />
                );
              })}
            </div>
          </div>
        </div>
      )}

      {hasSearched && visibleModels.length > 0 ? (
        <ListPagination
          page={currentPage}
          totalPages={pageCount}
          hasNext={hasNextPage}
          disabled={marketplaceLoading}
          onPageChange={handlePageChange}
          className="mt-auto shrink-0 py-1"
        />
      ) : null}
    </div>
  );
}

function MarketplaceIndexHeader({ fitCapacityLabel }: { fitCapacityLabel: string | null }) {
  return (
    <div
      role="row"
      className={cn(
        MARKETPLACE_INDEX_GRID_COLUMNS,
        'border-b border-border bg-surface py-2 text-xs font-medium text-muted-foreground',
      )}
    >
      <div role="columnheader">{i18nService.t('localInferenceModel')}</div>
      <div role="columnheader">{i18nService.t('marketplaceRecommendedQuantizationLabel')}</div>
      <div role="columnheader" className="font-mono tabular-nums">
        {i18nService.t('marketplaceFitLabel')}
        {fitCapacityLabel ? ` · ${fitCapacityLabel}` : ''}
      </div>
      <div role="columnheader" className="hidden text-right @4xl/marketplace:block">
        {i18nService.t('localInferenceSize')}
      </div>
      <div role="columnheader" className="text-right">
        {i18nService.t('managedMemoryColumnActions')}
      </div>
    </div>
  );
}

// In-place loading placeholder that mirrors the editorial spec index, so the first
// paint of a search never flashes a centered spinner (DESIGN.md: skeletons,
// not full-screen spinners).
function MarketplaceIndexSkeleton({
  pageSize,
  fitCapacityLabel,
}: {
  pageSize: number;
  fitCapacityLabel: string | null;
}) {
  return (
    <div
      aria-hidden="true"
      className="overflow-hidden rounded-xl border border-border bg-background"
    >
      <MarketplaceIndexHeader fitCapacityLabel={fitCapacityLabel} />
      <div className="divide-y divide-border">
        {Array.from({ length: pageSize }, (_, index) => (
          <MarketplaceModelCardSkeleton key={index} />
        ))}
      </div>
    </div>
  );
}
