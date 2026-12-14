import type { RefObject } from 'react';
import { useSelector } from 'react-redux';
import { Button } from '@shared/components/ui/button';

import type { CoworkPermissionMode } from '../../../../shared/cowork/constants';
import { i18nService } from '../../../services/i18n';
import type { RootState } from '../../../store';
import {
  selectCurrentSession,
  selectIsSessionCompacting,
  selectIsStreaming,
  selectLoadingSessionId,
  selectRemoteManaged,
} from '../../../store/selectors/coworkSelectors';
import PendingMessageQueue from '../../cowork/PendingMessageQueue';
import type { CoworkPromptInputProps, CoworkPromptInputRef } from '../../cowork/promptInput/types';
import { ConversationComposer } from './ConversationComposer';

interface StageComposerProps {
  homeProps: CoworkPromptInputProps;
  inputRef: RefObject<CoworkPromptInputRef | null>;
  displayedSessionId: string | null;
  onContinue: CoworkPromptInputProps['onSubmit'];
  editDraftKey?: string;
  onCancelEdit: () => void;
  submittingEdit: boolean;
  sessionPermissionMode?: CoworkPermissionMode;
  onSessionPermissionModeChange: (mode: CoworkPermissionMode) => void;
  awaitingQuestion: boolean;
  awaitingPermission: boolean;
}

/** Home and session share this single component and ProseMirror document. */
export function StageComposer({
  homeProps,
  inputRef,
  displayedSessionId,
  onContinue,
  editDraftKey,
  onCancelEdit,
  submittingEdit,
  sessionPermissionMode,
  onSessionPermissionModeChange,
  awaitingQuestion,
  awaitingPermission,
}: StageComposerProps) {
  const currentSession = useSelector(selectCurrentSession);
  const loadingSessionId = useSelector(selectLoadingSessionId);
  const isStreaming = useSelector(selectIsStreaming);
  const isCompacting = useSelector((state: RootState) =>
    selectIsSessionCompacting(state, displayedSessionId),
  );
  const remoteManaged = useSelector(selectRemoteManaged);
  const switching = Boolean(
    displayedSessionId &&
    loadingSessionId === displayedSessionId &&
    currentSession?.id !== displayedSessionId,
  );
  const managed = Boolean(displayedSessionId && !switching && remoteManaged);
  const props: CoworkPromptInputProps = displayedSessionId
    ? {
        ...homeProps,
        onSubmit: onContinue,
        sessionId: displayedSessionId,
        editDraftKey,
        topAccessory:
          !switching && currentSession ? (
            <>
              {editDraftKey && (
                <div className="theme-conversation-notice mb-2 flex flex-wrap items-center justify-between gap-2">
                  <span role="status">{i18nService.t('coworkMessageEditing')}</span>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={onCancelEdit}
                    disabled={submittingEdit}
                  >
                    {i18nService.t('coworkCancelMessageEdit')}
                  </Button>
                </div>
              )}
              <PendingMessageQueue sessionId={currentSession.id} isStreaming={isStreaming} />
            </>
          ) : null,
        isStreaming: !switching && isStreaming,
        sessionContextPending: switching,
        disabled:
          !switching &&
          (managed ||
            awaitingQuestion ||
            awaitingPermission ||
            isCompacting ||
            Boolean(editDraftKey && (isStreaming || submittingEdit))),
        placeholder: i18nService.t(
          isCompacting
            ? 'coworkRunCompacting'
            : managed
              ? 'coworkRemoteManagedPlaceholder'
              : 'coworkContinuePlaceholder',
        ),
        remoteManaged: managed,
        showFolderSelector: false,
        onManageModels: managed ? undefined : homeProps.onManageModels,
        onManageSkills: managed ? undefined : homeProps.onManageSkills,
        onManageConnectors: managed ? undefined : homeProps.onManageConnectors,
        permissionMode: sessionPermissionMode,
        onPermissionModeChange: onSessionPermissionModeChange,
      }
    : homeProps;
  return <ConversationComposer {...props} ref={inputRef} />;
}
