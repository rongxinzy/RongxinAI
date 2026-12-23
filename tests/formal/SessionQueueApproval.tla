---- MODULE SessionQueueApproval ----
EXTENDS Naturals

Phases == {"Idle", "Continuing", "Running", "WaitingApproval",
           "Stopping", "Disposed"}
ActivePhases == {"Continuing", "Running", "WaitingApproval"}
BusyPhases == {"Continuing", "Running", "WaitingApproval", "Stopping"}
QuiescentPhases == {"Idle", "Disposed"}
ApprovalModes == {"Ask", "Auto", "AllowAll"}
RequestedModes == {"Inherit", "Ask", "Auto", "AllowAll"}
ApprovalIds == 1..2
MaxFollowUps == 2
TerminalOutcomes == {"None", "Completed", "Failed"}

ResolveContinueMode(currentMode, reqMode) ==
  IF reqMode = "Inherit" THEN currentMode ELSE reqMode

RestoreModeAfterExit(isUnattended, currentMode) ==
  IF isUnattended THEN "Ask" ELSE currentMode

VARIABLES phase, activeOwners, approvalMode, unattended, lastRunUnattended,
          pendingApproval, shownPrompt, queuedFollowUps, terminalOutcome,
          dualTerminal, executedAfterStop, confusedDeputy, allowAllLeaked

vars == <<phase, activeOwners, approvalMode, unattended, lastRunUnattended,
          pendingApproval, shownPrompt, queuedFollowUps, terminalOutcome,
          dualTerminal, executedAfterStop, confusedDeputy, allowAllLeaked>>

Init ==
  /\ phase = "Idle"
  /\ activeOwners = 0
  /\ approvalMode = "Ask"
  /\ unattended = FALSE
  /\ lastRunUnattended = FALSE
  /\ pendingApproval = 0
  /\ shownPrompt = 0
  /\ queuedFollowUps = 0
  /\ terminalOutcome = "None"
  /\ dualTerminal = FALSE
  /\ executedAfterStop = FALSE
  /\ confusedDeputy = FALSE
  /\ allowAllLeaked = FALSE

\* Foreground continue is admitted only while Idle with zero active owners.
BeginContinue ==
  /\ phase = "Idle"
  /\ activeOwners = 0
  /\ \E reqMode \in RequestedModes :
       /\ approvalMode' = ResolveContinueMode(approvalMode, reqMode)
       /\ allowAllLeaked' =
            (allowAllLeaked \/
              (reqMode = "Inherit" /\ lastRunUnattended /\ approvalMode = "AllowAll"))
  /\ phase' = "Continuing"
  /\ activeOwners' = 1
  /\ unattended' = FALSE
  /\ lastRunUnattended' = FALSE
  /\ pendingApproval' = 0
  /\ shownPrompt' = 0
  /\ queuedFollowUps' = 0
  /\ terminalOutcome' = "None"
  /\ UNCHANGED <<dualTerminal, executedAfterStop, confusedDeputy>>

\* Unattended/cron execution acquires sole ownership with isolated AllowAll mode.
BeginUnattendedRun ==
  /\ phase = "Idle"
  /\ activeOwners = 0
  /\ phase' = "Continuing"
  /\ activeOwners' = 1
  /\ approvalMode' = "AllowAll"
  /\ unattended' = TRUE
  /\ lastRunUnattended' = TRUE
  /\ pendingApproval' = 0
  /\ shownPrompt' = 0
  /\ queuedFollowUps' = 0
  /\ terminalOutcome' = "None"
  /\ UNCHANGED <<dualTerminal, executedAfterStop, confusedDeputy, allowAllLeaked>>

StartRunning ==
  /\ phase = "Continuing"
  /\ activeOwners = 1
  /\ phase' = "Running"
  /\ UNCHANGED <<activeOwners, approvalMode, unattended, lastRunUnattended,
                 pendingApproval, shownPrompt, queuedFollowUps, terminalOutcome,
                 dualTerminal, executedAfterStop, confusedDeputy, allowAllLeaked>>

\* Follow-up admission is allowed only during active Running turns with no pending prompt.
EnqueueFollowUp ==
  /\ phase = "Running"
  /\ pendingApproval = 0
  /\ queuedFollowUps < MaxFollowUps
  /\ queuedFollowUps' = queuedFollowUps + 1
  /\ UNCHANGED <<phase, activeOwners, approvalMode, unattended, lastRunUnattended,
                 pendingApproval, shownPrompt, terminalOutcome, dualTerminal,
                 executedAfterStop, confusedDeputy, allowAllLeaked>>

\* Tool approval binds pendingApproval and shownPrompt atomically to the same ID.
RequestApproval ==
  /\ phase = "Running"
  /\ approvalMode # "AllowAll"
  /\ pendingApproval = 0
  /\ shownPrompt = 0
  /\ \E id \in ApprovalIds :
       /\ pendingApproval' = id
       /\ shownPrompt' = id
  /\ phase' = "WaitingApproval"
  /\ UNCHANGED <<activeOwners, approvalMode, unattended, lastRunUnattended,
                 queuedFollowUps, terminalOutcome, dualTerminal,
                 executedAfterStop, confusedDeputy, allowAllLeaked>>

\* Concurrent second approval request is rejected without overwriting pendingApproval/shownPrompt.
ConcurrentApprovalRejected ==
  /\ phase = "WaitingApproval"
  /\ pendingApproval # 0
  /\ \E req2 \in ApprovalIds : req2 # pendingApproval
  /\ UNCHANGED vars

\* Approving the pending prompt verifies it matches what was shown and resumes Running.
ApprovePending ==
  /\ phase = "WaitingApproval"
  /\ pendingApproval # 0
  /\ phase' = "Running"
  /\ pendingApproval' = 0
  /\ shownPrompt' = 0
  /\ confusedDeputy' = (confusedDeputy \/ (pendingApproval # shownPrompt))
  /\ executedAfterStop' = (executedAfterStop \/ (phase \in {"Stopping", "Idle", "Disposed"}))
  /\ UNCHANGED <<activeOwners, approvalMode, unattended, lastRunUnattended,
                 queuedFollowUps, terminalOutcome, dualTerminal, allowAllLeaked>>

\* Denying a pending prompt clears approval and queue and terminates the turn cleanly.
DenyPendingAndStop ==
  /\ phase = "WaitingApproval"
  /\ pendingApproval # 0
  /\ terminalOutcome = "None"
  /\ phase' = "Idle"
  /\ activeOwners' = 0
  /\ approvalMode' = RestoreModeAfterExit(unattended, approvalMode)
  /\ unattended' = FALSE
  /\ pendingApproval' = 0
  /\ shownPrompt' = 0
  /\ queuedFollowUps' = 0
  /\ terminalOutcome' = "Failed"
  /\ dualTerminal' = (dualTerminal \/ (terminalOutcome # "None"))
  /\ UNCHANGED <<lastRunUnattended, executedAfterStop, confusedDeputy, allowAllLeaked>>

\* Global or per-session foreground downgrade from AllowAll to Ask takes effect immediately.
DowngradeApprovalMode ==
  /\ phase # "Disposed"
  /\ approvalMode = "AllowAll"
  /\ ~unattended
  /\ approvalMode' = "Ask"
  /\ UNCHANGED <<phase, activeOwners, unattended, lastRunUnattended,
                 pendingApproval, shownPrompt, queuedFollowUps, terminalOutcome,
                 dualTerminal, executedAfterStop, confusedDeputy, allowAllLeaked>>

DrainFollowUp ==
  /\ phase = "Running"
  /\ queuedFollowUps > 0
  /\ pendingApproval = 0
  /\ terminalOutcome = "None"
  /\ queuedFollowUps' = queuedFollowUps - 1
  /\ UNCHANGED <<phase, activeOwners, approvalMode, unattended, lastRunUnattended,
                 pendingApproval, shownPrompt, terminalOutcome, dualTerminal,
                 executedAfterStop, confusedDeputy, allowAllLeaked>>

SettleComplete ==
  /\ phase = "Running"
  /\ queuedFollowUps = 0
  /\ pendingApproval = 0
  /\ terminalOutcome = "None"
  /\ phase' = "Idle"
  /\ activeOwners' = 0
  /\ approvalMode' = RestoreModeAfterExit(unattended, approvalMode)
  /\ unattended' = FALSE
  /\ terminalOutcome' = "Completed"
  /\ dualTerminal' = (dualTerminal \/ (terminalOutcome # "None"))
  /\ UNCHANGED <<lastRunUnattended, pendingApproval, shownPrompt, queuedFollowUps,
                 executedAfterStop, confusedDeputy, allowAllLeaked>>

\* Terminal failure clears queued follow-ups and pending approvals so no second outcome fires.
FailTurn ==
  /\ phase \in {"Continuing", "Running"}
  /\ terminalOutcome = "None"
  /\ phase' = "Idle"
  /\ activeOwners' = 0
  /\ approvalMode' = RestoreModeAfterExit(unattended, approvalMode)
  /\ unattended' = FALSE
  /\ pendingApproval' = 0
  /\ shownPrompt' = 0
  /\ queuedFollowUps' = 0
  /\ terminalOutcome' = "Failed"
  /\ dualTerminal' = (dualTerminal \/ (terminalOutcome # "None"))
  /\ UNCHANGED <<lastRunUnattended, executedAfterStop, confusedDeputy, allowAllLeaked>>

\* UserStop clears queue, approvals, and unattended AllowAll before releasing ownership to Idle.
UserStop ==
  /\ phase \in ActivePhases
  /\ phase' = "Stopping"
  /\ approvalMode' = RestoreModeAfterExit(unattended, approvalMode)
  /\ unattended' = FALSE
  /\ pendingApproval' = 0
  /\ shownPrompt' = 0
  /\ queuedFollowUps' = 0
  /\ terminalOutcome' = "Failed"
  /\ dualTerminal' = (dualTerminal \/ (terminalOutcome # "None"))
  /\ UNCHANGED <<activeOwners, lastRunUnattended, executedAfterStop,
                 confusedDeputy, allowAllLeaked>>

FinishStop ==
  /\ phase = "Stopping"
  /\ phase' = "Idle"
  /\ activeOwners' = 0
  /\ UNCHANGED <<approvalMode, unattended, lastRunUnattended, pendingApproval,
                 shownPrompt, queuedFollowUps, terminalOutcome, dualTerminal,
                 executedAfterStop, confusedDeputy, allowAllLeaked>>

Dispose ==
  /\ phase = "Idle"
  /\ activeOwners = 0
  /\ phase' = "Disposed"
  /\ UNCHANGED <<activeOwners, approvalMode, unattended, lastRunUnattended,
                 pendingApproval, shownPrompt, queuedFollowUps, terminalOutcome,
                 dualTerminal, executedAfterStop, confusedDeputy, allowAllLeaked>>

\* Late approval responses or stale tool callbacks after stop/settle/dispose fail closed.
LateApprovalIgnored ==
  /\ phase \in {"Stopping", "Idle", "Disposed"}
  /\ UNCHANGED vars

Quiesce ==
  /\ phase \in QuiescentPhases
  /\ UNCHANGED vars

Next ==
  \/ BeginContinue
  \/ BeginUnattendedRun
  \/ StartRunning
  \/ EnqueueFollowUp
  \/ RequestApproval
  \/ ConcurrentApprovalRejected
  \/ ApprovePending
  \/ DenyPendingAndStop
  \/ DowngradeApprovalMode
  \/ DrainFollowUp
  \/ SettleComplete
  \/ FailTurn
  \/ UserStop
  \/ FinishStop
  \/ Dispose
  \/ LateApprovalIgnored
  \/ Quiesce

Spec == Init /\ [][Next]_vars

TypeInvariant ==
  /\ phase \in Phases
  /\ activeOwners \in 0..1
  /\ approvalMode \in ApprovalModes
  /\ unattended \in BOOLEAN
  /\ lastRunUnattended \in BOOLEAN
  /\ pendingApproval \in 0..2
  /\ shownPrompt \in 0..2
  /\ queuedFollowUps \in 0..MaxFollowUps
  /\ terminalOutcome \in TerminalOutcomes
  /\ dualTerminal \in BOOLEAN
  /\ executedAfterStop \in BOOLEAN
  /\ confusedDeputy \in BOOLEAN
  /\ allowAllLeaked \in BOOLEAN

AtMostOneActiveOwner ==
  /\ activeOwners <= 1
  /\ (phase \in BusyPhases => activeOwners = 1)
  /\ (phase \in QuiescentPhases => activeOwners = 0)

NoExecutionAfterStop ==
  /\ ~executedAfterStop
  /\ (phase = "Stopping" =>
        queuedFollowUps = 0 /\ pendingApproval = 0 /\ shownPrompt = 0)

NoConfusedDeputyApproval ==
  /\ ~confusedDeputy
  /\ (pendingApproval # 0 => pendingApproval = shownPrompt)

NoDualTerminalOutcome ==
  /\ ~dualTerminal
  /\ (phase \in ActivePhases => terminalOutcome = "None")

NoAllowAllLeakToForeground ==
  /\ ~allowAllLeaked
  /\ (lastRunUnattended /\ ~unattended => approvalMode # "AllowAll")

CleanIdleAndDisposed ==
  phase \in QuiescentPhases =>
    (activeOwners = 0 /\ queuedFollowUps = 0 /\ pendingApproval = 0 /\ shownPrompt = 0)

ApprovalOnlyWhileWaiting ==
  phase # "WaitingApproval" => pendingApproval = 0 /\ shownPrompt = 0

====
