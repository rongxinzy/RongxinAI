import { Badge } from '@shared/components/ui/badge';
import { Button } from '@shared/components/ui/button';
import { cn } from '@shared/lib/utils';
import { Copy, ExternalLink, FolderOpen } from 'lucide-react';

import {
  WorkbenchApprovalDecision,
  type WorkbenchApproval,
  type WorkbenchArtifact,
  type WorkbenchJsonObject,
  type WorkbenchRun,
  type WorkbenchRunEvent,
  type WorkbenchRunEventType,
} from '../../../../../shared/workbenchTask';
import { cleanErrorReason } from '../../../../services/errorNormalization';
import { i18nService } from '../../../../services/i18n';
import { showAppErrorToast, showAppSuccessToast } from '../../../../services/toastNotification';
import { AuditJsonDisclosure } from '../AuditJsonDisclosure';
import {
  artifactKindLabel,
  decisionLabel,
  decisionSourceLabel,
  effectLabel,
  eventLabel,
  formatTimestamp,
  provenanceLabel,
  resolveArtifactFilePath,
  riskLevelLabel,
  triggerLabel,
  verificationLabel,
} from '../utils';
import { getEntryIcon } from './cueIcons';
import { extractPayloadHighlight } from './stageModel';
import { formatTimeOfDay } from './timelineModel';

export function EventSpotlightBody({
  event,
  run,
}: {
  event: WorkbenchRunEvent;
  run: WorkbenchRun;
}) {
  const entries = Object.entries(event.payload);
  const primitiveFields = entries.filter(
    ([, val]) => typeof val === 'string' || typeof val === 'number' || typeof val === 'boolean',
  );

  return (
    <div className="flex flex-col gap-4">
      <dl className="grid grid-cols-2 gap-3 rounded-xl border border-border bg-surface p-4 text-xs sm:grid-cols-3">
        <MetadataCell label={i18nService.t('workbenchTaskType')} value={event.type} mono />
        <MetadataCell label="#" value={String(event.sequence)} mono />
        <MetadataCell
          label={i18nService.t('workbenchTaskTrigger')}
          value={triggerLabel(run.trigger)}
        />
      </dl>

      {primitiveFields.length > 0 && (
        <StructuredFieldsGrid
          title={i18nService.t('workbenchTaskEventPayload')}
          fields={primitiveFields}
        />
      )}

      {entries.length > 0 && (
        <AuditJsonDisclosure
          label={i18nService.t('workbenchTaskEventPayload')}
          value={event.payload}
        />
      )}
    </div>
  );
}

export function EventClusterSpotlightBody({
  type,
  events,
}: {
  type: WorkbenchRunEventType;
  events: WorkbenchRunEvent[];
}) {
  const firstTime = events[0] ? formatTimeOfDay(events[0].createdAt) : '-';
  const lastTime = events[events.length - 1]
    ? formatTimeOfDay(events[events.length - 1].createdAt)
    : '-';

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border bg-surface px-4 py-3 text-xs">
        <div className="flex items-center gap-2">
          <span className="font-medium text-foreground">{eventLabel(type)}</span>
          <Badge variant="secondary" className="font-mono tabular-nums">
            {`×${events.length}`}
          </Badge>
        </div>
        <span className="font-mono text-muted-foreground tabular-nums">
          {`${firstTime} → ${lastTime}`}
        </span>
      </div>

      <ol className="flex flex-col divide-y divide-border overflow-hidden rounded-xl border border-border bg-surface">
        {events.map(item => {
          const highlight = extractPayloadHighlight(item.payload);
          const hasPayload = Object.keys(item.payload).length > 0;
          return (
            <li key={item.id} className="flex flex-col gap-2 px-4 py-3">
              <div className="flex items-center justify-between gap-3">
                <div className="flex min-w-0 items-center gap-2">
                  <span className="shrink-0 font-mono text-xs text-muted-foreground tabular-nums">
                    {`#${item.sequence}`}
                  </span>
                  <span className="min-w-0 truncate text-sm text-foreground">
                    {highlight ?? eventLabel(item.type)}
                  </span>
                </div>
                <span className="shrink-0 font-mono text-xs text-muted-foreground tabular-nums">
                  {formatTimeOfDay(item.createdAt)}
                </span>
              </div>
              {hasPayload && (
                <AuditJsonDisclosure
                  label={i18nService.t('workbenchTaskEventPayload')}
                  value={item.payload}
                />
              )}
            </li>
          );
        })}
      </ol>
    </div>
  );
}

export function ApprovalSpotlightBody({ approval }: { approval: WorkbenchApproval }) {
  const approved = approval.decision === WorkbenchApprovalDecision.Approved;
  const negative =
    approval.decision === WorkbenchApprovalDecision.Denied ||
    approval.decision === WorkbenchApprovalDecision.Expired;
  const Icon = getEntryIcon({
    kind: 'approval',
    id: approval.id,
    approval,
    createdAt: approval.createdAt,
  });

  const requestFields = Object.entries(approval.request).filter(
    ([, val]) => typeof val === 'string' || typeof val === 'number' || typeof val === 'boolean',
  );

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-4 rounded-xl border border-border bg-surface p-5">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border pb-4">
          <div className="flex min-w-0 items-center gap-2.5">
            <Icon
              className={cn(
                'size-4 shrink-0',
                approved ? 'text-success' : negative ? 'text-destructive' : 'text-warning',
              )}
              strokeWidth={1.75}
            />
            <span className="truncate font-mono text-base font-medium text-foreground">
              {approval.toolName}
            </span>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <Badge variant={negative ? 'destructive' : 'secondary'}>
              {decisionLabel(approval.decision)}
            </Badge>
            <Badge variant="outline">{riskLevelLabel(approval.riskLevel)}</Badge>
          </div>
        </div>

        <dl className="grid grid-cols-1 gap-x-6 gap-y-3 text-xs sm:grid-cols-2">
          <MetadataCell
            label={i18nService.t('workbenchTaskDecisionSource')}
            value={approval.decisionSource ? decisionSourceLabel(approval.decisionSource) : '-'}
          />
          <MetadataCell
            label={i18nService.t('workbenchTaskEffect')}
            value={effectLabel(approval.effectStatus)}
          />
          <MetadataCell
            label={i18nService.t('workbenchTaskDecidedAt')}
            value={formatTimestamp(approval.decidedAt)}
            mono
          />
          <MetadataCell
            label={i18nService.t('workbenchTaskIdempotencyKey')}
            value={approval.idempotencyKey}
            mono
          />
        </dl>
      </div>

      {requestFields.length > 0 && (
        <StructuredFieldsGrid
          title={i18nService.t('workbenchTaskRequestDetails')}
          fields={requestFields}
        />
      )}

      <AuditJsonDisclosure
        label={i18nService.t('workbenchTaskRequestDetails')}
        value={approval.request}
      />

      {approval.result && (
        <AuditJsonDisclosure label={i18nService.t('workbenchTaskResult')} value={approval.result} />
      )}
    </div>
  );
}

export function ArtifactSpotlightBody({
  artifact,
  runs,
}: {
  artifact: WorkbenchArtifact;
  runs: WorkbenchRun[];
}) {
  const filePath = resolveArtifactFilePath(artifact, runs);
  const Icon = getEntryIcon({
    kind: 'artifact',
    id: artifact.id,
    artifact,
    createdAt: artifact.createdAt,
  });

  const showActionError = (error?: string) =>
    showAppErrorToast(
      i18nService
        .t('workbenchTaskArtifactActionFailed')
        .replace('{error}', cleanErrorReason(error ?? '') || i18nService.t('unknownError')),
    );

  const openArtifact = async (target: string) => {
    try {
      const result = await window.electron.shell.openPath(target);
      if (!result.success) showActionError(result.error);
    } catch (error) {
      showActionError(error instanceof Error ? error.message : String(error));
    }
  };

  const revealArtifact = async (target: string) => {
    try {
      const result = await window.electron.shell.showItemInFolder(target);
      if (!result.success) showActionError(result.error);
    } catch (error) {
      showActionError(error instanceof Error ? error.message : String(error));
    }
  };

  const copyHash = async (hash: string) => {
    try {
      await navigator.clipboard.writeText(hash);
      showAppSuccessToast(i18nService.t('workbenchTaskHashCopied'));
    } catch (error) {
      showActionError(error instanceof Error ? error.message : String(error));
    }
  };

  const hasMetadata = Object.keys(artifact.metadata).length > 0;

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-4 rounded-xl border border-border bg-surface p-5">
        <div className="flex flex-wrap items-start justify-between gap-3 border-b border-border pb-4">
          <div className="flex min-w-0 flex-1 items-start gap-2.5">
            <Icon className="mt-0.5 size-4 shrink-0 text-foreground" strokeWidth={1.75} />
            <div className="flex min-w-0 flex-1 flex-col gap-1">
              <span className="break-all font-mono text-sm font-medium text-foreground">
                {artifact.reference}
              </span>
              <span className="font-mono text-xs text-muted-foreground">{artifact.mimeType}</span>
            </div>
          </div>

          <div className="flex shrink-0 flex-wrap items-center gap-1.5">
            {filePath && (
              <>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => void openArtifact(filePath)}
                >
                  <ExternalLink className="size-4" strokeWidth={1.75} data-icon="inline-start" />
                  {i18nService.t('workbenchTaskOpenArtifact')}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => void revealArtifact(filePath)}
                >
                  <FolderOpen className="size-4" strokeWidth={1.75} data-icon="inline-start" />
                  {i18nService.t('workbenchTaskRevealArtifact')}
                </Button>
              </>
            )}
            <Button
              type="button"
              variant="outline"
              size="sm"
              aria-label={i18nService.t('workbenchTaskCopyHash')}
              onClick={() => void copyHash(artifact.contentHash)}
            >
              <Copy className="size-4" strokeWidth={1.75} data-icon="inline-start" />
              {i18nService.t('workbenchTaskCopyHash')}
            </Button>
          </div>
        </div>

        <dl className="grid grid-cols-1 gap-x-6 gap-y-3 text-xs sm:grid-cols-3">
          <MetadataCell
            label={i18nService.t('workbenchTaskType')}
            value={artifactKindLabel(artifact.kind)}
          />
          <MetadataCell
            label={i18nService.t('workbenchTaskSource')}
            value={provenanceLabel(artifact.provenance)}
          />
          <MetadataCell
            label={i18nService.t('workbenchTaskStatus')}
            value={verificationLabel(artifact.verificationStatus)}
          />
          <MetadataCell
            className="sm:col-span-3"
            label={i18nService.t('workbenchTaskHash')}
            value={artifact.contentHash}
            mono
          />
        </dl>
      </div>

      {hasMetadata && (
        <AuditJsonDisclosure
          label={i18nService.t('workbenchTaskContractMetadata')}
          value={artifact.metadata}
        />
      )}
    </div>
  );
}

export function RunContextFooter({ run }: { run: WorkbenchRun }) {
  if (!run.context && !run.failure) return null;
  return (
    <section className="flex flex-col gap-3 border-t border-border pt-4">
      {run.context && (
        <dl className="grid grid-cols-1 gap-x-6 gap-y-2 text-xs sm:grid-cols-2">
          <MetadataCell
            label={i18nService.t('workbenchTaskModel')}
            value={run.context.model}
            mono
          />
          <MetadataCell
            label={i18nService.t('workbenchTaskProvider')}
            value={run.context.provider}
            mono
          />
          <MetadataCell
            label={i18nService.t('workbenchTaskReasoningProfile')}
            value={run.context.reasoningProfile}
            mono
          />
          <MetadataCell
            label={i18nService.t('workbenchTaskSkills')}
            value={
              run.context.skillIds.length > 0
                ? run.context.skillIds.join(', ')
                : i18nService.t('workbenchTaskNoSkills')
            }
          />
          <MetadataCell
            className="sm:col-span-2"
            label={i18nService.t('workbenchTaskWorkspace')}
            value={run.context.workspaceRoot}
            mono
          />
        </dl>
      )}
      {run.failure && (
        <AuditJsonDisclosure
          label={i18nService.t('workbenchTaskFailureDetails')}
          value={run.failure}
          defaultOpen
        />
      )}
    </section>
  );
}

function StructuredFieldsGrid({
  title,
  fields,
}: {
  title: string;
  fields: [string, WorkbenchJsonObject[string]][];
}) {
  return (
    <div className="flex flex-col gap-2">
      <h4 className="text-xs font-medium text-muted-foreground">{title}</h4>
      <dl className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        {fields.map(([key, value]) => (
          <div
            key={key}
            className="flex min-w-0 flex-col gap-0.5 rounded-lg border border-border bg-surface px-3 py-2 text-xs"
          >
            <dt className="font-mono text-muted-foreground">{key}</dt>
            <dd className="break-all font-mono text-foreground">{String(value)}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

function MetadataCell({
  className,
  label,
  value,
  mono = false,
}: {
  className?: string;
  label: string;
  value: string;
  mono?: boolean;
}) {
  return (
    <div className={cn('flex min-w-0 flex-col gap-0.5', className)}>
      <dt className="text-muted-foreground">{label}</dt>
      <dd className={cn('break-all text-foreground', mono && 'font-mono tabular-nums')}>{value}</dd>
    </div>
  );
}
