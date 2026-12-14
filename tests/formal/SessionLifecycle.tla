---- MODULE SessionLifecycle ----
EXTENDS Naturals

States == {"Idle", "Starting", "Running", "Stopping", "Recreating",
           "Crashed", "Repairing", "Interrupted", "Completed", "Failed"}
TerminalStates == {"Completed", "Failed"}

VARIABLES state, activeOwners, inFlightToolCall, orphanedToolCalls

vars == <<state, activeOwners, inFlightToolCall, orphanedToolCalls>>

Init ==
  /\ state = "Idle"
  /\ activeOwners = 0
  /\ inFlightToolCall = FALSE
  /\ orphanedToolCalls = 0

BeginStart ==
  /\ state \in {"Idle", "Interrupted"}
  /\ activeOwners = 0
  /\ orphanedToolCalls = 0
  /\ state' = "Starting"
  /\ activeOwners' = activeOwners + 1
  /\ UNCHANGED <<inFlightToolCall, orphanedToolCalls>>

StartSucceeded ==
  /\ state = "Starting"
  /\ activeOwners = 1
  /\ orphanedToolCalls = 0
  /\ state' = "Running"
  /\ UNCHANGED <<activeOwners, inFlightToolCall, orphanedToolCalls>>

StartFailed ==
  /\ state = "Starting"
  /\ activeOwners = 1
  /\ state' = "Failed"
  /\ activeOwners' = 0
  /\ inFlightToolCall' = FALSE
  /\ UNCHANGED orphanedToolCalls

EmitToolCall ==
  /\ state = "Running"
  /\ ~inFlightToolCall
  /\ inFlightToolCall' = TRUE
  /\ UNCHANGED <<state, activeOwners, orphanedToolCalls>>

ResolveToolCall ==
  /\ state = "Running"
  /\ inFlightToolCall
  /\ inFlightToolCall' = FALSE
  /\ UNCHANGED <<state, activeOwners, orphanedToolCalls>>

Complete ==
  /\ state = "Running"
  /\ activeOwners = 1
  /\ ~inFlightToolCall
  /\ state' = "Completed"
  /\ activeOwners' = 0
  /\ UNCHANGED <<inFlightToolCall, orphanedToolCalls>>

Fail ==
  /\ state = "Running"
  /\ activeOwners = 1
  /\ state' = "Failed"
  /\ activeOwners' = 0
  /\ inFlightToolCall' = FALSE
  /\ UNCHANGED orphanedToolCalls

RequestStop ==
  /\ state \in {"Starting", "Running"}
  /\ activeOwners = 1
  /\ state' = "Stopping"
  /\ UNCHANGED <<activeOwners, inFlightToolCall, orphanedToolCalls>>

FinishStop ==
  /\ state = "Stopping"
  /\ activeOwners = 1
  /\ state' = "Interrupted"
  /\ activeOwners' = 0
  /\ orphanedToolCalls' = IF inFlightToolCall THEN 1 ELSE orphanedToolCalls
  /\ inFlightToolCall' = FALSE

BeginRecreate ==
  /\ state = "Running"
  /\ activeOwners = 1
  /\ ~inFlightToolCall
  /\ state' = "Recreating"
  /\ activeOwners' = 0
  /\ UNCHANGED <<inFlightToolCall, orphanedToolCalls>>

FinishRecreate ==
  /\ state = "Recreating"
  /\ activeOwners = 0
  /\ orphanedToolCalls = 0
  /\ state' = "Starting"
  /\ activeOwners' = 1
  /\ UNCHANGED <<inFlightToolCall, orphanedToolCalls>>

RecreateFailed ==
  /\ state = "Recreating"
  /\ activeOwners = 0
  /\ state' = "Failed"
  /\ UNCHANGED <<activeOwners, inFlightToolCall, orphanedToolCalls>>

Crash ==
  /\ state \in {"Starting", "Running", "Stopping", "Recreating"}
  /\ state' = "Crashed"
  /\ activeOwners' = 0
  /\ orphanedToolCalls' = IF inFlightToolCall THEN 1 ELSE orphanedToolCalls
  /\ inFlightToolCall' = FALSE

BeginRepair ==
  /\ (state = "Crashed" \/ (state = "Interrupted" /\ orphanedToolCalls > 0))
  /\ activeOwners = 0
  /\ state' = "Repairing"
  /\ UNCHANGED <<activeOwners, inFlightToolCall, orphanedToolCalls>>

FinishRepair ==
  /\ state = "Repairing"
  /\ activeOwners = 0
  /\ state' = "Idle"
  /\ orphanedToolCalls' = 0
  /\ UNCHANGED <<activeOwners, inFlightToolCall>>

RepairFailed ==
  /\ state = "Repairing"
  /\ activeOwners = 0
  /\ state' = "Failed"
  /\ UNCHANGED <<activeOwners, inFlightToolCall, orphanedToolCalls>>

Quiesce ==
  /\ state \in TerminalStates
  /\ activeOwners = 0
  /\ UNCHANGED vars

Next ==
  \/ BeginStart \/ StartSucceeded \/ StartFailed
  \/ EmitToolCall \/ ResolveToolCall \/ Complete \/ Fail
  \/ RequestStop \/ FinishStop
  \/ BeginRecreate \/ FinishRecreate \/ RecreateFailed
  \/ Crash \/ BeginRepair \/ FinishRepair \/ RepairFailed
  \/ Quiesce

Spec == Init /\ [][Next]_vars

TypeInvariant ==
  /\ state \in States
  /\ activeOwners \in 0..1
  /\ inFlightToolCall \in BOOLEAN
  /\ orphanedToolCalls \in 0..1

AtMostOneActiveOwner == activeOwners <= 1

NoOrphanedToolCallsWhileRunning ==
  state \in {"Starting", "Running"} => orphanedToolCalls = 0

TerminalStateConsistent ==
  state \in TerminalStates => activeOwners = 0 /\ ~inFlightToolCall

ActiveOwnerMatchesState ==
  /\ (state \in {"Starting", "Running", "Stopping"} => activeOwners = 1)
  /\ (state \in {"Idle", "Recreating", "Crashed", "Repairing",
                 "Interrupted", "Completed", "Failed"} => activeOwners = 0)

====
