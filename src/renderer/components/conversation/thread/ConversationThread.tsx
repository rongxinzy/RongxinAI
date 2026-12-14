import {
  TURN_NAVIGATOR_MIN_TURNS,
  TurnNavigator,
  type TurnNavigatorItem,
} from '@shared/components/conversation';
import { Button } from '@shared/components/ui/button';
import { cn } from '@shared/lib/utils';
import { useVirtualizer } from '@tanstack/react-virtual';
import { ArrowDown } from 'lucide-react';
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';

import { i18nService } from '../../../services/i18n';
import type {
  CoworkMessage,
  CoworkPermissionRequest,
  CoworkPermissionResult,
} from '../../../types/cowork';
import type { Skill } from '../../../types/skill';
import CoworkPermissionModal from '../../cowork/CoworkPermissionModal';
import { getSettledAnswerSplit, getSettledProcessGroupId } from '../model/settledAnswer';
import type { ConversationTurn } from '../model/types';
import { TurnView } from './TurnView';

const CHAT_SCROLL_END_THRESHOLD = 80;
const TURN_NAVIGATOR_END_THRESHOLD = 2;
const CHAT_INITIAL_VIEWPORT = { width: 800, height: 600 };
const MESSAGE_ANCHOR_SELECTOR = '[data-conversation-anchor]';

type ReadingAnchor = {
  id: string;
  top: number;
  groupId?: string;
  standaloneToolOpen?: boolean;
};

type HistoryGroupReveal = {
  sessionId: string | undefined;
  messagesOffset: number;
  turnId: string;
  groupId: string;
  anchor: ReadingAnchor;
};

class HistoryReadingPosition extends React.Component<{
  children: React.ReactNode;
  scrollElement: HTMLDivElement | null;
  sessionId: string | undefined;
  messagesOffset: number;
  firstTurn: ConversationTurn | undefined;
  isReadingHistory: () => boolean;
  pendingAnchor: React.RefObject<ReadingAnchor | null>;
}> {
  getSnapshotBeforeUpdate(
    previous: Readonly<HistoryReadingPosition['props']>,
  ): ReadingAnchor | null {
    const { scrollElement, sessionId, messagesOffset, firstTurn, isReadingHistory } = this.props;
    const oldFirstTurn = previous.firstTurn;
    if (
      !scrollElement ||
      sessionId !== previous.sessionId ||
      messagesOffset >= previous.messagesOffset ||
      !oldFirstTurn ||
      oldFirstTurn.userMessage ||
      oldFirstTurn.id === firstTurn?.id ||
      !isReadingHistory()
    ) {
      return null;
    }

    // The visible message can move within the partial turn even when its row is reused.
    const row = scrollElement.querySelector(`[data-turn-id="${CSS.escape(oldFirstTurn.id)}"]`);
    const viewport = scrollElement.getBoundingClientRect();
    for (const element of row?.querySelectorAll<HTMLElement>(MESSAGE_ANCHOR_SELECTOR) ?? []) {
      const { top, bottom } = element.getBoundingClientRect();
      if (bottom > viewport.top && top < viewport.bottom && element.dataset.conversationAnchor) {
        const header = element
          .closest('.theme-conversation-steps')
          ?.querySelector<HTMLElement>(MESSAGE_ANCHOR_SELECTOR);
        return {
          id: element.dataset.conversationAnchor,
          top: top - viewport.top,
          groupId: header?.dataset.conversationAnchor,
          standaloneToolOpen:
            !header && element.hasAttribute('data-tool-name')
              ? element.querySelector('button[aria-expanded]')?.getAttribute('aria-expanded') ===
                'true'
              : undefined,
        };
      }
    }
    return null;
  }

  componentDidUpdate(
    _previous: Readonly<HistoryReadingPosition['props']>,
    _state: unknown,
    anchor: ReadingAnchor | null,
  ) {
    this.props.pendingAnchor.current = anchor;
  }

  render() {
    return (
      <div className="mx-auto w-full max-w-[calc(46rem+2rem)] px-4">{this.props.children}</div>
    );
  }
}

const estimateTurnHeight = (turn: ConversationTurn | undefined): number => {
  if (!turn) return 220;
  let height = turn.userMessage ? 84 : 24;
  const settledSplit = getSettledAnswerSplit(turn);
  if (settledSplit) {
    // Collapsed summary line plus the final answer; matches the settled render.
    height += 52;
    height += Math.max(
      72,
      Math.min(960, Math.ceil(settledSplit.finalPart.message.content.length / 4)),
    );
    height += settledSplit.errorNotices.length * 72;
  } else {
    for (const part of turn.parts) {
      if (part.kind === 'reasoning') {
        height += 52;
      } else if (part.kind === 'text') {
        height += Math.max(72, Math.min(960, Math.ceil(part.message.content.length / 4)));
      } else if (part.kind === 'tool' || part.kind === 'tool_group') {
        height += 52;
      } else {
        height += 72;
      }
    }
  }
  if (turn.deliverables.length > 0) height += 116;
  return Math.max(96, height);
};

interface ConversationThreadProps {
  sessionId?: string;
  messagesOffset?: number;
  turns: ConversationTurn[];
  skills: Skill[];
  cwd?: string;
  isExporting?: boolean;
  scrollContainerRef: React.RefObject<HTMLDivElement | null>;
  unmatchedPermission?: CoworkPermissionRequest | null;
  onRespondToPermission?: (result: CoworkPermissionResult) => void | Promise<void>;
  onRespondToQuestion?: (result: CoworkPermissionResult) => void | Promise<void>;
  onReEdit?: (message: CoworkMessage) => void;
  onInitialScrollReady?: () => void;
}

/**
 * Virtualized scrollable transcript powered exclusively by TanStack Virtual's
 * native chat mode (`anchorTo: 'end'`, `followOnAppend: true`), with a static
 * full-DOM path reserved strictly for long-screenshot export.
 */
export const ConversationThread: React.FC<ConversationThreadProps> = ({
  sessionId,
  messagesOffset = 0,
  turns,
  skills,
  cwd,
  isExporting = false,
  scrollContainerRef,
  unmatchedPermission = null,
  onRespondToPermission,
  onRespondToQuestion,
  onReEdit,
  onInitialScrollReady,
}) => {
  const threadRootRef = useRef<HTMLDivElement>(null);
  const [scrollElement, setScrollElement] = useState<HTMLDivElement | null>(null);
  const [hasTopScrollFade, setHasTopScrollFade] = useState(false);
  const [readingTurnIndex, setReadingTurnIndex] = useState<number>();
  const showTurnNavigator = turns.length >= TURN_NAVIGATOR_MIN_TURNS;
  const historyPositionRef = useRef<{
    sessionId: string | undefined;
    messagesOffset: number;
    readingHistory: boolean;
  } | null>(null);
  const readingAnchorRef = useRef<ReadingAnchor | null>(null);
  const revealObserverRef = useRef<ResizeObserver | null>(null);
  const [historyReveal, setHistoryReveal] = useState<HistoryGroupReveal | null>(null);
  const currentReveal =
    historyReveal?.sessionId === sessionId && historyReveal?.messagesOffset === messagesOffset
      ? historyReveal
      : null;
  const firstTurn = turns[0];
  const firstPart = firstTurn?.userMessage ? undefined : firstTurn?.parts[0];
  const partialTurnId = turns.length === 1 && firstPart ? firstTurn?.id : undefined;
  // A settled partial turn renders one collapsed process group; its key is the
  // anchor the reading-position restore must keep stable across prepends.
  const leadingSettledGroupId =
    firstTurn && !firstTurn.userMessage && getSettledAnswerSplit(firstTurn)
      ? getSettledProcessGroupId(firstTurn.id)
      : undefined;
  const leadingGroupId = firstPart?.kind === 'tool_group' ? firstPart.id : undefined;
  const leadingPartId = firstPart?.kind === 'tool_group' ? firstPart.parts[0]?.id : firstPart?.id;
  const [historyKeys, setHistoryKeys] = useState(() => ({
    sessionId,
    messagesOffset,
    partialTurnId,
    leadingSettledGroupId,
    leadingGroupId,
    leadingPartId,
    continuedTurnId: undefined as string | undefined,
    joinedGroup: undefined as { id: string; turnId: string; stepId: string } | undefined,
    turnKeys: new Map<string, string>(),
    expansionKeys: new Map<string, string>(),
  }));
  if (
    historyKeys.sessionId !== sessionId ||
    historyKeys.messagesOffset !== messagesOffset ||
    historyKeys.partialTurnId !== partialTurnId ||
    historyKeys.leadingSettledGroupId !== leadingSettledGroupId ||
    historyKeys.leadingGroupId !== leadingGroupId ||
    historyKeys.leadingPartId !== leadingPartId
  ) {
    let { turnKeys, expansionKeys } = historyKeys;
    let continuedTurnId: string | undefined;
    let joinedGroup: typeof historyKeys.joinedGroup;
    if (historyKeys.sessionId !== sessionId) {
      expansionKeys = new Map();
      turnKeys = new Map();
    } else if (messagesOffset > historyKeys.messagesOffset) {
      turnKeys = new Map();
    } else if (messagesOffset < historyKeys.messagesOffset && historyKeys.leadingPartId) {
      for (const turn of turns) {
        const continuation = turn.parts.find(part =>
          part.kind === 'tool_group'
            ? part.parts.some(step => step.id === historyKeys.leadingPartId)
            : part.id === historyKeys.leadingPartId,
        );
        if (!continuation) continue;
        // Keep multi-turn prepends on the existing anchor path.
        const oldTurnId = historyKeys.partialTurnId;
        if (turns.length === 1 && oldTurnId && oldTurnId !== turn.id) {
          continuedTurnId = turn.id;
          turnKeys = new Map(turnKeys);
          turnKeys.set(turn.id, turnKeys.get(oldTurnId) ?? oldTurnId);
          turnKeys.delete(oldTurnId);
        }
        const oldSettledGroupId = historyKeys.leadingSettledGroupId;
        if (oldSettledGroupId) {
          const nextSettledGroupId = getSettledProcessGroupId(turn.id);
          if (nextSettledGroupId !== oldSettledGroupId) {
            expansionKeys = new Map(expansionKeys);
            expansionKeys.set(
              nextSettledGroupId,
              expansionKeys.get(oldSettledGroupId) ?? oldSettledGroupId,
            );
            expansionKeys.delete(oldSettledGroupId);
          }
        }
        const oldGroupId = historyKeys.leadingGroupId;
        if (oldGroupId && continuation.kind === 'tool_group' && continuation.id !== oldGroupId) {
          expansionKeys = new Map(expansionKeys);
          expansionKeys.set(continuation.id, expansionKeys.get(oldGroupId) ?? oldGroupId);
          expansionKeys.delete(oldGroupId);
        } else if (!oldGroupId && continuation.kind === 'tool_group') {
          joinedGroup = { id: continuation.id, turnId: turn.id, stepId: historyKeys.leadingPartId };
        }
        break;
      }
    }
    setHistoryKeys({
      sessionId,
      messagesOffset,
      partialTurnId,
      leadingSettledGroupId,
      leadingGroupId,
      leadingPartId,
      continuedTurnId,
      joinedGroup,
      turnKeys,
      expansionKeys,
    });
  }

  const attachScrollElement = useCallback(
    (node: HTMLDivElement | null) => {
      scrollContainerRef.current = node;
      setScrollElement(node);
    },
    [scrollContainerRef],
  );

  const virtualizer = useVirtualizer({
    count: turns.length,
    getScrollElement: () => scrollElement,
    getItemKey: index => {
      const id = turns[index]?.id;
      return id === undefined ? index : (historyKeys.turnKeys.get(id) ?? id);
    },
    estimateSize: index => estimateTurnHeight(turns[index]),
    overscan: 4,
    initialRect: CHAT_INITIAL_VIEWPORT,
    anchorTo: 'end',
    followOnAppend: true,
    scrollEndThreshold: CHAT_SCROLL_END_THRESHOLD,
    enabled: !isExporting,
  });
  const virtualItems = virtualizer.getVirtualItems();
  const totalSize = virtualizer.getTotalSize();
  const viewportHeight = virtualizer.scrollRect?.height;

  const updateReadingTurn = useCallback(() => {
    if (!showTurnNavigator || isExporting || !scrollElement) return;
    const { scrollTop, scrollHeight, clientHeight } = scrollElement;
    const atEnd = scrollHeight - clientHeight - scrollTop <= TURN_NAVIGATOR_END_THRESHOLD;
    setReadingTurnIndex(
      atEnd ? turns.length - 1 : virtualizer.getVirtualItemForOffset(scrollTop)?.index,
    );
  }, [isExporting, scrollElement, showTurnNavigator, turns.length, virtualizer]);

  useEffect(() => {
    if (isExporting || !scrollElement) {
      setHasTopScrollFade(false);
      return;
    }
    const updateScrollIndicators = () => {
      const next = scrollElement.scrollTop > 4;
      setHasTopScrollFade(prev => (prev === next ? prev : next));
      updateReadingTurn();
    };
    updateScrollIndicators();
    scrollElement.addEventListener('scroll', updateScrollIndicators, { passive: true });
    return () => scrollElement.removeEventListener('scroll', updateScrollIndicators);
  }, [isExporting, scrollElement, sessionId, updateReadingTurn]);

  const isReadingHistory = () => {
    const current = historyPositionRef.current;
    return Boolean(current && current.sessionId === sessionId && current.readingHistory);
  };

  const stopRevealObserver = useCallback(() => {
    revealObserverRef.current?.disconnect();
    revealObserverRef.current = null;
  }, []);

  useEffect(() => stopRevealObserver, [stopRevealObserver]);

  const markReadingHistory = useCallback(() => {
    stopRevealObserver();
    const current = historyPositionRef.current;
    if (current && current.sessionId === sessionId) current.readingHistory = true;
  }, [sessionId, stopRevealObserver]);

  useLayoutEffect(() => {
    if (isExporting || !scrollElement || turns.length === 0) {
      stopRevealObserver();
      return;
    }
    const anchor = currentReveal?.anchor ?? readingAnchorRef.current;
    readingAnchorRef.current = null;
    if (historyReveal) setHistoryReveal(null);
    const previous = historyPositionRef.current;
    if (!previous || previous.sessionId !== sessionId) {
      stopRevealObserver();
      historyPositionRef.current = { sessionId, messagesOffset, readingHistory: false };
      virtualizer.scrollToEnd({ behavior: 'auto' });
      onInitialScrollReady?.();
    } else if (messagesOffset < previous.messagesOffset || currentReveal) {
      stopRevealObserver();
      previous.messagesOffset = messagesOffset;
      if (!currentReveal && historyKeys.continuedTurnId) {
        const row = scrollElement.querySelector(
          `[data-turn-id="${CSS.escape(historyKeys.continuedTurnId)}"]`,
        )?.parentElement;
        if (row) {
          // Replace the cached height before positioning against the reused row.
          const index = virtualizer.indexFromElement(row);
          if (index >= 0) virtualizer.resizeItem(index, row.offsetHeight);
        }
      }
      if (!previous.readingHistory) {
        virtualizer.scrollToEnd({ behavior: 'auto' });
      } else if (anchor) {
        const matchedStep = scrollElement.querySelector(
          `[data-conversation-anchor="${CSS.escape(anchor.id)}"]`,
        );
        const step = matchedStep?.getClientRects().length ? matchedStep : null;
        const joinedGroup =
          historyKeys.joinedGroup?.stepId === anchor.id ? historyKeys.joinedGroup : undefined;
        if (!step && joinedGroup && anchor.standaloneToolOpen && !currentReveal) {
          // Restore against the tool details after the new group has opened.
          setHistoryReveal({
            sessionId,
            messagesOffset,
            turnId: joinedGroup.turnId,
            groupId: joinedGroup.id,
            anchor,
          });
          return;
        }
        let groupAnchorId = anchor.groupId;
        const groupId = currentReveal?.groupId ?? joinedGroup?.id;
        if (groupId) groupAnchorId = historyKeys.expansionKeys.get(groupId) ?? groupId;
        const element =
          step ??
          (groupAnchorId &&
            scrollElement.querySelector(
              `[data-conversation-anchor="${CSS.escape(groupAnchorId)}"]`,
            ));
        if (element) {
          const row = element.closest('[data-turn-id]')?.parentElement;
          const restore = () => {
            const offset =
              element.getBoundingClientRect().top - scrollElement.getBoundingClientRect().top;
            virtualizer.scrollToOffset(scrollElement.scrollTop + offset - anchor.top);
          };
          if (row) {
            const index = virtualizer.indexFromElement(row);
            if (
              index >= 0 &&
              (currentReveal ||
                !virtualizer.itemSizeCache.has(virtualizer.options.getItemKey(index)))
            ) {
              // Measure the replacement before restoring the anchor so its first resize cannot move it again.
              virtualizer.resizeItem(index, row.offsetHeight);
            }
            if (currentReveal && index >= 0 && typeof ResizeObserver !== 'undefined') {
              const height = row.offsetHeight;
              // Nested tool details can finish mounting after the group first opens.
              const observer = new ResizeObserver(() => {
                const size = row.offsetHeight;
                if (revealObserverRef.current !== observer || size === height) return;
                stopRevealObserver();
                if (!element.isConnected) return;
                virtualizer.resizeItem(virtualizer.indexFromElement(row), size);
                restore();
              });
              revealObserverRef.current = observer;
              observer.observe(row);
            }
          }
          restore();
        }
      }
    } else {
      if (previous.messagesOffset !== messagesOffset) stopRevealObserver();
      previous.messagesOffset = messagesOffset;
    }
  }, [
    currentReveal,
    historyKeys.continuedTurnId,
    historyKeys.expansionKeys,
    historyKeys.joinedGroup,
    historyReveal,
    isExporting,
    messagesOffset,
    onInitialScrollReady,
    scrollElement,
    sessionId,
    stopRevealObserver,
    turns.length,
    virtualizer,
  ]);

  // Measurements and history restoration can change the reading turn without a scroll event.
  useLayoutEffect(updateReadingTurn, [
    sessionId,
    totalSize,
    updateReadingTurn,
    viewportHeight,
    virtualItems,
  ]);

  const navigatorItems = useMemo<TurnNavigatorItem[]>(
    () =>
      turns.map(turn => {
        const promptPreview = turn.userMessage?.content?.trim().replace(/\s+/g, ' ');
        const label = promptPreview
          ? promptPreview.replace(/^(.{80}).+$/u, '$1…')
          : i18nService.t('coworkTurnJumpLabel').replace('{index}', String(turn.index + 1));

        const state: TurnNavigatorItem['state'] = turn.hasApproval
          ? 'approval'
          : turn.hasError
            ? 'error'
            : turn.isStreaming
              ? 'streaming'
              : 'idle';

        return { id: turn.id, index: turn.index, label, state };
      }),
    [turns],
  );

  const handleSelectTurn = useCallback(
    (_turnId: string, index: number) => {
      if (isExporting) {
        const target = threadRootRef.current?.querySelector<HTMLElement>(
          `[data-turn-index="${index}"]`,
        );
        target?.scrollIntoView({ behavior: 'smooth', block: 'start' });
        return;
      }
      markReadingHistory();
      virtualizer.scrollToIndex(index, { align: 'start', behavior: 'smooth' });
    },
    [isExporting, markReadingHistory, virtualizer],
  );

  const activeTurnId =
    turns[isExporting ? turns.length - 1 : (readingTurnIndex ?? turns.length - 1)]?.id;
  const showScrollToBottom = !isExporting && turns.length > 0 && !virtualizer.isAtEnd();

  return (
    <div
      ref={threadRootRef}
      role="log"
      className="relative grid h-full min-h-0 flex-1 grid-cols-1 grid-rows-[minmax(0,1fr)_auto] overflow-hidden"
    >
      <div
        ref={attachScrollElement}
        onWheelCapture={event => {
          stopRevealObserver();
          if (event.deltaY < 0) markReadingHistory();
        }}
        onTouchMoveCapture={markReadingHistory}
        onKeyDownCapture={event => {
          stopRevealObserver();
          if (
            ['ArrowUp', 'PageUp', 'Home'].includes(event.key) ||
            (event.key === ' ' && event.shiftKey)
          ) {
            markReadingHistory();
          }
        }}
        onPointerDownCapture={event => {
          stopRevealObserver();
          const viewport = event.currentTarget;
          if (
            viewport.offsetWidth > viewport.clientWidth &&
            event.clientX >= viewport.getBoundingClientRect().left + viewport.clientWidth
          ) {
            markReadingHistory();
          }
        }}
        className={cn(
          'cowork-conversation-scroll relative col-start-1 row-start-1 min-h-0 overflow-y-auto pt-4',
          showTurnNavigator && 'xl:px-6',
        )}
        style={{ overflowAnchor: 'none' }}
      >
        {isExporting ? (
          <div className="mx-auto w-full max-w-[calc(46rem+2rem)] px-4">
            {turns.map(turn => (
              <TurnView
                key={turn.id}
                turn={turn}
                skills={skills}
                cwd={cwd}
                forceExpand
                onReEdit={onReEdit}
                onRespondToPermission={onRespondToPermission}
                onRespondToQuestion={onRespondToQuestion}
              />
            ))}
          </div>
        ) : (
          <HistoryReadingPosition
            scrollElement={scrollElement}
            sessionId={sessionId}
            messagesOffset={messagesOffset}
            firstTurn={firstTurn}
            isReadingHistory={isReadingHistory}
            pendingAnchor={readingAnchorRef}
          >
            <div className="relative w-full" style={{ height: `${totalSize}px` }}>
              {virtualItems.map(virtualRow => {
                const turn = turns[virtualRow.index];
                if (!turn) return null;
                const deferOffscreen = !turn.isStreaming && virtualRow.index < turns.length - 2;
                return (
                  <div
                    key={virtualRow.key}
                    data-index={virtualRow.index}
                    ref={virtualizer.measureElement}
                    className="absolute top-0 left-0 w-full"
                    style={{ transform: `translateY(${virtualRow.start}px)` }}
                  >
                    <TurnView
                      turn={turn}
                      groupExpansionKeys={historyKeys.expansionKeys}
                      revealHistoryGroupId={
                        currentReveal?.turnId === turn.id ? currentReveal.groupId : undefined
                      }
                      skills={skills}
                      cwd={cwd}
                      deferOffscreen={deferOffscreen}
                      onReEdit={onReEdit}
                      onRespondToPermission={onRespondToPermission}
                      onRespondToQuestion={onRespondToQuestion}
                    />
                  </div>
                );
              })}
            </div>
          </HistoryReadingPosition>
        )}
      </div>

      {!isExporting && turns.length > 0 ? (
        <>
          <div
            aria-hidden="true"
            className={cn(
              'theme-conversation-scroll-fade theme-conversation-scroll-fade-top pointer-events-none absolute inset-x-0 top-0 z-10',
              hasTopScrollFade ? 'opacity-100' : 'opacity-0',
            )}
          />
          <div
            aria-hidden="true"
            className={cn(
              'theme-conversation-scroll-fade theme-conversation-scroll-fade-bottom pointer-events-none absolute inset-x-0 bottom-0 z-10',
              showScrollToBottom ? 'opacity-100' : 'opacity-0',
            )}
          />
        </>
      ) : null}

      {unmatchedPermission && onRespondToPermission ? (
        <div className="col-start-1 row-start-2 px-3 pt-3">
          <div className="mx-auto w-full max-w-[46rem] min-w-[320px]">
            <CoworkPermissionModal
              permission={unmatchedPermission}
              onRespond={onRespondToPermission}
            />
          </div>
        </div>
      ) : null}

      {showScrollToBottom ? (
        <Button
          type="button"
          variant="secondary"
          size="icon"
          aria-label="Scroll to bottom"
          onClick={() => {
            stopRevealObserver();
            virtualizer.scrollToEnd({ behavior: 'smooth' });
          }}
          className="theme-page-conversation-button-variant-1 absolute bottom-4 left-[50%] z-10 translate-x-[-50%]"
        >
          <ArrowDown className="size-4" />
        </Button>
      ) : null}

      {showTurnNavigator ? (
        <div className="pointer-events-none absolute inset-y-4 right-2 z-10 col-start-1 col-end-2 row-start-1 row-end-2 flex items-center">
          <TurnNavigator
            className="pointer-events-auto"
            label={i18nService.t('coworkConversationTurns')}
            items={navigatorItems}
            activeTurnId={activeTurnId}
            onSelectTurn={handleSelectTurn}
          />
        </div>
      ) : null}
    </div>
  );
};
