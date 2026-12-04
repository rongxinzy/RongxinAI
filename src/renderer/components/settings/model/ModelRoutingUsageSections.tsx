import { Badge } from '@shared/components/ui/badge';
import { Button } from '@shared/components/ui/button';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@shared/components/ui/select';
import {
  MagpieUsagePeriod,
  type MagpieSubscriptionQuota,
  type MagpieUsageBudget,
  type MagpieUsageRequestPage,
  type MagpieUsageSummary,
} from '../../../../shared/magpie/routingUsage';
import { i18nService } from '../../../services/i18n';
import { neutralRuntimeName } from '../../../services/runtimeNameNeutralizer';
import {
  MODEL_USAGE_PERIODS,
  quotaWindowLabel,
  usagePeriodLabel,
} from './modelRoutingUsageConstants';

interface PeriodSelectProps {
  period: MagpieUsagePeriod;
  disabled?: boolean;
  onPeriodChange: (period: MagpieUsagePeriod) => void;
}

function UsagePeriodSelect({ period, disabled, onPeriodChange }: PeriodSelectProps) {
  return (
    <Select
      items={Object.fromEntries(MODEL_USAGE_PERIODS.map(value => [value, usagePeriodLabel(value)]))}
      value={period}
      onValueChange={value => {
        if (value) onPeriodChange(value as MagpieUsagePeriod);
      }}
      disabled={disabled}
    >
      <SelectTrigger className="w-[min(100%,12rem)]" aria-label={i18nService.t('modelUsagePeriod')}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {MODEL_USAGE_PERIODS.map(value => (
          <SelectItem key={value} value={value}>
            {usagePeriodLabel(value)}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

export function ModelRoutingQuotaSection({ quotas }: { quotas: MagpieSubscriptionQuota[] | null }) {
  if (!quotas?.length) {
    return (
      <div className="flex flex-col items-center justify-center py-8 text-center text-xs text-muted-foreground">
        <p>{i18nService.t('modelQuotaEmpty')}</p>
      </div>
    );
  }
  return (
    <ul className="flex flex-col gap-3">
      {quotas.map(quota => (
        <li
          key={`${quota.provider}-${quota.user ?? quota.name}`}
          className="rounded-lg border border-border-subtle px-4 py-3"
        >
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <p className="font-medium">{neutralRuntimeName(quota.name)}</p>
            {quota.plan ? <Badge variant="outline">{quota.plan}</Badge> : null}
          </div>
          {quota.user ? (
            <p className="truncate text-sm text-muted-foreground">{quota.user}</p>
          ) : null}
          {quota.balance ? <p className="text-sm text-foreground">{quota.balance}</p> : null}
          {quota.error ? (
            <p className="text-sm text-destructive">{neutralRuntimeName(quota.error)}</p>
          ) : (
            <ul className="mt-2 flex flex-col gap-1 text-sm text-muted-foreground">
              {quota.windows.map(window => (
                <li key={`${quota.provider}-${window.name}`}>
                  {quotaWindowLabel(window.name)}
                  {window.unlimited
                    ? ` · ${i18nService.t('modelQuotaUnlimited')}`
                    : typeof window.used === 'number'
                      ? ` · ${window.used}%`
                      : ''}
                  {window.resetsAt
                    ? ` · ${i18nService
                        .t('modelQuotaResetsAt')
                        .replace('{time}', new Date(window.resetsAt).toLocaleString())}`
                    : ''}
                </li>
              ))}
            </ul>
          )}
        </li>
      ))}
    </ul>
  );
}

interface ModelRoutingCallsSectionProps {
  period: MagpieUsagePeriod;
  showPeriodSelect?: boolean;
  disabled?: boolean;
  requests: MagpieUsageRequestPage | null;
  pageSize: number;
  offset: number;
  onPeriodChange: (period: MagpieUsagePeriod) => void;
  onOffsetChange: (offset: number) => void;
}

export function ModelRoutingCallsSection({
  period,
  showPeriodSelect = true,
  disabled,
  requests,
  pageSize,
  offset,
  onPeriodChange,
  onOffsetChange,
}: ModelRoutingCallsSectionProps) {
  const total = requests?.total ?? 0;
  const canPrev = offset > 0;
  const canNext = offset + pageSize < total;

  return (
    <div className="flex flex-col gap-3">
      {showPeriodSelect ? (
        <UsagePeriodSelect period={period} disabled={disabled} onPeriodChange={onPeriodChange} />
      ) : null}
      {!requests?.rows.length ? (
        <div className="flex flex-col items-center justify-center py-8 text-center text-xs text-muted-foreground">
          <p>{i18nService.t('modelCallsEmpty')}</p>
        </div>
      ) : (
        <div className="overflow-x-auto rounded-xl border border-border-subtle">
          <table className="w-full min-w-xl text-left text-sm">
            <thead className="border-b border-border-subtle text-muted-foreground">
              <tr>
                <th className="px-3 py-2 font-medium">{i18nService.t('modelCallsTime')}</th>
                <th className="px-3 py-2 font-medium">{i18nService.t('modelCallsAgent')}</th>
                <th className="px-3 py-2 font-medium">{i18nService.t('modelCallsModel')}</th>
                <th className="px-3 py-2 font-medium">{i18nService.t('modelCallsTokens')}</th>
                <th className="px-3 py-2 font-medium">{i18nService.t('modelCallsCost')}</th>
              </tr>
            </thead>
            <tbody>
              {requests.rows.map((row, index) => (
                <tr
                  key={`${row.time}-${row.model}-${row.agentName}-${index}`}
                  className="border-b border-border-subtle/60"
                >
                  <td className="whitespace-nowrap px-3 py-2 tabular-nums text-muted-foreground">
                    {new Date(row.time).toLocaleString()}
                  </td>
                  <td className="max-w-32 truncate px-3 py-2">
                    {neutralRuntimeName(row.agentName)}
                  </td>
                  <td className="max-w-40 truncate px-3 py-2">{row.model}</td>
                  <td className="whitespace-nowrap px-3 py-2 tabular-nums">
                    {(row.input + row.output).toLocaleString()}
                    {row.failed ? (
                      <Badge variant="destructive" className="ml-2 font-normal">
                        {i18nService.t('modelCallsFailed')}
                      </Badge>
                    ) : null}
                  </td>
                  <td className="whitespace-nowrap px-3 py-2 tabular-nums">
                    {typeof row.cost === 'number' ? `$${row.cost.toFixed(2)}` : '—'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {total > pageSize ? (
        <div className="flex flex-wrap items-center justify-between gap-2 text-sm text-muted-foreground">
          <span>
            {i18nService
              .t('modelCallsPage')
              .replace('{from}', String(offset + 1))
              .replace('{to}', String(Math.min(offset + pageSize, total)))
              .replace('{total}', String(total))}
          </span>
          <div className="flex gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={disabled || !canPrev}
              onClick={() => onOffsetChange(Math.max(0, offset - pageSize))}
            >
              {i18nService.t('modelCallsPrev')}
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={disabled || !canNext}
              onClick={() => onOffsetChange(offset + pageSize)}
            >
              {i18nService.t('modelCallsNext')}
            </Button>
          </div>
        </div>
      ) : null}
    </div>
  );
}

interface ModelRoutingCostSectionProps {
  period: MagpieUsagePeriod;
  showPeriodSelect?: boolean;
  disabled?: boolean;
  summary: MagpieUsageSummary | null;
  budget: MagpieUsageBudget | null;
  onPeriodChange: (period: MagpieUsagePeriod) => void;
}

function formatCostSummary(summary: MagpieUsageSummary): string {
  if (summary.calls === 0 && summary.cost === 0) return '$0.00';
  if (summary.cost > 0) return `≈$${summary.cost.toFixed(2)}`;
  return i18nService.t('modelCostNoPrice');
}

export function ModelRoutingCostSection({
  period,
  showPeriodSelect = true,
  disabled,
  summary,
  budget,
  onPeriodChange,
}: ModelRoutingCostSectionProps) {
  return (
    <div className="flex flex-col gap-4">
      {showPeriodSelect ? (
        <UsagePeriodSelect period={period} disabled={disabled} onPeriodChange={onPeriodChange} />
      ) : null}
      {summary ? (
        <dl className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
          <div className="rounded-lg border border-border-subtle px-4 py-3">
            <dt className="text-sm text-muted-foreground">{i18nService.t('modelCostCalls')}</dt>
            <dd className="text-lg font-semibold tabular-nums">{summary.calls.toLocaleString()}</dd>
          </div>
          <div className="rounded-lg border border-border-subtle px-4 py-3">
            <dt className="text-sm text-muted-foreground">{i18nService.t('modelCostTotal')}</dt>
            <dd className="text-lg font-semibold tabular-nums">{formatCostSummary(summary)}</dd>
          </div>
          <div className="rounded-lg border border-border-subtle px-4 py-3">
            <dt className="text-sm text-muted-foreground">{i18nService.t('modelCostUnpriced')}</dt>
            <dd className="text-lg font-semibold tabular-nums">
              {summary.unpriced.toLocaleString()}
            </dd>
          </div>
          <div className="rounded-lg border border-border-subtle px-4 py-3">
            <dt className="text-sm text-muted-foreground">{i18nService.t('modelCostTokens')}</dt>
            <dd className="text-lg font-semibold tabular-nums">
              {(summary.input + summary.output).toLocaleString()}
            </dd>
          </div>
          <div className="rounded-lg border border-border-subtle px-4 py-3">
            <dt className="text-sm text-muted-foreground">{i18nService.t('modelCostErrors')}</dt>
            <dd className="text-lg font-semibold tabular-nums">
              {summary.errors.toLocaleString()}
            </dd>
          </div>
        </dl>
      ) : (
        <div className="flex flex-col items-center justify-center py-8 text-center text-xs text-muted-foreground">
          <p>{i18nService.t('modelCostEmpty')}</p>
        </div>
      )}
      {budget ? (
        <div className="rounded-lg border border-border-subtle px-4 py-3 text-sm text-muted-foreground">
          <p className="font-medium text-foreground">{i18nService.t('modelBudgetTitle')}</p>
          <p>
            {budget.usageAlertPercent > 0
              ? i18nService
                  .t('modelBudgetUsageAlert')
                  .replace('{percent}', String(budget.usageAlertPercent))
              : i18nService.t('modelBudgetUsageOff')}
          </p>
          <p>
            {budget.balanceAlert > 0
              ? i18nService
                  .t('modelBudgetBalanceAlert')
                  .replace('{amount}', String(budget.balanceAlert))
              : i18nService.t('modelBudgetBalanceOff')}
          </p>
        </div>
      ) : null}
    </div>
  );
}
