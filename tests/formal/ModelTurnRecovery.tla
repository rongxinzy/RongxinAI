---- MODULE ModelTurnRecovery ----
EXTENDS Naturals

CONSTANTS MaxRetries, MaxCompactions, MaxTruncatedToolCalls
ASSUME MaxRetries \in Nat /\ MaxRetries > 0
ASSUME MaxCompactions \in Nat /\ MaxCompactions > 0
ASSUME MaxTruncatedToolCalls \in Nat /\ MaxTruncatedToolCalls > 0

Phases == {"Idle", "Streaming", "Retrying", "Compacting", "Completed", "Failed"}
TerminalPhases == {"Completed", "Failed"}
ErrorKinds == {"None", "InputTooLong", "OutputTruncated", "AuthError",
               "BillingError", "StreamInterrupted", "Unknown"}
KnownRootCauses == {"InputTooLong", "OutputTruncated", "AuthError",
                    "BillingError", "StreamInterrupted"}
DeterministicCauses == {"AuthError", "BillingError"}
Ceilings == {0, 8192}
TokenBudgets == {8192, 32768}

VARIABLES phase, rootCause, terminalKind, retries, compactions,
          truncatedToolStreak, learnedCeiling, sessionMaxTokens

vars == <<phase, rootCause, terminalKind, retries, compactions,
          truncatedToolStreak, learnedCeiling, sessionMaxTokens>>

Init ==
  /\ phase = "Idle"
  /\ rootCause = "None"
  /\ terminalKind = "None"
  /\ retries = 0
  /\ compactions = 0
  /\ truncatedToolStreak = 0
  /\ learnedCeiling = 0
  /\ sessionMaxTokens = 32768

StartTurn ==
  /\ phase = "Idle"
  /\ phase' = "Streaming"
  /\ rootCause' = "None"
  /\ terminalKind' = "None"
  /\ retries' = 0
  /\ compactions' = 0
  /\ truncatedToolStreak' = 0
  /\ UNCHANGED <<learnedCeiling, sessionMaxTokens>>

CompleteWithValidReply ==
  /\ phase = "Streaming"
  /\ rootCause = "None"
  /\ phase' = "Completed"
  /\ terminalKind' = "None"
  /\ UNCHANGED <<rootCause, retries, compactions, truncatedToolStreak,
                 learnedCeiling, sessionMaxTokens>>

\* Includes HTTP 200 JSON errors and 429 quota exhaustion: immediate terminal failure, 0 retries.
DeterministicAuthOrBillingError ==
  /\ phase = "Streaming"
  /\ \E cause \in DeterministicCauses :
       /\ phase' = "Failed"
       /\ rootCause' = cause
       /\ terminalKind' = cause
  /\ UNCHANGED <<retries, compactions, truncatedToolStreak,
                 learnedCeiling, sessionMaxTokens>>

\* Provider rejects max_tokens with 400/422: learns ceiling and syncs sessionMaxTokens atomically.
CeilingRejected400Or422 ==
  /\ phase = "Streaming"
  /\ learnedCeiling = 0
  /\ learnedCeiling' = 8192
  /\ sessionMaxTokens' = 8192
  /\ UNCHANGED <<phase, rootCause, terminalKind, retries, compactions,
                 truncatedToolStreak>>

TransientStreamError ==
  /\ phase \in {"Streaming", "Retrying"}
  /\ retries < MaxRetries
  /\ phase' = "Retrying"
  /\ rootCause' = "StreamInterrupted"
  /\ retries' = retries + 1
  /\ UNCHANGED <<terminalKind, compactions, truncatedToolStreak,
                 learnedCeiling, sessionMaxTokens>>

RetrySucceeds ==
  /\ phase = "Retrying"
  /\ phase' = "Streaming"
  /\ rootCause' = "None"
  /\ retries' = 0
  /\ UNCHANGED <<terminalKind, compactions, truncatedToolStreak,
                 learnedCeiling, sessionMaxTokens>>

RetryExhausted ==
  /\ phase = "Retrying"
  /\ retries = MaxRetries
  /\ phase' = "Failed"
  /\ terminalKind' = "StreamInterrupted"
  /\ UNCHANGED <<rootCause, retries, compactions, truncatedToolStreak,
                 learnedCeiling, sessionMaxTokens>>

TruncatedToolCallRecoverable ==
  /\ phase = "Streaming"
  /\ truncatedToolStreak < MaxTruncatedToolCalls - 1
  /\ truncatedToolStreak' = truncatedToolStreak + 1
  /\ UNCHANGED <<phase, rootCause, terminalKind, retries, compactions,
                 learnedCeiling, sessionMaxTokens>>

TruncatedToolCallBreakerTrips ==
  /\ phase = "Streaming"
  /\ truncatedToolStreak = MaxTruncatedToolCalls - 1
  /\ phase' = "Failed"
  /\ rootCause' = "OutputTruncated"
  /\ terminalKind' = "OutputTruncated"
  /\ truncatedToolStreak' = truncatedToolStreak + 1
  /\ UNCHANGED <<retries, compactions, learnedCeiling, sessionMaxTokens>>

ContextOverflowStartCompaction ==
  /\ phase = "Streaming"
  /\ compactions < MaxCompactions
  /\ phase' = "Compacting"
  /\ rootCause' = "InputTooLong"
  /\ compactions' = compactions + 1
  /\ UNCHANGED <<terminalKind, retries, truncatedToolStreak,
                 learnedCeiling, sessionMaxTokens>>

ContextOverflowExhausted ==
  /\ phase = "Streaming"
  /\ compactions = MaxCompactions
  /\ phase' = "Failed"
  /\ rootCause' = "InputTooLong"
  /\ terminalKind' = "InputTooLong"
  /\ UNCHANGED <<retries, compactions, truncatedToolStreak,
                 learnedCeiling, sessionMaxTokens>>

LengthStopStartCompaction ==
  /\ phase = "Streaming"
  /\ compactions < MaxCompactions
  /\ (learnedCeiling = 0 \/ sessionMaxTokens > learnedCeiling)
  /\ phase' = "Compacting"
  /\ rootCause' = "OutputTruncated"
  /\ compactions' = compactions + 1
  /\ UNCHANGED <<terminalKind, retries, truncatedToolStreak,
                 learnedCeiling, sessionMaxTokens>>

LengthStopExhausted ==
  /\ phase = "Streaming"
  /\ compactions = MaxCompactions
  /\ (learnedCeiling = 0 \/ sessionMaxTokens > learnedCeiling)
  /\ phase' = "Failed"
  /\ rootCause' = "OutputTruncated"
  /\ terminalKind' = "OutputTruncated"
  /\ UNCHANGED <<retries, compactions, truncatedToolStreak,
                 learnedCeiling, sessionMaxTokens>>

\* Already capped at the provider's learned ceiling: fail immediately with 0 wasted compactions.
LengthStopAtLearnedCeiling ==
  /\ phase = "Streaming"
  /\ learnedCeiling # 0
  /\ sessionMaxTokens <= learnedCeiling
  /\ phase' = "Failed"
  /\ rootCause' = "OutputTruncated"
  /\ terminalKind' = "OutputTruncated"
  /\ UNCHANGED <<retries, compactions, truncatedToolStreak,
                 learnedCeiling, sessionMaxTokens>>

CompactionSucceeds ==
  /\ phase = "Compacting"
  /\ phase' = "Streaming"
  /\ rootCause' = "None"
  /\ UNCHANGED <<terminalKind, retries, compactions, truncatedToolStreak,
                 learnedCeiling, sessionMaxTokens>>

CompactionFails ==
  /\ phase = "Compacting"
  /\ phase' = "Failed"
  /\ terminalKind' = IF rootCause \in KnownRootCauses THEN rootCause ELSE "Unknown"
  /\ UNCHANGED <<rootCause, retries, compactions, truncatedToolStreak,
                 learnedCeiling, sessionMaxTokens>>

UserAbort ==
  /\ phase \in {"Streaming", "Retrying", "Compacting"}
  /\ phase' = "Failed"
  /\ rootCause' = IF rootCause = "None" THEN "StreamInterrupted" ELSE rootCause
  /\ terminalKind' = IF rootCause \in KnownRootCauses THEN rootCause ELSE "StreamInterrupted"
  /\ UNCHANGED <<retries, compactions, truncatedToolStreak,
                 learnedCeiling, sessionMaxTokens>>

Quiesce ==
  /\ phase \in TerminalPhases
  /\ UNCHANGED vars

Next ==
  \/ StartTurn
  \/ CompleteWithValidReply
  \/ DeterministicAuthOrBillingError
  \/ CeilingRejected400Or422
  \/ TransientStreamError
  \/ RetrySucceeds
  \/ RetryExhausted
  \/ TruncatedToolCallRecoverable
  \/ TruncatedToolCallBreakerTrips
  \/ ContextOverflowStartCompaction
  \/ ContextOverflowExhausted
  \/ LengthStopStartCompaction
  \/ LengthStopExhausted
  \/ LengthStopAtLearnedCeiling
  \/ CompactionSucceeds
  \/ CompactionFails
  \/ UserAbort
  \/ Quiesce

Spec == Init /\ [][Next]_vars

TypeInvariant ==
  /\ phase \in Phases
  /\ rootCause \in ErrorKinds
  /\ terminalKind \in ErrorKinds
  /\ retries \in 0..MaxRetries
  /\ compactions \in 0..MaxCompactions
  /\ truncatedToolStreak \in 0..MaxTruncatedToolCalls
  /\ learnedCeiling \in Ceilings
  /\ sessionMaxTokens \in TokenBudgets

NoFalseComplete ==
  phase = "Completed" => terminalKind = "None" /\ rootCause = "None"

RootCauseNeverDegradesToUnknown ==
  rootCause \in KnownRootCauses /\ phase = "Failed" => terminalKind # "Unknown"

BudgetSynced ==
  learnedCeiling # 0 => sessionMaxTokens <= learnedCeiling

DeterministicErrorsNeverRetry ==
  rootCause \in DeterministicCauses => retries = 0

TruncatedToolCallsBounded ==
  truncatedToolStreak <= MaxTruncatedToolCalls

TerminalPhaseConsistent ==
  phase = "Failed" => terminalKind # "None"

====
