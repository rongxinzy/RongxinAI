---- MODULE Streaming ----
EXTENDS Naturals, FiniteSets

CONSTANTS MaxChars, MaxEvents
ASSUME MaxChars \in Nat /\ MaxChars > 0
ASSUME MaxEvents \in Nat /\ MaxEvents > MaxChars

Kinds == {"delta", "snapshot", "final", "meta_final", "non_final"}
Events == [seq: 1..MaxEvents, kind: Kinds, value: 0..MaxChars]

VARIABLES nextSeq, sourceChars, finalEmitted, inflight,
          lastSeq, awaitingBase, live, finalized, committed,
          bodyCommits, metadataCommits, recoveryPending

vars == <<nextSeq, sourceChars, finalEmitted, inflight,
          lastSeq, awaitingBase, live, finalized, committed,
          bodyCommits, metadataCommits, recoveryPending>>

Init ==
  /\ nextSeq = 1
  /\ sourceChars = 0
  /\ finalEmitted = FALSE
  /\ inflight = {}
  /\ lastSeq = 0
  /\ awaitingBase = FALSE
  /\ live = 0
  /\ finalized = FALSE
  /\ committed = 0
  /\ bodyCommits = 0
  /\ metadataCommits = 0
  /\ recoveryPending = FALSE

Emit(kind, value) ==
  /\ nextSeq <= MaxEvents
  /\ nextSeq' = nextSeq + 1
  /\ inflight' = inflight \union {[seq |-> nextSeq, kind |-> kind, value |-> value]}
  /\ UNCHANGED <<lastSeq, awaitingBase, live, finalized, committed,
                 bodyCommits, metadataCommits, recoveryPending>>

EmitDelta ==
  /\ ~finalEmitted
  /\ sourceChars < MaxChars
  /\ sourceChars' = sourceChars + 1
  /\ finalEmitted' = finalEmitted
  /\ Emit("delta", sourceChars + 1)

EmitSnapshot ==
  /\ ~finalEmitted
  /\ UNCHANGED <<sourceChars, finalEmitted>>
  /\ Emit("snapshot", sourceChars)

EmitNonFinal ==
  /\ ~finalEmitted
  /\ UNCHANGED <<sourceChars, finalEmitted>>
  /\ Emit("non_final", sourceChars)

EmitFinal ==
  /\ ~finalEmitted
  /\ sourceChars = MaxChars
  /\ sourceChars' = sourceChars
  /\ finalEmitted' = TRUE
  /\ Emit("final", MaxChars)

EmitMetadataFinal ==
  /\ finalEmitted
  /\ UNCHANGED <<sourceChars, finalEmitted>>
  /\ Emit("meta_final", MaxChars)

Accept(event, keep) ==
  /\ event \in inflight
  /\ event.seq > lastSeq
  /\ recoveryPending' = (recoveryPending \/ (event.seq > lastSeq + 1))
  /\ LET gap == event.seq > lastSeq + 1
         resetLive == IF gap THEN 0 ELSE live
         resetAwaiting == awaitingBase \/ gap
     IN
       /\ inflight' = IF keep THEN inflight ELSE inflight \ {event}
       /\ lastSeq' = event.seq
       /\ CASE event.kind = "delta" ->
              /\ live' = IF ~finalized /\ ~resetAwaiting /\ event.value = resetLive + 1
                         THEN event.value ELSE resetLive
              /\ awaitingBase' = resetAwaiting
              /\ finalized' = finalized
              /\ committed' = committed
              /\ bodyCommits' = bodyCommits
              /\ metadataCommits' = metadataCommits
            [] event.kind = "snapshot" ->
              /\ live' = IF ~finalized THEN event.value ELSE resetLive
              /\ awaitingBase' = IF ~finalized THEN FALSE ELSE resetAwaiting
              /\ finalized' = finalized
              /\ committed' = committed
              /\ bodyCommits' = bodyCommits
              /\ metadataCommits' = metadataCommits
            [] event.kind = "final" ->
              /\ live' = 0
              /\ awaitingBase' = FALSE
              /\ finalized' = TRUE
              /\ committed' = MaxChars
              /\ bodyCommits' = IF finalized THEN bodyCommits ELSE bodyCommits + 1
              /\ metadataCommits' = metadataCommits
            [] event.kind = "meta_final" ->
              /\ live' = resetLive
              /\ awaitingBase' = resetAwaiting
              /\ finalized' = TRUE
              /\ committed' = committed
              /\ bodyCommits' = bodyCommits
              /\ metadataCommits' = metadataCommits + 1
            [] event.kind = "non_final" ->
              /\ live' = resetLive
              /\ awaitingBase' = resetAwaiting
              /\ finalized' = finalized
              /\ committed' = committed
              /\ bodyCommits' = bodyCommits
              /\ metadataCommits' = metadataCommits
  /\ UNCHANGED <<nextSeq, sourceChars, finalEmitted>>

Deliver == \E event \in inflight: Accept(event, FALSE)
Duplicate == \E event \in inflight: Accept(event, TRUE)
Lose == \E event \in inflight:
  /\ inflight' = inflight \ {event}
  /\ UNCHANGED <<nextSeq, sourceChars, finalEmitted, lastSeq, awaitingBase,
                 live, finalized, committed, bodyCommits, metadataCommits, recoveryPending>>
DiscardDuplicate == \E event \in inflight:
  /\ event.seq <= lastSeq
  /\ inflight' = inflight \ {event}
  /\ UNCHANGED <<nextSeq, sourceChars, finalEmitted, lastSeq, awaitingBase,
                 live, finalized, committed, bodyCommits, metadataCommits, recoveryPending>>

FocusVerify ==
  /\ finalEmitted
  /\ committed # MaxChars
  /\ recoveryPending' = TRUE
  /\ UNCHANGED <<nextSeq, sourceChars, finalEmitted, inflight, lastSeq,
                 awaitingBase, live, finalized, committed, bodyCommits, metadataCommits>>

CanonicalRecover ==
  /\ recoveryPending
  /\ recoveryPending' = FALSE
  /\ IF finalEmitted
     THEN /\ live' = 0
          /\ awaitingBase' = FALSE
          /\ finalized' = TRUE
          /\ committed' = MaxChars
     ELSE UNCHANGED <<live, awaitingBase, finalized, committed>>
  /\ UNCHANGED <<nextSeq, sourceChars, finalEmitted, inflight, lastSeq,
                 bodyCommits, metadataCommits>>

Quiesce ==
  /\ nextSeq > MaxEvents
  /\ inflight = {}
  /\ ~recoveryPending
  /\ ~(finalEmitted /\ committed # MaxChars)
  /\ UNCHANGED vars

Next ==
  \/ EmitDelta \/ EmitSnapshot \/ EmitNonFinal \/ EmitFinal \/ EmitMetadataFinal
  \/ Deliver \/ Duplicate \/ Lose \/ DiscardDuplicate
  \/ FocusVerify \/ CanonicalRecover \/ Quiesce

Spec == Init /\ [][Next]_vars /\ WF_vars(FocusVerify) /\ WF_vars(CanonicalRecover)

TypeInvariant ==
  /\ nextSeq \in 1..(MaxEvents + 1)
  /\ sourceChars \in 0..MaxChars
  /\ finalEmitted \in BOOLEAN
  /\ inflight \subseteq Events
  /\ lastSeq \in 0..MaxEvents
  /\ awaitingBase \in BOOLEAN
  /\ live \in 0..MaxChars
  /\ finalized \in BOOLEAN
  /\ committed \in 0..MaxChars
  /\ bodyCommits \in 0..1
  /\ metadataCommits \in 0..MaxEvents
  /\ recoveryPending \in BOOLEAN

CommittedCorrect == committed # 0 => committed = MaxChars
NoLiveAfterCommittedFinal == committed = MaxChars => live = 0
NoBodyWhileAwaiting == awaitingBase => live = 0
TerminalBodyAtMostOnce == bodyCommits <= 1
LiveNotAhead == live <= sourceChars
EventuallyCommitted == finalEmitted ~> committed = MaxChars

====
