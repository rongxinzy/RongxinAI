import type { ConversationTurn, NoticeTurnPart, TextTurnPart, TurnPart } from './types';

/** Prefix of the settled process group id; doubles as its scroll anchor id. */
export const SETTLED_PROCESS_GROUP_PREFIX = 'settled:';

export const getSettledProcessGroupId = (turnId: string): string =>
  `${SETTLED_PROCESS_GROUP_PREFIX}${turnId}`;

export interface SettledAnswerSplit {
  /** Last text part flagged as the turn's final answer. */
  finalPart: TextTurnPart;
  /** Remaining parts in original order, excluding the final answer and error notices. */
  processParts: TurnPart[];
  /** Terminal error notices stay visible outside the collapsed process group. */
  errorNotices: NoticeTurnPart[];
}

/**
 * Splits a settled turn into its final answer and the intermediate process that
 * collapses behind one summary line (DESIGN.md v6.2). Returns null while
 * streaming, while an approval/question is pending, without a final answer, or
 * when there is nothing to fold.
 */
export const getSettledAnswerSplit = (turn: ConversationTurn): SettledAnswerSplit | null => {
  if (!turn.isComplete || turn.hasApproval) return null;

  let finalPart: TextTurnPart | null = null;
  for (const part of turn.parts) {
    if (part.kind === 'text' && part.isFinalAnswer) finalPart = part;
  }
  if (!finalPart) return null;

  const processParts: TurnPart[] = [];
  const errorNotices: NoticeTurnPart[] = [];
  for (const part of turn.parts) {
    if (part === finalPart) continue;
    if (part.kind === 'notice' && part.isError) {
      errorNotices.push(part);
    } else {
      processParts.push(part);
    }
  }
  if (processParts.length === 0) return null;

  return { finalPart, processParts, errorNotices };
};
