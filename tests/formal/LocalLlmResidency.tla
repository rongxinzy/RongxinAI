---- MODULE LocalLlmResidency ----
EXTENDS Naturals

CONSTANTS MaxLeases, MaxServiceGen, MaxEpoch
ASSUME MaxLeases \in Nat /\ MaxLeases > 0 /\ MaxServiceGen \in Nat /\ MaxServiceGen > 1 /\ MaxEpoch \in Nat /\ MaxEpoch > 1

Models == {"m1", "m2"}
ModelStates == {"unloaded", "loading", "ready", "in-use", "unloading"}
Policies == {"timed", "forever"}
ServiceStates == {"running", "stopping", "stopped"}

VARIABLES serviceState, serviceGen, state, leases, policy, unavailable,
          epoch, loadGen, loadEpoch, cancelled, routerLoaded, bindings,
          expiryTimerArmed

vars == <<serviceState, serviceGen, state, leases, policy, unavailable,
          epoch, loadGen, loadEpoch, cancelled, routerLoaded, bindings,
          expiryTimerArmed>>

HasTimedReady(st, pol, unav, svc) ==
  svc = "running" /\ (\E m \in Models : st[m] = "ready" /\ pol[m] = "timed" /\ ~unav[m])

Init ==
  /\ serviceState = "running" /\ serviceGen = 1
  /\ state = [m \in Models |-> "unloaded"] /\ leases = [m \in Models |-> 0]
  /\ policy = [m \in Models |-> "timed"] /\ unavailable = [m \in Models |-> FALSE]
  /\ epoch = [m \in Models |-> 1] /\ loadGen = [m \in Models |-> 0]
  /\ loadEpoch = [m \in Models |-> 0] /\ cancelled = [m \in Models |-> FALSE]
  /\ routerLoaded = {} /\ bindings = {} /\ expiryTimerArmed = FALSE

StartLoad(m) ==
  /\ serviceState = "running" /\ state[m] = "unloaded" /\ ~unavailable[m]
  /\ loadGen[m] = 0 /\ (\A k \in Models : state[k] # "loading")
  /\ state' = [state EXCEPT ![m] = "loading"]
  /\ loadGen' = [loadGen EXCEPT ![m] = serviceGen]
  /\ loadEpoch' = [loadEpoch EXCEPT ![m] = epoch[m]]
  /\ cancelled' = [cancelled EXCEPT ![m] = FALSE]
  /\ UNCHANGED <<serviceState, serviceGen, leases, policy, unavailable,
                 epoch, routerLoaded, bindings, expiryTimerArmed>>

Acquire(m) ==
  /\ serviceState = "running" /\ ~unavailable[m] /\ state[m] # "unloading"
  /\ leases[m] < MaxLeases
  /\ (state[m] = "unloaded" => (loadGen[m] = 0 /\ (\A k \in Models : state[k] # "loading")))
  /\ LET nextState ==
       IF state[m] = "unloaded" THEN [state EXCEPT ![m] = "loading"]
       ELSE IF state[m] = "ready" THEN [state EXCEPT ![m] = "in-use"]
       ELSE state
     IN
       /\ state' = nextState
       /\ leases' = [leases EXCEPT ![m] = leases[m] + 1]
       /\ loadGen' = IF state[m] = "unloaded" THEN [loadGen EXCEPT ![m] = serviceGen] ELSE loadGen
       /\ loadEpoch' = IF state[m] = "unloaded" THEN [loadEpoch EXCEPT ![m] = epoch[m]] ELSE loadEpoch
       /\ cancelled' = IF state[m] = "unloaded" THEN [cancelled EXCEPT ![m] = FALSE] ELSE cancelled
       /\ expiryTimerArmed' = HasTimedReady(nextState, policy, unavailable, serviceState)
  /\ UNCHANGED <<serviceState, serviceGen, policy, unavailable, epoch, routerLoaded, bindings>>

Release(m) ==
  /\ leases[m] > 0 /\ state[m] \in {"loading", "in-use"}
  /\ LET nextState ==
       IF state[m] = "in-use" /\ leases[m] = 1 THEN [state EXCEPT ![m] = "ready"] ELSE state
     IN
       /\ leases' = [leases EXCEPT ![m] = leases[m] - 1]
       /\ state' = nextState
       /\ expiryTimerArmed' = HasTimedReady(nextState, policy, unavailable, serviceState)
  /\ UNCHANGED <<serviceState, serviceGen, policy, unavailable, epoch,
                 loadGen, loadEpoch, cancelled, routerLoaded, bindings>>

LoadComplete(m) ==
  /\ serviceState = "running" /\ state[m] = "loading" /\ ~cancelled[m]
  /\ loadGen[m] = serviceGen /\ loadEpoch[m] = epoch[m]
  /\ LET nextState == [state EXCEPT ![m] = IF leases[m] > 0 THEN "in-use" ELSE "ready"]
     IN
       /\ state' = nextState
       /\ loadGen' = [loadGen EXCEPT ![m] = 0] /\ loadEpoch' = [loadEpoch EXCEPT ![m] = 0]
       /\ routerLoaded' = routerLoaded \cup {m} /\ bindings' = bindings \cup {m}
       /\ expiryTimerArmed' = HasTimedReady(nextState, policy, unavailable, serviceState)
  /\ UNCHANGED <<serviceState, serviceGen, leases, policy, unavailable, epoch, cancelled>>

LoadFail(m) ==
  /\ serviceState = "running" /\ state[m] = "loading"
  /\ loadGen[m] = serviceGen /\ loadEpoch[m] = epoch[m]
  /\ state' = [state EXCEPT ![m] = "unloaded"] /\ leases' = [leases EXCEPT ![m] = 0]
  /\ loadGen' = [loadGen EXCEPT ![m] = 0] /\ loadEpoch' = [loadEpoch EXCEPT ![m] = 0]
  /\ routerLoaded' = routerLoaded \ {m}
  /\ UNCHANGED <<serviceState, serviceGen, policy, unavailable, epoch,
                 cancelled, bindings, expiryTimerArmed>>

CancelLoad(m) ==
  /\ serviceState = "running" /\ state[m] = "loading" /\ epoch[m] < MaxEpoch
  /\ state' = [state EXCEPT ![m] = "unloaded"] /\ leases' = [leases EXCEPT ![m] = 0]
  /\ epoch' = [epoch EXCEPT ![m] = epoch[m] + 1] /\ cancelled' = [cancelled EXCEPT ![m] = TRUE]
  /\ routerLoaded' = routerLoaded \ {m} /\ bindings' = bindings \ {m}
  /\ UNCHANGED <<serviceState, serviceGen, policy, unavailable,
                 loadGen, loadEpoch, expiryTimerArmed>>

StaleLoadDrop(m) ==
  /\ loadGen[m] > 0
  /\ (serviceState # "running" \/ loadGen[m] # serviceGen \/ loadEpoch[m] # epoch[m])
  /\ loadGen' = [loadGen EXCEPT ![m] = 0] /\ loadEpoch' = [loadEpoch EXCEPT ![m] = 0]
  /\ UNCHANGED <<serviceState, serviceGen, state, leases, policy, unavailable,
                 epoch, cancelled, routerLoaded, bindings, expiryTimerArmed>>

IdleUnload(m) ==
  /\ serviceState = "running" /\ expiryTimerArmed /\ state[m] = "ready"
  /\ policy[m] = "timed" /\ ~unavailable[m] /\ leases[m] = 0
  /\ LET nextState == [state EXCEPT ![m] = "unloading"]
     IN (state' = nextState /\ expiryTimerArmed' = HasTimedReady(nextState, policy, unavailable, serviceState))
  /\ UNCHANGED <<serviceState, serviceGen, leases, policy, unavailable, epoch,
                 loadGen, loadEpoch, cancelled, routerLoaded, bindings>>

CapacityEvict(m) ==
  /\ serviceState = "running" /\ state[m] = "ready" /\ policy[m] = "timed"
  /\ ~unavailable[m] /\ leases[m] = 0
  /\ (\E other \in Models : other # m /\ state[other] \in {"unloaded", "loading"})
  /\ LET nextState == [state EXCEPT ![m] = "unloading"]
     IN (state' = nextState /\ expiryTimerArmed' = HasTimedReady(nextState, policy, unavailable, serviceState))
  /\ UNCHANGED <<serviceState, serviceGen, leases, policy, unavailable, epoch,
                 loadGen, loadEpoch, cancelled, routerLoaded, bindings>>

UnloadConfirm(m) ==
  /\ serviceState = "running" /\ state[m] = "unloading"
  /\ state' = [state EXCEPT ![m] = "unloaded"] /\ routerLoaded' = routerLoaded \ {m}
  /\ UNCHANGED <<serviceState, serviceGen, leases, policy, unavailable, epoch,
                 loadGen, loadEpoch, cancelled, bindings, expiryTimerArmed>>

UnloadFail(m) ==
  /\ serviceState = "running" /\ state[m] = "unloading"
  /\ LET nextState == [state EXCEPT ![m] = "ready"]
     IN (state' = nextState /\ expiryTimerArmed' = HasTimedReady(nextState, policy, unavailable, serviceState))
  /\ UNCHANGED <<serviceState, serviceGen, leases, policy, unavailable, epoch,
                 loadGen, loadEpoch, cancelled, routerLoaded, bindings>>

ReconcileBindings ==
  /\ serviceState = "running" /\ bindings # routerLoaded
  /\ bindings' = routerLoaded
  /\ UNCHANGED <<serviceState, serviceGen, state, leases, policy, unavailable,
                 epoch, loadGen, loadEpoch, cancelled, routerLoaded, expiryTimerArmed>>

BeginUnavailable(m) ==
  /\ serviceState = "running" /\ ~unavailable[m]
  /\ state[m] \in {"unloaded", "ready"} /\ leases[m] = 0
  /\ LET nextUnav == [unavailable EXCEPT ![m] = TRUE]
     IN (unavailable' = nextUnav /\ expiryTimerArmed' = HasTimedReady(state, policy, nextUnav, serviceState))
  /\ UNCHANGED <<serviceState, serviceGen, state, leases, policy, epoch,
                 loadGen, loadEpoch, cancelled, routerLoaded, bindings>>

EndUnavailable(m) ==
  /\ serviceState = "running" /\ unavailable[m]
  /\ LET nextUnav == [unavailable EXCEPT ![m] = FALSE]
     IN (unavailable' = nextUnav /\ expiryTimerArmed' = HasTimedReady(state, policy, nextUnav, serviceState))
  /\ UNCHANGED <<serviceState, serviceGen, state, leases, policy, epoch,
                 loadGen, loadEpoch, cancelled, routerLoaded, bindings>>

TogglePolicy(m) ==
  /\ serviceState = "running" /\ state[m] # "unloading"
  /\ LET nextPol == [policy EXCEPT ![m] = IF policy[m] = "timed" THEN "forever" ELSE "timed"]
     IN (policy' = nextPol /\ expiryTimerArmed' = HasTimedReady(state, nextPol, unavailable, serviceState))
  /\ UNCHANGED <<serviceState, serviceGen, state, leases, unavailable, epoch,
                 loadGen, loadEpoch, cancelled, routerLoaded, bindings>>

StopService ==
  /\ serviceState = "running" /\ serviceGen < MaxServiceGen
  /\ serviceState' = "stopping" /\ serviceGen' = serviceGen + 1
  /\ state' = [m \in Models |-> IF state[m] = "loading" THEN "unloaded" ELSE state[m]]
  /\ leases' = [m \in Models |-> IF state[m] = "loading" THEN 0 ELSE leases[m]]
  /\ expiryTimerArmed' = FALSE
  /\ UNCHANGED <<policy, unavailable, epoch, loadGen, loadEpoch, cancelled, routerLoaded, bindings>>

CompleteStop ==
  /\ serviceState = "stopping" /\ serviceState' = "stopped"
  /\ state' = [m \in Models |-> "unloaded"] /\ leases' = [m \in Models |-> 0]
  /\ routerLoaded' = {} /\ bindings' = {} /\ expiryTimerArmed' = FALSE
  /\ cancelled' = [m \in Models |-> FALSE] /\ unavailable' = [m \in Models |-> FALSE]
  /\ UNCHANGED <<serviceGen, policy, epoch, loadGen, loadEpoch>>

Quiesce == serviceState = "stopped" /\ (\A m \in Models : loadGen[m] = 0) /\ UNCHANGED vars

Next ==
  \/ (\E m \in Models :
       StartLoad(m) \/ Acquire(m) \/ Release(m) \/ LoadComplete(m) \/ LoadFail(m)
       \/ CancelLoad(m) \/ StaleLoadDrop(m) \/ IdleUnload(m) \/ CapacityEvict(m)
       \/ UnloadConfirm(m) \/ UnloadFail(m) \/ BeginUnavailable(m)
       \/ EndUnavailable(m) \/ TogglePolicy(m))
  \/ ReconcileBindings \/ StopService \/ CompleteStop \/ Quiesce

Spec ==
  /\ Init /\ [][Next]_vars
  /\ WF_vars(CompleteStop) /\ WF_vars(ReconcileBindings)
  /\ WF_vars(IdleUnload("m1")) /\ WF_vars(IdleUnload("m2"))
  /\ WF_vars(UnloadConfirm("m1")) /\ WF_vars(UnloadConfirm("m2"))

TypeInvariant ==
  /\ serviceState \in ServiceStates /\ serviceGen \in 1..MaxServiceGen
  /\ state \in [Models -> ModelStates] /\ leases \in [Models -> 0..MaxLeases]
  /\ policy \in [Models -> Policies] /\ unavailable \in [Models -> BOOLEAN]
  /\ epoch \in [Models -> 1..MaxEpoch] /\ loadGen \in [Models -> 0..MaxServiceGen]
  /\ loadEpoch \in [Models -> 0..MaxEpoch] /\ cancelled \in [Models -> BOOLEAN]
  /\ routerLoaded \subseteq Models /\ bindings \subseteq Models /\ expiryTimerArmed \in BOOLEAN

StateLeaseCoherence ==
  \A m \in Models :
    (state[m] = "unloaded" => leases[m] = 0) /\
    (leases[m] > 0 /\ state[m] # "loading" => state[m] = "in-use") /\
    (state[m] = "in-use" => leases[m] > 0)

UnloadExcludesLeases == \A m \in Models : state[m] = "unloading" => leases[m] = 0

NoEvictInUseOrPinned ==
  \A m \in Models : (state[m] = "unloading" /\ serviceState = "running") =>
    (leases[m] = 0 /\ policy[m] = "timed")

NoGhostRouterAfterStop ==
  serviceState = "stopped" =>
    (routerLoaded = {} /\ bindings = {} /\ (\A m \in Models : state[m] = "unloaded" /\ leases[m] = 0))

CancelledLoadNotReady ==
  \A m \in Models : cancelled[m] => (state[m] = "unloaded" /\ m \notin routerLoaded /\ m \notin bindings)

FailedUnloadNotUnloaded ==
  \A m \in Models :
    ((m \in routerLoaded => state[m] # "unloaded") /\
     (state[m] \in {"ready", "in-use"} => m \in routerLoaded))

ExpiryTimerArmedWhenTimedReady == HasTimedReady(state, policy, unavailable, serviceState) => expiryTimerArmed

UnavailableExcludesInUse ==
  \A m \in Models : unavailable[m] => (state[m] \in {"unloaded", "ready"} /\ leases[m] = 0)

StopEventuallyQuiesces ==
  serviceState = "stopping" ~> (serviceState = "stopped" /\ routerLoaded = {} /\ bindings = {})

BindingsEventuallyReconcile == (bindings # routerLoaded) ~> (bindings = routerLoaded)

IdleTimedModel(m) ==
  (serviceState = "running" /\ state[m] = "ready" /\ policy[m] = "timed" /\ ~unavailable[m])
    ~> (state[m] # "ready" \/ policy[m] # "timed" \/ unavailable[m] \/ serviceState # "running")

IdleTimedEventuallyUnloadsOrUsed == IdleTimedModel("m1") /\ IdleTimedModel("m2")

UnloadingEventuallyResolves ==
  (state["m1"] = "unloading" ~> state["m1"] # "unloading") /\
  (state["m2"] = "unloading" ~> state["m2"] # "unloading")

====
