---- MODULE MemoryOutboxLifecycle ----
EXTENDS Naturals

LinkStatuses == {"Absent", "Candidate", "Active", "Archived", "Superseded", "Deleted"}
TerminalLinkStatuses == {"Deleted", "Archived", "Superseded"}
OutboxStatuses == {"None", "Pending", "Leased", "Completed", "Failed"}
TerminalOutboxStatuses == {"Completed", "Failed"}
QuiescentOutboxStatuses == {"None", "Completed", "Failed"}
MaxLeaseEpoch == 2
LeaseEpochs == 0..MaxLeaseEpoch
ActiveLeaseEpochs == 1..MaxLeaseEpoch
Lifecycles == 1..2
FinalizeTargetLifecycle == 1

VARIABLES linkStatus, engramAlive, outboxStatus, leaseEpoch, workerLease,
          sessionLifecycle, sessionFinalized, resurrected, duplicateDelivery,
          wrongLifecycleClosed, staleFencedOverwrite, inFlightDeliveries

vars == <<linkStatus, engramAlive, outboxStatus, leaseEpoch, workerLease,
          sessionLifecycle, sessionFinalized, resurrected, duplicateDelivery,
          wrongLifecycleClosed, staleFencedOverwrite, inFlightDeliveries>>

Init ==
  /\ linkStatus = "Absent"
  /\ engramAlive = FALSE
  /\ outboxStatus = "None"
  /\ leaseEpoch = 0
  /\ workerLease = 0
  /\ sessionLifecycle = 1
  /\ sessionFinalized = FALSE
  /\ resurrected = FALSE
  /\ duplicateDelivery = FALSE
  /\ wrongLifecycleClosed = FALSE
  /\ staleFencedOverwrite = FALSE
  /\ inFlightDeliveries = 0

\* Memory proposal enters Candidate state without writing directly to Engram.
ProposeCandidate ==
  /\ linkStatus = "Absent"
  /\ outboxStatus = "None"
  /\ ~sessionFinalized
  /\ linkStatus' = "Candidate"
  /\ UNCHANGED <<engramAlive, outboxStatus, leaseEpoch, workerLease,
                 sessionLifecycle, sessionFinalized, resurrected,
                 duplicateDelivery, wrongLifecycleClosed,
                 staleFencedOverwrite, inFlightDeliveries>>

\* User confirmation enqueues a single Pending outbox row (idempotent, no duplicates).
EnqueueConfirm ==
  /\ linkStatus = "Candidate"
  /\ outboxStatus = "None"
  /\ ~sessionFinalized
  /\ outboxStatus' = "Pending"
  /\ UNCHANGED <<linkStatus, engramAlive, leaseEpoch, workerLease,
                 sessionLifecycle, sessionFinalized, resurrected,
                 duplicateDelivery, wrongLifecycleClosed,
                 staleFencedOverwrite, inFlightDeliveries>>

\* Atomic claim transitions Pending -> Leased, increments leaseEpoch, and bounds in-flight deliveries.
ClaimOutbox ==
  /\ outboxStatus = "Pending"
  /\ inFlightDeliveries = 0
  /\ leaseEpoch < MaxLeaseEpoch
  /\ linkStatus # "Deleted"
  /\ outboxStatus' = "Leased"
  /\ leaseEpoch' = leaseEpoch + 1
  /\ workerLease' = leaseEpoch + 1
  /\ inFlightDeliveries' = 1
  /\ duplicateDelivery' = (duplicateDelivery \/ (inFlightDeliveries > 0))
  /\ UNCHANGED <<linkStatus, engramAlive, sessionLifecycle, sessionFinalized,
                 resurrected, wrongLifecycleClosed, staleFencedOverwrite>>

\* Outbox drain resume/retry ONLY touches Pending rows, never active Leased claims.
MakePendingAvailable ==
  /\ outboxStatus = "Pending"
  /\ inFlightDeliveries = 0
  /\ duplicateDelivery' = (duplicateDelivery \/ (outboxStatus = "Leased"))
  /\ UNCHANGED <<linkStatus, engramAlive, outboxStatus, leaseEpoch, workerLease,
                 sessionLifecycle, sessionFinalized, resurrected,
                 wrongLifecycleClosed, staleFencedOverwrite, inFlightDeliveries>>

\* Lease expiry fences the slow worker's workerLease by advancing leaseEpoch for the reclaiming worker.
LeaseExpiresAndReclaims ==
  /\ outboxStatus = "Leased"
  /\ leaseEpoch > 0
  /\ leaseEpoch < MaxLeaseEpoch
  /\ leaseEpoch' = leaseEpoch + 1
  /\ inFlightDeliveries' = 1
  /\ UNCHANGED <<linkStatus, engramAlive, outboxStatus, workerLease,
                 sessionLifecycle, sessionFinalized, resurrected,
                 duplicateDelivery, wrongLifecycleClosed, staleFencedOverwrite>>

\* Confirm commits Active + Engram observation only for the current lease holder
\* when the link is not Deleted/Archived/Superseded and lifecycle 1 is not finalized.
CompleteConfirm ==
  /\ outboxStatus = "Leased"
  /\ leaseEpoch > 0
  /\ inFlightDeliveries = 1
  /\ linkStatus \notin TerminalLinkStatuses
  /\ ~sessionFinalized
  /\ \E commitEpoch \in ActiveLeaseEpochs :
       /\ commitEpoch = leaseEpoch
       /\ staleFencedOverwrite' = (staleFencedOverwrite \/ (commitEpoch # leaseEpoch))
  /\ linkStatus' = "Active"
  /\ engramAlive' = TRUE
  /\ outboxStatus' = "Completed"
  /\ inFlightDeliveries' = 0
  /\ duplicateDelivery' = (duplicateDelivery \/ (outboxStatus = "Completed"))
  /\ resurrected' = (resurrected \/ (linkStatus \in TerminalLinkStatuses))
  /\ UNCHANGED <<leaseEpoch, workerLease, sessionLifecycle, sessionFinalized,
                 wrongLifecycleClosed>>

\* Stale worker failures/retries with a fenced epoch or against terminal outbox rows are ignored.
StaleWorkerFailsIgnored ==
  /\ workerLease > 0
  /\ (workerLease # leaseEpoch \/ outboxStatus \in TerminalOutboxStatuses)
  /\ UNCHANGED vars

\* Archiving is permitted strictly from Active (never Deleted or Superseded).
ArchiveActive ==
  /\ linkStatus = "Active"
  /\ linkStatus' = "Archived"
  /\ UNCHANGED <<engramAlive, outboxStatus, leaseEpoch, workerLease,
                 sessionLifecycle, sessionFinalized, resurrected,
                 duplicateDelivery, wrongLifecycleClosed,
                 staleFencedOverwrite, inFlightDeliveries>>

\* Restoring is permitted strictly from Archived (never resurrects Deleted or Superseded).
RestoreArchived ==
  /\ linkStatus = "Archived"
  /\ linkStatus' = "Active"
  /\ resurrected' = (resurrected \/ (linkStatus \in {"Deleted", "Superseded"}))
  /\ UNCHANGED <<engramAlive, outboxStatus, leaseEpoch, workerLease,
                 sessionLifecycle, sessionFinalized, duplicateDelivery,
                 wrongLifecycleClosed, staleFencedOverwrite, inFlightDeliveries>>

\* Superseding transitions strictly from Active -> Superseded and retires the old Engram observation.
SupersedeActive ==
  /\ linkStatus = "Active"
  /\ linkStatus' = "Superseded"
  /\ engramAlive' = FALSE
  /\ UNCHANGED <<outboxStatus, leaseEpoch, workerLease, sessionLifecycle,
                 sessionFinalized, resurrected, duplicateDelivery,
                 wrongLifecycleClosed, staleFencedOverwrite, inFlightDeliveries>>

\* Forgetting transitions to Deleted, cancels Pending confirm outbox, and clears Engram liveness.
ForgetMemory ==
  /\ linkStatus \in {"Candidate", "Active", "Archived", "Superseded"}
  /\ linkStatus' = "Deleted"
  /\ engramAlive' = FALSE
  /\ outboxStatus' = IF outboxStatus = "Pending" THEN "Failed" ELSE outboxStatus
  /\ UNCHANGED <<leaseEpoch, workerLease, sessionLifecycle, sessionFinalized,
                 resurrected, duplicateDelivery, wrongLifecycleClosed,
                 staleFencedOverwrite, inFlightDeliveries>>

\* Pending or in-flight confirms after Forget or Lifecycle-1 finalization are dropped without resurrection.
DelayedConfirmDroppedAfterDeleteOrFinalize ==
  /\ outboxStatus \in {"Pending", "Leased"}
  /\ (linkStatus = "Deleted" \/ sessionFinalized)
  /\ outboxStatus' = "Failed"
  /\ inFlightDeliveries' = 0
  /\ engramAlive' = FALSE
  /\ UNCHANGED <<linkStatus, leaseEpoch, workerLease, sessionLifecycle,
                 sessionFinalized, resurrected, duplicateDelivery,
                 wrongLifecycleClosed, staleFencedOverwrite>>

\* Lifecycle-1 finalization binds strictly to lifecycle 1 and never closes lifecycle 2.
FinalizeLifecycle1 ==
  /\ ~sessionFinalized
  /\ sessionFinalized' = TRUE
  /\ wrongLifecycleClosed' = (wrongLifecycleClosed \/ (FinalizeTargetLifecycle # 1))
  /\ UNCHANGED <<linkStatus, engramAlive, outboxStatus, leaseEpoch, workerLease,
                 sessionLifecycle, resurrected, duplicateDelivery,
                 staleFencedOverwrite, inFlightDeliveries>>

\* Reusing a local session advances into lifecycle 2 without aliasing lifecycle 1 finalization.
StartLifecycle2 ==
  /\ sessionLifecycle = 1
  /\ sessionLifecycle' = 2
  /\ UNCHANGED <<linkStatus, engramAlive, outboxStatus, leaseEpoch, workerLease,
                 sessionFinalized, resurrected, duplicateDelivery,
                 wrongLifecycleClosed, staleFencedOverwrite, inFlightDeliveries>>

Quiesce ==
  /\ outboxStatus \in QuiescentOutboxStatuses
  /\ inFlightDeliveries = 0
  /\ (linkStatus \in {"Absent", "Active", "Archived", "Superseded", "Deleted"}
      \/ sessionFinalized)
  /\ UNCHANGED vars

Next ==
  \/ ProposeCandidate
  \/ EnqueueConfirm
  \/ ClaimOutbox
  \/ MakePendingAvailable
  \/ LeaseExpiresAndReclaims
  \/ CompleteConfirm
  \/ StaleWorkerFailsIgnored
  \/ ArchiveActive
  \/ RestoreArchived
  \/ SupersedeActive
  \/ ForgetMemory
  \/ DelayedConfirmDroppedAfterDeleteOrFinalize
  \/ FinalizeLifecycle1
  \/ StartLifecycle2
  \/ Quiesce

Spec == Init /\ [][Next]_vars

TypeInvariant ==
  /\ linkStatus \in LinkStatuses
  /\ engramAlive \in BOOLEAN
  /\ outboxStatus \in OutboxStatuses
  /\ leaseEpoch \in LeaseEpochs
  /\ workerLease \in LeaseEpochs
  /\ sessionLifecycle \in Lifecycles
  /\ sessionFinalized \in BOOLEAN
  /\ resurrected \in BOOLEAN
  /\ duplicateDelivery \in BOOLEAN
  /\ wrongLifecycleClosed \in BOOLEAN
  /\ staleFencedOverwrite \in BOOLEAN
  /\ inFlightDeliveries \in 0..1

AtMostOneInFlightDelivery ==
  inFlightDeliveries <= 1

NoMemoryResurrection ==
  ~resurrected /\ (linkStatus = "Deleted" => ~engramAlive)

NoDuplicateDelivery ==
  ~duplicateDelivery

NoWrongLifecycleFinalized ==
  ~wrongLifecycleClosed

NoStaleFencedOverwrite ==
  ~staleFencedOverwrite

DeletedIsTerminal ==
  linkStatus = "Deleted" => (outboxStatus # "Leased" \/ ~engramAlive)

LeaseMonotonicity ==
  outboxStatus = "Leased" => (leaseEpoch > 0 /\ inFlightDeliveries = 1)

====
