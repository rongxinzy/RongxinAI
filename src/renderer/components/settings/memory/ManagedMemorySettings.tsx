import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { AlertCircle, Plus, RefreshCw, Search } from 'lucide-react';
import { useSelector } from 'react-redux';

import { Button } from '@shared/components/ui/button';
import { DestructiveConfirmDialog } from '@shared/components/ui/destructive-confirm-dialog';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogFooterSurface,
  DialogHeader,
  DialogTitle,
} from '@shared/components/ui/dialog';
import { Field, FieldGroup, FieldLabel } from '@shared/components/ui/field';
import { FluidTabs } from '@shared/components/ui/fluid-tabs';
import { Input } from '@shared/components/ui/input';
import { InputGroup, InputGroupAddon, InputGroupInput } from '@shared/components/ui/input-group';
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@shared/components/ui/select';
import { Spinner } from '@shared/components/ui/spinner';
import { Textarea } from '@shared/components/ui/textarea';
import {
  MemoryKind,
  MemoryScope,
  MemorySensitivity,
  type ManagedMemoryRecord,
  type ManualMemoryScope,
} from '../../../../shared/memory';
import { i18nService } from '../../../services/i18n';
import { memoryService } from '../../../services/memory';
import { showAppErrorToast, showAppSuccessToast } from '../../../services/toastNotification';
import type { RootState } from '../../../store';
import { getWorkspaceDisplayName } from '../../../utils/path';
import { ManagedMemoryTab, type ManagedMemoryTab as ManagedMemoryTabValue } from './constants';
import { MemoryCandidateStrip, MemoryRecordList } from './MemoryRecordList';
import {
  collectMemorySourceSessionIds,
  countFailedSyncMemories,
  deriveMemoryTitle,
  getPendingCandidateMemories,
  getScopedActiveMemories,
} from './memoryViewModel';

const EDITOR_BUSY_ID = 'memory-editor';
const OUTBOX_BUSY_ID = 'memory-outbox';

const subscribeLanguage = (listener: () => void) => i18nService.subscribe(listener);
const getLanguage = () => i18nService.getLanguage();

export interface ManagedMemorySettingsProps {
  workingDirectory: string;
}

interface MemoryDraft {
  scope: ManualMemoryScope;
  title: string;
  content: string;
}

interface MemoryEditor {
  record: ManagedMemoryRecord | null;
  draft: MemoryDraft;
}

const createEmptyDraft = (scope: ManualMemoryScope): MemoryDraft => ({
  scope,
  title: '',
  content: '',
});

export function ManagedMemorySettings({ workingDirectory }: ManagedMemorySettingsProps) {
  useSyncExternalStore(subscribeLanguage, getLanguage, getLanguage);
  const workspaces = useSelector((state: RootState) => state.workspace.workspaces);
  const currentWorkspaceId = useSelector((state: RootState) => state.workspace.currentWorkspaceId);
  const currentWorkspace = workspaces.find(workspace => workspace.id === currentWorkspaceId);
  const workspaceOptions = useMemo(() => {
    const options = workspaces
      .filter(workspace => !workspace.isHidden)
      .map(workspace => ({
        id: workspace.id,
        name: getWorkspaceDisplayName(
          workspace.path,
          workspace.name,
          i18nService.t('defaultConversation'),
        ),
        path: workspace.path,
      }));
    const configuredPath = workingDirectory.trim();
    if (configuredPath && !options.some(option => option.path === configuredPath)) {
      options.push({ id: configuredPath, name: configuredPath, path: configuredPath });
    }
    return options;
  }, [workspaces, workingDirectory]);

  const defaultWorkspacePath = currentWorkspace?.path || workingDirectory.trim();
  const [selectedWorkspacePath, setSelectedWorkspacePath] = useState(defaultWorkspacePath);
  const selectedWorkspace = workspaceOptions.find(
    workspace => workspace.path === selectedWorkspacePath,
  );
  const [activeScope, setActiveScope] = useState<ManagedMemoryTabValue>(ManagedMemoryTab.Personal);
  const [query, setQuery] = useState('');
  const [records, setRecords] = useState<ManagedMemoryRecord[]>([]);
  const [sessionTitles, setSessionTitles] = useState<ReadonlyMap<string, string>>(new Map());
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [editor, setEditor] = useState<MemoryEditor | null>(null);
  const [forgetTarget, setForgetTarget] = useState<ManagedMemoryRecord | null>(null);

  useEffect(() => {
    const nextPath = currentWorkspace?.path || workingDirectory.trim();
    if (nextPath) setSelectedWorkspacePath(nextPath);
  }, [currentWorkspace?.path, workingDirectory]);

  useEffect(() => {
    if (!selectedWorkspacePath && defaultWorkspacePath) {
      setSelectedWorkspacePath(defaultWorkspacePath);
    }
  }, [defaultWorkspacePath, selectedWorkspacePath]);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const nextRecords = await memoryService.list({ workingDirectory: selectedWorkspacePath });
      const sourceSessionIds = collectMemorySourceSessionIds(nextRecords);
      try {
        const resolvedTitles = sourceSessionIds.length
          ? await memoryService.resolveSessionTitles(sourceSessionIds)
          : [];
        setSessionTitles(
          new Map(resolvedTitles.map(item => [item.sessionId, item.title] as const)),
        );
      } catch (error) {
        setSessionTitles(new Map());
        console.warn('[ManagedMemory] Failed to resolve source session titles:', error);
      }
      setRecords(nextRecords);
    } catch (error) {
      showAppErrorToast(i18nService.t('managedMemoryLoadFailed'));
      console.error('[ManagedMemory] Failed to load memory projection:', error);
    } finally {
      setLoading(false);
    }
  }, [selectedWorkspacePath]);

  useEffect(() => {
    void load();
  }, [load]);

  const failedSyncCount = useMemo(() => countFailedSyncMemories(records), [records]);
  const candidates = useMemo(() => getPendingCandidateMemories(records), [records]);
  const totalInScope = useMemo(
    () => getScopedActiveMemories(records, activeScope, '').length,
    [activeScope, records],
  );
  const visibleMemories = useMemo(
    () => getScopedActiveMemories(records, activeScope, query),
    [activeScope, query, records],
  );

  const runAction = useCallback(
    async (id: string, action: () => Promise<unknown>, successKey: string) => {
      setBusyId(id);
      try {
        await action();
        showAppSuccessToast(i18nService.t(successKey));
        await load();
      } catch (error) {
        showAppErrorToast(i18nService.t('managedMemoryActionFailed'));
        console.error('[ManagedMemory] Memory action failed:', error);
      } finally {
        setBusyId(null);
      }
    },
    [load],
  );

  const handleRetry = async () => {
    setBusyId(OUTBOX_BUSY_ID);
    try {
      await memoryService.retryPending();
      await load();
    } catch (error) {
      showAppErrorToast(i18nService.t('managedMemoryRetryFailed'));
      console.error('[ManagedMemory] Failed to retry pending propagation:', error);
    } finally {
      setBusyId(null);
    }
  };

  const handleConfirm = useCallback(
    (record: ManagedMemoryRecord) => {
      void runAction(
        record.id,
        () => memoryService.confirmCandidate(record.id),
        'managedMemoryConfirmed',
      );
    },
    [runAction],
  );

  const handleDismiss = useCallback(
    (record: ManagedMemoryRecord) => {
      void runAction(
        record.id,
        () => memoryService.forget(record.id, false),
        'managedMemoryDismissed',
      );
    },
    [runAction],
  );

  const handleForgetConfirm = async () => {
    if (!forgetTarget) return;
    const target = forgetTarget;
    setForgetTarget(null);
    await runAction(
      target.id,
      () => memoryService.forget(target.id, true),
      'managedMemoryForgotten',
    );
  };

  const openCreateEditor = useCallback(
    () => setEditor({ record: null, draft: createEmptyDraft(activeScope) }),
    [activeScope],
  );

  const openEditEditor = useCallback((record: ManagedMemoryRecord) => {
    if (record.scope === MemoryScope.Session) return;
    setEditor({
      record,
      draft: {
        scope: record.scope,
        title: record.title,
        content: record.content,
      },
    });
  }, []);

  const handleRequestForget = useCallback((record: ManagedMemoryRecord) => {
    setForgetTarget(record);
  }, []);

  const handleClearSearch = useCallback(() => setQuery(''), []);

  const updateDraft = (patch: Partial<MemoryDraft>) => {
    setEditor(current =>
      current ? { ...current, draft: { ...current.draft, ...patch } } : current,
    );
  };

  const handleSaveEditor = async () => {
    if (!editor) return;
    const content = editor.draft.content.trim();
    if (!content) return;
    const title = deriveMemoryTitle(editor.draft.title, content);
    setBusyId(EDITOR_BUSY_ID);
    try {
      if (editor.record) {
        const kind =
          editor.record.kind === MemoryKind.Decision ? MemoryKind.Decision : MemoryKind.Preference;
        await memoryService.updateManual({
          id: editor.record.id,
          workingDirectory: selectedWorkspacePath,
          title,
          content,
          kind,
          sensitivity: editor.record.sensitivity,
        });
        showAppSuccessToast(i18nService.t('managedMemoryUpdated'));
      } else {
        const kind =
          editor.draft.scope === MemoryScope.Project ? MemoryKind.Decision : MemoryKind.Preference;
        await memoryService.createManual({
          workingDirectory: selectedWorkspacePath,
          scope: editor.draft.scope,
          title,
          content,
          kind,
          sensitivity: MemorySensitivity.Normal,
        });
        showAppSuccessToast(i18nService.t('managedMemoryCreated'));
      }
      setEditor(null);
      await load();
    } catch (error) {
      showAppErrorToast(i18nService.t('managedMemorySaveFailed'));
      console.error('[ManagedMemory] Failed to save manual memory:', error);
    } finally {
      setBusyId(null);
    }
  };

  const scopeTabItems = [
    { value: ManagedMemoryTab.Personal, label: i18nService.t('managedMemoryScopePersonal') },
    { value: ManagedMemoryTab.Project, label: i18nService.t('managedMemoryScopeProject') },
  ];

  const showWorkspaceSelector =
    activeScope === ManagedMemoryTab.Project && workspaceOptions.length > 1;
  const showSearch = totalInScope > 0 || query.length > 0;

  return (
    <>
      <div className="flex flex-col gap-6">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <p className="max-w-xl text-sm leading-relaxed text-muted-foreground">
            {i18nService.t('managedMemoryDescription')}
          </p>
          <Button
            type="button"
            size="default"
            onClick={openCreateEditor}
            disabled={busyId !== null}
          >
            <Plus data-icon="inline-start" />
            {i18nService.t('managedMemoryCreate')}
          </Button>
        </div>

        {failedSyncCount > 0 && (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-card px-4 py-3">
            <div className="flex min-w-0 items-center gap-2 text-sm text-muted-foreground">
              <AlertCircle aria-hidden="true" className="size-4 shrink-0" />
              <span>
                {i18nService
                  .t('managedMemoryRetryBanner')
                  .replace('{count}', String(failedSyncCount))}
              </span>
            </div>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => void handleRetry()}
              disabled={busyId !== null}
            >
              <RefreshCw data-icon="inline-start" />
              {i18nService.t('managedMemoryRetryPending')}
            </Button>
          </div>
        )}

        <MemoryCandidateStrip
          candidates={candidates}
          sessionTitles={sessionTitles}
          busy={busyId !== null}
          onConfirm={handleConfirm}
          onDismiss={handleDismiss}
        />

        <div className="flex flex-col gap-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2.5">
              <FluidTabs
                aria-label={i18nService.t('managedMemoryFieldScope')}
                value={activeScope}
                onValueChange={setActiveScope}
                items={scopeTabItems}
              />
              {showWorkspaceSelector && (
                <Select
                  value={selectedWorkspacePath}
                  onValueChange={value => value && setSelectedWorkspacePath(value)}
                >
                  <SelectTrigger
                    className="w-48"
                    aria-label={i18nService.t('managedMemoryWorkspaceLabel')}
                  >
                    <SelectValue placeholder={i18nService.t('managedMemoryWorkspaceEmpty')}>
                      {selectedWorkspace?.name}
                    </SelectValue>
                  </SelectTrigger>
                  <SelectContent align="start" className="max-w-sm">
                    <SelectGroup>
                      {workspaceOptions.map(workspace => (
                        <SelectItem key={workspace.id} value={workspace.path}>
                          <span className="flex min-w-0 flex-col items-start">
                            <span className="max-w-xs truncate">{workspace.name}</span>
                            <span className="max-w-xs truncate text-xs text-muted-foreground">
                              {workspace.path}
                            </span>
                          </span>
                        </SelectItem>
                      ))}
                    </SelectGroup>
                  </SelectContent>
                </Select>
              )}
            </div>
            {showSearch && (
              <InputGroup className="w-full sm:w-56">
                <InputGroupAddon>
                  <Search />
                </InputGroupAddon>
                <InputGroupInput
                  type="search"
                  value={query}
                  onChange={event => setQuery(event.target.value)}
                  placeholder={i18nService.t('managedMemorySearchPlaceholder')}
                  aria-label={i18nService.t('managedMemorySearchPlaceholder')}
                />
              </InputGroup>
            )}
          </div>

          <MemoryRecordList
            scope={activeScope}
            records={visibleMemories}
            totalInScope={totalInScope}
            sessionTitles={sessionTitles}
            loading={loading}
            busy={busyId !== null}
            onCreate={openCreateEditor}
            onEdit={openEditEditor}
            onForget={handleRequestForget}
            onClearSearch={handleClearSearch}
          />
        </div>
      </div>

      <MemoryEditorDialog
        editor={editor}
        busy={busyId === EDITOR_BUSY_ID}
        onClose={() => setEditor(null)}
        onChange={updateDraft}
        onSave={() => void handleSaveEditor()}
      />

      <DestructiveConfirmDialog
        open={forgetTarget !== null}
        title={i18nService.t('managedMemoryForgetTitle')}
        description={i18nService.t('managedMemoryForgetDescription')}
        cancelLabel={i18nService.t('cancel')}
        confirmLabel={i18nService.t('managedMemoryForgetAction')}
        onCancel={() => setForgetTarget(null)}
        onConfirm={() => void handleForgetConfirm()}
      />
    </>
  );
}

function MemoryEditorDialog(props: {
  editor: MemoryEditor | null;
  busy: boolean;
  onClose: () => void;
  onChange: (patch: Partial<MemoryDraft>) => void;
  onSave: () => void;
}) {
  const { editor, busy, onClose, onChange, onSave } = props;
  const draft = editor?.draft ?? createEmptyDraft(ManagedMemoryTab.Personal);
  const valid = Boolean(draft.content.trim());
  const isEditing = Boolean(editor?.record);

  return (
    <Dialog open={editor !== null} onOpenChange={open => !open && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>
            {isEditing
              ? i18nService.t('managedMemoryEditTitle')
              : i18nService.t('managedMemoryCreateTitle')}
          </DialogTitle>
          <DialogDescription>{i18nService.t('managedMemoryEditorDescription')}</DialogDescription>
        </DialogHeader>
        <FieldGroup className="gap-5 py-2">
          <Field>
            <FieldLabel htmlFor="managed-memory-content">
              {i18nService.t('managedMemoryFieldContent')}
            </FieldLabel>
            <Textarea
              id="managed-memory-content"
              rows={5}
              className="min-h-[120px] resize-none"
              value={draft.content}
              onChange={event => onChange({ content: event.target.value })}
              placeholder={i18nService.t('managedMemoryContentPlaceholder')}
              autoFocus
            />
          </Field>
          <Field>
            <FieldLabel htmlFor="managed-memory-title">
              {i18nService.t('managedMemoryFieldTitle')}
            </FieldLabel>
            <Input
              id="managed-memory-title"
              value={draft.title}
              onChange={event => onChange({ title: event.target.value })}
              placeholder={i18nService.t('managedMemoryTitlePlaceholder')}
            />
          </Field>
        </FieldGroup>
        <DialogFooter surface={DialogFooterSurface.Seamless}>
          <Button
            type="button"
            variant="ghost"
            className="theme-confirm-cancel"
            onClick={onClose}
            disabled={busy}
          >
            {i18nService.t('cancel')}
          </Button>
          <Button type="button" onClick={onSave} disabled={!valid || busy}>
            {busy && <Spinner data-icon="inline-start" />}
            {i18nService.t('save')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
