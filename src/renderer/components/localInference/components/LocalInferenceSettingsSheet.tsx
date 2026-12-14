import { Button } from '@shared/components/ui/button';
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from '@shared/components/ui/collapsible';
import { Input } from '@shared/components/ui/input';
import { Label } from '@shared/components/ui/label';
import { RadioGroup, RadioGroupItem } from '@shared/components/ui/radio-group';
import { Separator } from '@shared/components/ui/separator';
import { Sheet, SheetContent, SheetHeader, SheetTitle } from '@shared/components/ui/sheet';
import { Slider } from '@shared/components/ui/slider';
import { Spinner } from '@shared/components/ui/spinner';
import { Switch } from '@shared/components/ui/switch';
import { cn } from '@shared/lib/utils';
import { ChevronRight, Copy, FilePlus2, FolderOpen, FolderUp, RefreshCw } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';

import type { SystemMemorySnapshot } from '../../../../shared/hardware';
import {
  LlamaCppMemoryPolicy,
  type LlamaCppMemoryPolicy as LlamaCppMemoryPolicyType,
  type LlamaCppRuntimeInstallSnapshot,
} from '../../../../shared/llamacpp';
import { i18nService } from '../../../services/i18n';
import {
  LocalInferenceSettingsSection,
  type LocalInferenceSettingsSection as SettingsSection,
} from '../constants';
import { isValidLlamaCppPort } from '../hooks/useLocalInferenceAccessSettings';
import { LLAMACPP_MEMORY_BUDGET_PERCENT } from '../hooks/useLocalInferenceMemorySettings';
import { LocalInferenceToastKind } from '../types';
import { RuntimeInstallCard } from './RuntimeInstallCard';

const LOCALHOST_HOST = '127.0.0.1';
const LAN_HOST = '0.0.0.0';
const DEFAULT_PORT = '8080';

type LocalInferenceSettingsSheetProps = {
  open: boolean;
  initialSection?: SettingsSection;
  saving: boolean;
  importingModels: boolean;
  modelsDir: string;
  memoryPolicy: LlamaCppMemoryPolicyType;
  memoryBudgetPercent: number;
  systemMemorySnapshot: SystemMemorySnapshot | null;
  runtimeInstallSnapshot: LlamaCppRuntimeInstallSnapshot;
  hasCudaGpu: boolean;
  allowLanAccess: boolean;
  keepRunningOnAppQuit: boolean;
  willRestartOnSave: boolean;
  port: string;
  lanGatewayPort?: string;
  lanToken: string;
  exampleModelName?: string;
  onOpenChange: (open: boolean) => void;
  onPickDirectory: () => void;
  onOpenDirectory: () => void;
  onImportModelFiles: () => void;
  onMemoryPolicyChange: (policy: LlamaCppMemoryPolicyType) => void;
  onMemoryBudgetPercentChange: (percent: number) => void;
  onSaveMemorySettings: () => void;
  onAllowLanAccessChange: (value: boolean) => void;
  onKeepRunningOnAppQuitChange: (value: boolean) => void;
  onPortChange: (value: string) => void;
  onSaveAccessSettings: () => void;
  onRegenerateLanToken: () => void;
  onNotify: (message: string, kind: LocalInferenceToastKind, autoDismiss?: boolean) => void;
};

export function LocalInferenceSettingsSheet(props: LocalInferenceSettingsSheetProps) {
  const {
    open,
    initialSection,
    saving,
    importingModels,
    modelsDir,
    memoryPolicy,
    memoryBudgetPercent,
    systemMemorySnapshot,
    runtimeInstallSnapshot,
    hasCudaGpu,
    allowLanAccess,
    keepRunningOnAppQuit,
    willRestartOnSave,
    port,
    lanGatewayPort,
    lanToken,
    exampleModelName,
    onOpenChange,
    onPickDirectory,
    onOpenDirectory,
    onImportModelFiles,
    onMemoryPolicyChange,
    onMemoryBudgetPercentChange,
    onSaveMemorySettings,
    onAllowLanAccessChange,
    onKeepRunningOnAppQuitChange,
    onPortChange,
    onSaveAccessSettings,
    onRegenerateLanToken,
    onNotify,
  } = props;

  const [developerOpen, setDeveloperOpen] = useState(
    initialSection === LocalInferenceSettingsSection.Developer,
  );
  const storageRef = useRef<HTMLElement | null>(null);
  const memoryRef = useRef<HTMLElement | null>(null);
  const runtimeRef = useRef<HTMLElement | null>(null);
  const developerRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (!open) return;
    if (initialSection === LocalInferenceSettingsSection.Developer) setDeveloperOpen(true);
    const targetMap = {
      [LocalInferenceSettingsSection.Storage]: storageRef,
      [LocalInferenceSettingsSection.Memory]: memoryRef,
      [LocalInferenceSettingsSection.Runtime]: runtimeRef,
      [LocalInferenceSettingsSection.Developer]: developerRef,
    };
    const targetRef = initialSection ? targetMap[initialSection] : storageRef;
    const frame = window.requestAnimationFrame(() => {
      targetRef.current?.scrollIntoView?.({ block: 'start', behavior: 'instant' });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [initialSection, open]);

  const isManualMemory = memoryPolicy === LlamaCppMemoryPolicy.Manual;
  const totalMiB = systemMemorySnapshot?.available ? systemMemorySnapshot.totalMemoryMiB : null;
  const budgetMiB = totalMiB !== null ? Math.floor(totalMiB * (memoryBudgetPercent / 100)) : null;

  const resolvedPort = port.trim() || DEFAULT_PORT;
  const portValid = isValidLlamaCppPort(port);
  const endpointPort = allowLanAccess ? lanGatewayPort?.trim() || resolvedPort : resolvedPort;
  const endpointBase = allowLanAccess
    ? `http://<LAN-IP>:${endpointPort}/v1`
    : `http://${allowLanAccess ? LAN_HOST : LOCALHOST_HOST}:${resolvedPort}/v1`;
  const modelName = exampleModelName?.trim() || '<model-name>';
  const authHeader =
    allowLanAccess && lanToken ? `  -H "Authorization: Bearer ${lanToken}" \\\n` : '';
  const curlExample = `curl ${endpointBase}/chat/completions \\\n  -H "Content-Type: application/json" \\\n${authHeader}  -d '{"model":"${modelName}","messages":[{"role":"user","content":"Hello"}]}'`;

  const copyLanToken = () => {
    if (!lanToken) return;
    void navigator.clipboard
      .writeText(lanToken)
      .then(() =>
        onNotify(i18nService.t('localInferenceAccessTokenCopied'), LocalInferenceToastKind.Success),
      )
      .catch(() => undefined);
  };

  const memoryOptions = [
    {
      id: 'local-inference-memory-auto',
      value: LlamaCppMemoryPolicy.Auto,
      label: i18nService.t('localInferenceMemoryPolicyAuto'),
      hint: i18nService.t('localInferenceMemoryPolicyAutoHint'),
    },
    {
      id: 'local-inference-memory-manual',
      value: LlamaCppMemoryPolicy.Manual,
      label: i18nService.t('localInferenceMemoryPolicyManual'),
      hint: i18nService.t('localInferenceMemoryPolicyManualHint'),
    },
  ];

  return (
    <Sheet open={open} onOpenChange={nextOpen => !saving && onOpenChange(nextOpen)}>
      <SheetContent
        side="right"
        className="w-full gap-0 p-0 sm:max-w-lg data-[side=right]:sm:max-w-lg"
      >
        <SheetHeader className="flex h-12 shrink-0 flex-row items-center border-b border-border px-6 pr-12">
          <SheetTitle className="truncate text-base font-semibold">
            {i18nService.t('localInferenceSettingsTitle')}
          </SheetTitle>
        </SheetHeader>

        <div className="flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto px-6 py-5">
          <section ref={storageRef} className="flex flex-col gap-4">
            <div className="flex flex-col gap-1">
              <h3 className="text-sm font-semibold text-foreground">
                {i18nService.t('localInferenceSettingsStorageTitle')}
              </h3>
              <p className="text-xs text-muted-foreground">
                {i18nService.t('localInferenceLibraryDirectoryHint')}
              </p>
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="local-inference-models-dir" className="text-sm">
                {i18nService.t('localInferenceLibraryDirectory')}
              </Label>
              <Input
                id="local-inference-models-dir"
                value={modelsDir}
                readOnly
                className="font-mono text-xs"
              />
              <p className="text-xs text-muted-foreground">
                {i18nService.t('localInferenceChangeDirectoryNotice')}
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                variant="secondary"
                size="sm"
                disabled={saving}
                onClick={onPickDirectory}
              >
                <FolderOpen data-icon="inline-start" className="size-4" strokeWidth={1.75} />
                {i18nService.t('localInferenceChangeDirectory')}
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={saving || !modelsDir.trim()}
                onClick={onOpenDirectory}
              >
                <FolderUp data-icon="inline-start" className="size-4" strokeWidth={1.75} />
                {i18nService.t('localInferenceOpenLibraryDirectory')}
              </Button>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                disabled={saving || importingModels}
                onClick={onImportModelFiles}
              >
                {importingModels ? (
                  <Spinner data-icon="inline-start" className="size-3.5" />
                ) : (
                  <FilePlus2 data-icon="inline-start" className="size-4" strokeWidth={1.75} />
                )}
                {i18nService.t(
                  importingModels ? 'localInferenceImportingModels' : 'localInferenceImportModels',
                )}
              </Button>
            </div>
            <p className="text-xs text-muted-foreground">
              {i18nService.t('localInferenceImportMmprojHint')}
            </p>
          </section>

          <Separator />

          <section ref={memoryRef} className="flex flex-col gap-4">
            <h3 className="text-sm font-semibold text-foreground">
              {i18nService.t('localInferenceSettingsMemoryTitle')}
            </h3>
            <RadioGroup
              value={memoryPolicy}
              onValueChange={v => onMemoryPolicyChange(v as LlamaCppMemoryPolicyType)}
              className="flex flex-col gap-3"
              disabled={saving}
            >
              {memoryOptions.map(option => (
                <div key={option.id} className="flex items-start gap-3">
                  <RadioGroupItem id={option.id} value={option.value} className="mt-0.5" />
                  <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                    <Label htmlFor={option.id} className="cursor-pointer text-sm">
                      {option.label}
                    </Label>
                    <p className="text-xs text-muted-foreground">{option.hint}</p>
                  </div>
                </div>
              ))}
            </RadioGroup>

            {isManualMemory ? (
              <div className="flex flex-col gap-2.5 pl-7">
                <div className="flex items-center justify-between gap-3">
                  <Label htmlFor="local-inference-memory-budget" className="text-sm">
                    {i18nService.t('localInferenceMemoryBudgetPercent')}
                  </Label>
                  <span className="font-mono text-sm font-medium tabular-nums text-foreground">
                    {memoryBudgetPercent}%
                  </span>
                </div>
                <Slider
                  id="local-inference-memory-budget"
                  min={LLAMACPP_MEMORY_BUDGET_PERCENT.Min}
                  max={LLAMACPP_MEMORY_BUDGET_PERCENT.Max}
                  step={LLAMACPP_MEMORY_BUDGET_PERCENT.Step}
                  value={memoryBudgetPercent}
                  onValueChange={onMemoryBudgetPercentChange}
                  disabled={saving}
                />
                <p className="font-mono text-xs tabular-nums text-muted-foreground">
                  {budgetMiB === null || totalMiB === null
                    ? i18nService.t('localInferenceMemoryUnavailable')
                    : i18nService
                        .t('localInferenceMemoryBudgetCalculated')
                        .replace('{total}', formatMemoryMiB(totalMiB))
                        .replace('{budget}', formatMemoryMiB(budgetMiB))}
                </p>
              </div>
            ) : null}

            <div className="flex justify-end">
              <Button
                type="button"
                variant="secondary"
                size="sm"
                disabled={saving}
                onClick={onSaveMemorySettings}
              >
                {i18nService.t('save')}
              </Button>
            </div>
          </section>

          <Separator />

          <section ref={runtimeRef} className="flex flex-col gap-4">
            <h3 className="text-sm font-semibold text-foreground">
              {i18nService.t('localInferenceSettingsRuntimeTitle')}
            </h3>
            <RuntimeInstallCard
              runtimeInstallSnapshot={runtimeInstallSnapshot}
              hasCudaGpu={hasCudaGpu}
              hideTitle
              onNotify={onNotify}
            />
          </section>

          <Separator />

          <section ref={developerRef} className="flex flex-col gap-4 pb-2">
            <Collapsible open={developerOpen} onOpenChange={setDeveloperOpen}>
              <CollapsibleTrigger
                render={
                  <button
                    type="button"
                    className="flex w-full cursor-pointer items-center justify-between py-1 text-left text-sm font-semibold text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <span>{i18nService.t('localInferenceSettingsDeveloperTitle')}</span>
                    <ChevronRight
                      className={cn(
                        'size-4 text-muted-foreground transition-transform duration-150 motion-reduce:transition-none',
                        developerOpen && 'rotate-90',
                      )}
                      strokeWidth={1.75}
                    />
                  </button>
                }
              />
              <CollapsibleContent className="flex flex-col gap-4 pt-4">
                <div className="flex items-center justify-between gap-4">
                  <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                    <Label htmlFor="local-inference-allow-lan" className="text-sm">
                      {i18nService.t('localInferenceAccessAllowLan')}
                    </Label>
                    <p className="text-xs text-muted-foreground">
                      {i18nService.t(
                        allowLanAccess
                          ? 'localInferenceAccessAllowLanEnabledHint'
                          : 'localInferenceAccessAllowLanDisabledHint',
                      )}
                    </p>
                  </div>
                  <Switch
                    id="local-inference-allow-lan"
                    checked={allowLanAccess}
                    onCheckedChange={onAllowLanAccessChange}
                    disabled={saving}
                  />
                </div>

                <div className="flex items-center justify-between gap-4">
                  <Label htmlFor="local-inference-keep-running" className="text-sm">
                    {i18nService.t('localInferenceKeepRunningOnAppQuit')}
                  </Label>
                  <Switch
                    id="local-inference-keep-running"
                    checked={keepRunningOnAppQuit}
                    onCheckedChange={onKeepRunningOnAppQuitChange}
                    disabled={saving}
                  />
                </div>

                <div className="flex items-center justify-between gap-4">
                  <Label htmlFor="local-inference-port" className="text-sm">
                    {i18nService.t('localInferenceServiceConfigPortLabel')}
                  </Label>
                  <Input
                    id="local-inference-port"
                    type="number"
                    inputMode="numeric"
                    min={1}
                    max={65535}
                    step={1}
                    value={port}
                    onChange={event => onPortChange(event.target.value)}
                    disabled={saving}
                    aria-invalid={!portValid}
                    className="w-28 shrink-0 font-mono tabular-nums"
                  />
                </div>

                {allowLanAccess ? (
                  <div className="flex flex-col gap-1.5">
                    <Label htmlFor="local-inference-lan-token" className="text-sm">
                      {i18nService.t('localInferenceAccessLanToken')}
                    </Label>
                    <div className="flex items-center gap-1.5">
                      <Input
                        id="local-inference-lan-token"
                        value={lanToken}
                        readOnly
                        className="min-w-0 flex-1 font-mono text-xs"
                      />
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-sm"
                        aria-label={i18nService.t('localInferenceAccessCopyLanToken')}
                        title={i18nService.t('localInferenceAccessCopyLanToken')}
                        disabled={!lanToken || saving}
                        onClick={copyLanToken}
                      >
                        <Copy className="size-4" strokeWidth={1.75} />
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-sm"
                        aria-label={i18nService.t('localInferenceAccessRegenerateLanToken')}
                        title={i18nService.t('localInferenceAccessRegenerateLanToken')}
                        disabled={saving}
                        onClick={onRegenerateLanToken}
                      >
                        <RefreshCw className="size-4" strokeWidth={1.75} />
                      </Button>
                    </div>
                  </div>
                ) : null}

                <div className="flex flex-col gap-1.5">
                  <span className="text-xs font-medium text-muted-foreground">
                    {i18nService.t('localInferenceAccessRequestExample')}
                  </span>
                  <pre className="max-w-full overflow-x-auto whitespace-pre-wrap break-all rounded-lg border border-border bg-surface px-3 py-2 font-mono text-xs leading-5 text-foreground">
                    {curlExample}
                  </pre>
                </div>

                <div className="flex items-center justify-between gap-3 pt-1">
                  <span className="min-w-0 flex-1 text-xs text-muted-foreground">
                    {i18nService.t(
                      willRestartOnSave
                        ? 'localInferenceAccessRestartOnSaveTitle'
                        : 'localInferenceAccessRestartRequiredTitle',
                    )}
                  </span>
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    disabled={saving || !portValid}
                    onClick={onSaveAccessSettings}
                  >
                    {i18nService.t('save')}
                  </Button>
                </div>
              </CollapsibleContent>
            </Collapsible>
          </section>
        </div>
      </SheetContent>
    </Sheet>
  );
}

function formatMemoryMiB(value: number): string {
  const gib = value / 1024;
  const digits = gib >= 10 || Number.isInteger(gib) ? 0 : 1;
  return `${gib.toFixed(digits)} GB`;
}
