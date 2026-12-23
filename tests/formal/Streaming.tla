---- MODULE Streaming ----
EXTENDS Naturals, FiniteSets

CONSTANTS MaxChars, MaxEvents, MaxResyncs, MaxReopens, MaxInflight
ASSUME MaxChars \in Nat /\ MaxChars > 0
ASSUME MaxEvents \in Nat /\ MaxEvents > MaxChars
ASSUME MaxResyncs \in Nat /\ MaxResyncs > 0
ASSUME MaxReopens \in Nat /\ MaxReopens > 0
ASSUME MaxInflight \in Nat /\ MaxInflight > 0

MaxVal == IF MaxChars >= MaxResyncs THEN MaxChars ELSE MaxResyncs
Kinds == {"delta", "snapshot", "final", "error_final", "reopen", "meta_final", "non_final", "resync_done"}
Events == [seq: 1..MaxEvents, kind: Kinds, value: 0..MaxVal]

VARIABLES nextSeq, sourceChars, finalEmitted, errorFinalized, reopens, inflight,
          lastSeq, watermark, resyncPending, resyncId, awaitingBase, live,
          finalized, committed, bodyCommits, metadataCommits, recoveryPending,
          staleAccepted

vars == <<nextSeq, sourceChars, finalEmitted, errorFinalized, reopens, inflight,
          lastSeq, watermark, resyncPending, resyncId, awaitingBase, live,
          finalized, committed, bodyCommits, metadataCommits, recoveryPending,
          staleAccepted>>

Init ==
  /\ nextSeq = 1
  /\ sourceChars = 0
  /\ finalEmitted = FALSE
  /\ errorFinalized = FALSE
  /\ reopens = 0
  /\ inflight = {}
  /\ lastSeq = 0
  /\ watermark = 0
  /\ resyncPending = FALSE
  /\ resyncId = 0
  /\ awaitingBase = FALSE
  /\ live = 0
  /\ finalized = FALSE
  /\ committed = 0
  /\ bodyCommits = 0
  /\ metadataCommits = 0
  /\ recoveryPending = FALSE
  /\ staleAccepted = FALSE

Emit(kind, value) ==
  /\ nextSeq <= MaxEvents
  /\ Cardinality(inflight) < MaxInflight
  /\ nextSeq' = nextSeq + 1
  /\ inflight' = inflight \union {[seq |-> nextSeq, kind |-> kind, value |-> value]}
  /\ UNCHANGED <<lastSeq, watermark, resyncPending, resyncId, awaitingBase, live,
                 finalized, committed, bodyCommits, metadataCommits, recoveryPending,
                 staleAccepted>>

EmitDelta ==
  /\ ~finalEmitted
  /\ ~errorFinalized
  /\ sourceChars < MaxChars
  /\ sourceChars' = sourceChars + 1
  /\ UNCHANGED <<finalEmitted, errorFinalized, reopens>>
  /\ Emit("delta", sourceChars + 1)

EmitSnapshot ==
  /\ ~finalEmitted
  /\ ~errorFinalized
  /\ (sourceChars > 0 \/ resyncPending)
  /\ UNCHANGED <<sourceChars, finalEmitted, errorFinalized, reopens>>
  /\ Emit("snapshot", sourceChars)

EmitNonFinal ==
  /\ ~finalEmitted
  /\ ~errorFinalized
  /\ sourceChars > 0
  /\ ~(\E e \in inflight: e.kind = "non_final")
  /\ UNCHANGED <<sourceChars, finalEmitted, errorFinalized, reopens>>
  /\ Emit("non_final", sourceChars)

\* Retryable mid-stream error finalizes the message before any subsequent StreamReopen.
EmitErrorFinal ==
  /\ ~finalEmitted
  /\ ~errorFinalized
  /\ sourceChars > 0
  /\ sourceChars < MaxChars
  /\ reopens < MaxReopens
  /\ errorFinalized' = TRUE
  /\ UNCHANGED <<sourceChars, finalEmitted, reopens>>
  /\ Emit("error_final", sourceChars)

\* Bounded StreamReopen cleanly unfinalizes an error-finalized message before retry deltas.
StreamReopen ==
  /\ errorFinalized
  /\ ~finalEmitted
  /\ reopens < MaxReopens
  /\ errorFinalized' = FALSE
  /\ reopens' = reopens + 1
  /\ UNCHANGED <<sourceChars, finalEmitted>>
  /\ Emit("reopen", sourceChars)

EmitFinal ==
  /\ ~finalEmitted
  /\ ~errorFinalized
  /\ sourceChars = MaxChars
  /\ finalEmitted' = TRUE
  /\ UNCHANGED <<sourceChars, errorFinalized, reopens>>
  /\ Emit("final", MaxChars)

EmitMetadataFinal ==
  /\ finalEmitted
  /\ UNCHANGED <<sourceChars, finalEmitted, errorFinalized, reopens>>
  /\ Emit("meta_final", MaxChars)

\* Renderer opens a resync barrier carrying a fresh resyncId while awaitingBase.
RequestResync ==
  /\ awaitingBase
  /\ ~resyncPending
  /\ resyncId < MaxResyncs
  /\ resyncPending' = TRUE
  /\ resyncId' = resyncId + 1
  /\ UNCHANGED <<nextSeq, sourceChars, finalEmitted, errorFinalized, reopens,
                 inflight, lastSeq, watermark, awaitingBase, live, finalized,
                 committed, bodyCommits, metadataCommits, recoveryPending,
                 staleAccepted>>

\* Main emits a sequenced ResyncDone barrier carrying the active resyncId.
EmitResyncDone ==
  /\ resyncPending
  /\ ~(\E e \in inflight: e.kind = "resync_done" /\ e.value = resyncId)
  /\ UNCHANGED <<sourceChars, finalEmitted, errorFinalized, reopens>>
  /\ Emit("resync_done", resyncId)

\* Bounded resync timeout or failed IPC clears resyncPending and triggers canonical recovery
\* without dropping awaitingBase into suffix-only rendering mid-stream.
ResyncFail ==
  /\ resyncPending
  /\ resyncPending' = FALSE
  /\ recoveryPending' = TRUE
  /\ UNCHANGED <<nextSeq, sourceChars, finalEmitted, errorFinalized, reopens,
                 inflight, lastSeq, watermark, resyncId, awaitingBase, live,
                 finalized, committed, bodyCommits, metadataCommits,
                 staleAccepted>>

Accept(event, keep) ==
  /\ event \in inflight
  /\ event.seq > lastSeq
  /\ event.seq > watermark
  /\ recoveryPending' = (recoveryPending \/ (event.seq > lastSeq + 1))
  /\ staleAccepted' = (staleAccepted \/ (event.seq <= watermark))
  /\ LET gap == event.seq > lastSeq + 1
         resetLive == IF gap THEN 0 ELSE live
         resetAwaiting == IF finalized THEN FALSE ELSE (awaitingBase \/ gap)
         resyncMatched == resyncPending /\ event.value = resyncId
     IN
       /\ inflight' = IF keep THEN inflight ELSE inflight \ {event}
       /\ lastSeq' = event.seq
       /\ CASE event.kind = "delta" ->
              /\ live' = IF ~finalized /\ ~resetAwaiting /\ event.value = resetLive + 1
                         THEN event.value ELSE resetLive
              /\ awaitingBase' = resetAwaiting
              /\ resyncPending' = resyncPending
              /\ finalized' = finalized
              /\ committed' = committed
              /\ bodyCommits' = bodyCommits
              /\ metadataCommits' = metadataCommits
            [] event.kind = "snapshot" ->
              /\ live' = IF ~finalized THEN event.value ELSE resetLive
              /\ awaitingBase' = IF ~finalized THEN FALSE ELSE resetAwaiting
              /\ resyncPending' = resyncPending
              /\ finalized' = finalized
              /\ committed' = committed
              /\ bodyCommits' = bodyCommits
              /\ metadataCommits' = metadataCommits
            [] event.kind = "final" ->
              /\ live' = 0
              /\ awaitingBase' = FALSE
              /\ resyncPending' = resyncPending
              /\ finalized' = TRUE
              /\ committed' = MaxChars
              /\ bodyCommits' = IF committed = MaxChars THEN bodyCommits ELSE bodyCommits + 1
              /\ metadataCommits' = metadataCommits
            [] event.kind = "error_final" ->
              /\ live' = 0
              /\ awaitingBase' = FALSE
              /\ resyncPending' = resyncPending
              /\ finalized' = TRUE
              /\ committed' = committed
              /\ bodyCommits' = bodyCommits
              /\ metadataCommits' = metadataCommits
            [] event.kind = "reopen" ->
              /\ live' = IF committed = MaxChars THEN 0 ELSE event.value
              /\ awaitingBase' = FALSE
              /\ resyncPending' = resyncPending
              /\ finalized' = (committed = MaxChars)
              /\ committed' = committed
              /\ bodyCommits' = bodyCommits
              /\ metadataCommits' = metadataCommits
            [] event.kind = "meta_final" ->
              /\ live' = 0
              /\ awaitingBase' = FALSE
              /\ resyncPending' = resyncPending
              /\ finalized' = TRUE
              /\ committed' = committed
              /\ bodyCommits' = bodyCommits
              /\ metadataCommits' = metadataCommits + 1
            [] event.kind = "non_final" ->
              /\ live' = resetLive
              /\ awaitingBase' = resetAwaiting
              /\ resyncPending' = resyncPending
              /\ finalized' = finalized
              /\ committed' = committed
              /\ bodyCommits' = bodyCommits
              /\ metadataCommits' = metadataCommits
            [] event.kind = "resync_done" ->
              /\ live' = resetLive
              /\ awaitingBase' = IF resyncMatched /\ ~gap THEN FALSE ELSE resetAwaiting
              /\ resyncPending' = IF resyncMatched THEN FALSE ELSE resyncPending
              /\ finalized' = finalized
              /\ committed' = committed
              /\ bodyCommits' = bodyCommits
              /\ metadataCommits' = metadataCommits
  /\ UNCHANGED <<nextSeq, sourceChars, finalEmitted, errorFinalized, reopens,
                 watermark, resyncId>>

Deliver == \E event \in inflight: Accept(event, FALSE)

Duplicate ==
  /\ ~(\E e \in inflight: e.seq <= lastSeq \/ e.seq <= watermark)
  /\ \E event \in inflight: Accept(event, TRUE)

Lose == \E event \in inflight:
  /\ inflight' = inflight \ {event}
  /\ UNCHANGED <<nextSeq, sourceChars, finalEmitted, errorFinalized, reopens,
                 lastSeq, watermark, resyncPending, resyncId, awaitingBase, live,
                 finalized, committed, bodyCommits, metadataCommits,
                 recoveryPending, staleAccepted>>

\* Rejects duplicate (seq <= lastSeq) and watermark-stale (seq <= watermark) events
\* without triggering gap handling or mutating live/committed state.
DiscardStale == \E event \in inflight:
  /\ (event.seq <= lastSeq \/ event.seq <= watermark)
  /\ inflight' = inflight \ {event}
  /\ UNCHANGED <<nextSeq, sourceChars, finalEmitted, errorFinalized, reopens,
                 lastSeq, watermark, resyncPending, resyncId, awaitingBase, live,
                 finalized, committed, bodyCommits, metadataCommits,
                 recoveryPending, staleAccepted>>

FocusVerify ==
  /\ finalEmitted
  /\ committed # MaxChars
  /\ ~recoveryPending
  /\ recoveryPending' = TRUE
  /\ UNCHANGED <<nextSeq, sourceChars, finalEmitted, errorFinalized, reopens,
                 inflight, lastSeq, watermark, resyncPending, resyncId,
                 awaitingBase, live, finalized, committed, bodyCommits,
                 metadataCommits, staleAccepted>>

\* Canonical SQLite + runtime recovery advances watermark to reject stale in-flight events
\* and commits terminal state cleanly once finalEmitted.
CanonicalRecover ==
  /\ recoveryPending
  /\ recoveryPending' = FALSE
  /\ watermark' = IF nextSeq - 1 > watermark THEN nextSeq - 1 ELSE watermark
  /\ IF finalEmitted
     THEN /\ live' = 0
          /\ awaitingBase' = FALSE
          /\ resyncPending' = FALSE
          /\ finalized' = TRUE
          /\ committed' = MaxChars
     ELSE UNCHANGED <<live, awaitingBase, resyncPending, finalized, committed>>
  /\ UNCHANGED <<nextSeq, sourceChars, finalEmitted, errorFinalized, reopens,
                 inflight, lastSeq, resyncId, bodyCommits, metadataCommits,
                 staleAccepted>>

Quiesce ==
  /\ nextSeq > MaxEvents
  /\ inflight = {}
  /\ ~recoveryPending
  /\ ~resyncPending
  /\ ~(finalEmitted /\ committed # MaxChars)
  /\ UNCHANGED vars

Next ==
  \/ EmitDelta \/ EmitSnapshot \/ EmitNonFinal \/ EmitErrorFinal \/ StreamReopen
  \/ EmitFinal \/ EmitMetadataFinal
  \/ RequestResync \/ EmitResyncDone \/ ResyncFail
  \/ Deliver \/ Duplicate \/ Lose \/ DiscardStale
  \/ FocusVerify \/ CanonicalRecover \/ Quiesce

Spec ==
  /\ Init
  /\ [][Next]_vars
  /\ WF_vars(FocusVerify)
  /\ WF_vars(CanonicalRecover)
  /\ WF_vars(ResyncFail)

TypeInvariant ==
  /\ nextSeq \in 1..(MaxEvents + 1)
  /\ sourceChars \in 0..MaxChars
  /\ finalEmitted \in BOOLEAN
  /\ errorFinalized \in BOOLEAN
  /\ reopens \in 0..MaxReopens
  /\ inflight \subseteq Events
  /\ Cardinality(inflight) <= MaxInflight
  /\ lastSeq \in 0..MaxEvents
  /\ watermark \in 0..MaxEvents
  /\ resyncPending \in BOOLEAN
  /\ resyncId \in 0..MaxResyncs
  /\ awaitingBase \in BOOLEAN
  /\ live \in 0..MaxChars
  /\ finalized \in BOOLEAN
  /\ committed \in 0..MaxChars
  /\ bodyCommits \in 0..1
  /\ metadataCommits \in 0..MaxEvents
  /\ recoveryPending \in BOOLEAN
  /\ staleAccepted \in BOOLEAN

CommittedCorrect == committed # 0 => committed = MaxChars
NoLiveAfterCommittedFinal == committed = MaxChars => live = 0
NoBodyWhileAwaiting == awaitingBase => live = 0
TerminalBodyAtMostOnce == bodyCommits <= 1
LiveNotAhead == live <= sourceChars
NoStaleAfterWatermark == ~staleAccepted /\ watermark < nextSeq
NoResyncWithoutPendingBarrier ==
  /\ (resyncPending => resyncId > 0)
  /\ \A e \in inflight: e.kind = "resync_done" => (e.value >= 1 /\ e.value <= resyncId)
NoLiveAfterFinalized == finalized => (live = 0 /\ ~awaitingBase)
ReopenBounds ==
  /\ reopens <= MaxReopens
  /\ errorFinalized => (~finalEmitted /\ reopens < MaxReopens)

EventuallyCommitted == finalEmitted ~> committed = MaxChars
ResyncEventuallyResolves == resyncPending ~> ~resyncPending

====
