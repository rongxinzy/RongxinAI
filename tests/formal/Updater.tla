---- MODULE Updater ----
EXTENDS Naturals

CONSTANTS MaxOpGen
ASSUME MaxOpGen \in Nat /\ MaxOpGen > 1

Statuses == {"idle", "checking", "available", "downloading",
             "verifying", "ready", "installing", "up_to_date", "error"}

VARIABLES status, target, latest, stagedValid, readyFresh,
          downloadActive, installInFlight, installVerified,
          handedOff, windowsHidden, opGen, dlGen, staleDl

vars == <<status, target, latest, stagedValid, readyFresh,
          downloadActive, installInFlight, installVerified,
          handedOff, windowsHidden, opGen, dlGen, staleDl>>

Init ==
  /\ status = "idle"
  /\ target = 0
  /\ latest = 1
  /\ stagedValid = FALSE
  /\ readyFresh = FALSE
  /\ downloadActive = FALSE
  /\ installInFlight = FALSE
  /\ installVerified = FALSE
  /\ handedOff = FALSE
  /\ windowsHidden = FALSE
  /\ opGen = 1
  /\ dlGen = 0
  /\ staleDl = FALSE

PublishNewer ==
  /\ ~handedOff
  /\ latest = 1
  /\ latest' = 2
  /\ UNCHANGED <<status, target, stagedValid, readyFresh, downloadActive,
                 installInFlight, installVerified, handedOff, windowsHidden,
                 opGen, dlGen, staleDl>>

BeginCheck ==
  /\ ~handedOff
  /\ status \in {"idle", "up_to_date", "available", "ready", "error"}
  /\ status' = "checking"
  /\ stagedValid' = FALSE
  /\ readyFresh' = FALSE
  /\ UNCHANGED <<target, latest, downloadActive, installInFlight,
                 installVerified, handedOff, windowsHidden, opGen, dlGen, staleDl>>

CheckNoUpdate ==
  /\ status = "checking"
  /\ status' = "up_to_date"
  /\ target' = 0
  /\ stagedValid' = FALSE
  /\ readyFresh' = FALSE
  /\ UNCHANGED <<latest, downloadActive, installInFlight, installVerified,
                 handedOff, windowsHidden, opGen, dlGen, staleDl>>

CheckFound ==
  /\ status = "checking"
  /\ status' = "available"
  /\ target' = latest
  /\ stagedValid' = FALSE
  /\ readyFresh' = FALSE
  /\ UNCHANGED <<latest, downloadActive, installInFlight, installVerified,
                 handedOff, windowsHidden, opGen, dlGen, staleDl>>

CheckFailure ==
  /\ status = "checking"
  /\ status' = "error"
  /\ target' = 0
  /\ stagedValid' = FALSE
  /\ readyFresh' = FALSE
  /\ UNCHANGED <<latest, downloadActive, installInFlight, installVerified,
                 handedOff, windowsHidden, opGen, dlGen, staleDl>>

StartDownload ==
  /\ status = "available"
  /\ target # 0
  /\ ~handedOff
  /\ status' = "downloading"
  /\ downloadActive' = TRUE
  /\ dlGen' = opGen
  /\ UNCHANGED <<target, latest, stagedValid, readyFresh, installInFlight,
                 installVerified, handedOff, windowsHidden, opGen, staleDl>>

\* Cancelling bumps operation generation, returns to available (target known),
\* and fences any detached native background download so it cannot resurrect ready.
Cancel ==
  /\ status \in {"downloading", "verifying"}
  /\ opGen < MaxOpGen
  /\ status' = "available"
  /\ downloadActive' = FALSE
  /\ stagedValid' = FALSE
  /\ readyFresh' = FALSE
  /\ opGen' = opGen + 1
  /\ dlGen' = 0
  /\ staleDl' = (staleDl \/ downloadActive)
  /\ UNCHANGED <<target, latest, installInFlight, installVerified,
                 handedOff, windowsHidden>>

DownloadSuccess ==
  /\ status = "downloading"
  /\ downloadActive
  /\ dlGen = opGen
  /\ status' = "verifying"
  /\ downloadActive' = FALSE
  /\ dlGen' = 0
  /\ UNCHANGED <<target, latest, stagedValid, readyFresh, installInFlight,
                 installVerified, handedOff, windowsHidden, opGen, staleDl>>

DownloadFailure ==
  /\ status = "downloading"
  /\ downloadActive
  /\ dlGen = opGen
  /\ status' = "error"
  /\ downloadActive' = FALSE
  /\ stagedValid' = FALSE
  /\ readyFresh' = FALSE
  /\ dlGen' = 0
  /\ UNCHANGED <<target, latest, installInFlight, installVerified,
                 handedOff, windowsHidden, opGen, staleDl>>

\* Late completion of a cancelled/invalidated background download is fenced and dropped.
StaleDownloadSettled ==
  /\ staleDl
  /\ staleDl' = FALSE
  /\ UNCHANGED <<status, target, latest, stagedValid, readyFresh,
                 downloadActive, installInFlight, installVerified,
                 handedOff, windowsHidden, opGen, dlGen>>

VerifySame ==
  /\ status = "verifying"
  /\ latest = target
  /\ status' = "ready"
  /\ stagedValid' = TRUE
  /\ readyFresh' = TRUE
  /\ UNCHANGED <<target, latest, downloadActive, installInFlight,
                 installVerified, handedOff, windowsHidden, opGen, dlGen, staleDl>>

VerifyNewer ==
  /\ status = "verifying"
  /\ latest > target
  /\ status' = "available"
  /\ target' = latest
  /\ stagedValid' = FALSE
  /\ readyFresh' = FALSE
  /\ UNCHANGED <<latest, downloadActive, installInFlight, installVerified,
                 handedOff, windowsHidden, opGen, dlGen, staleDl>>

\* Integrity/SHA-256 verification failure during post-download verifying or pre-handoff install.
VerifyTampered ==
  /\ (status = "verifying" \/ (status = "installing" /\ installInFlight))
  /\ status' = "error"
  /\ stagedValid' = FALSE
  /\ readyFresh' = FALSE
  /\ installInFlight' = FALSE
  /\ installVerified' = FALSE
  /\ windowsHidden' = FALSE
  /\ UNCHANGED <<target, latest, downloadActive, handedOff, opGen, dlGen, staleDl>>

StartInstall ==
  /\ status = "ready"
  /\ stagedValid
  /\ readyFresh
  /\ status' = "installing"
  /\ installInFlight' = TRUE
  /\ installVerified' = TRUE
  /\ windowsHidden' = TRUE
  /\ UNCHANGED <<target, latest, stagedValid, readyFresh, downloadActive,
                 handedOff, opGen, dlGen, staleDl>>

\* Retry pre-handoff install failure when the staged artifact was not tampered.
RetryInstall ==
  /\ status = "error"
  /\ stagedValid
  /\ readyFresh
  /\ target # 0
  /\ ~handedOff
  /\ status' = "installing"
  /\ installInFlight' = TRUE
  /\ installVerified' = TRUE
  /\ windowsHidden' = TRUE
  /\ UNCHANGED <<target, latest, stagedValid, readyFresh, downloadActive,
                 handedOff, opGen, dlGen, staleDl>>

InstallFreshnessNewer ==
  /\ status = "installing"
  /\ installInFlight
  /\ latest > target
  /\ status' = "available"
  /\ target' = latest
  /\ stagedValid' = FALSE
  /\ readyFresh' = FALSE
  /\ installInFlight' = FALSE
  /\ installVerified' = FALSE
  /\ windowsHidden' = FALSE
  /\ UNCHANGED <<latest, downloadActive, handedOff, opGen, dlGen, staleDl>>

\* Freshness check (latest = target) required at handoff commit point.
InstallHandoff ==
  /\ status = "installing"
  /\ installInFlight
  /\ installVerified
  /\ stagedValid
  /\ readyFresh
  /\ latest = target
  /\ handedOff' = TRUE
  /\ installInFlight' = FALSE
  /\ windowsHidden' = TRUE
  /\ UNCHANGED <<status, target, latest, stagedValid, readyFresh,
                 downloadActive, installVerified, opGen, dlGen, staleDl>>

InstallFailure ==
  /\ status = "installing"
  /\ installInFlight
  /\ status' = "error"
  /\ installInFlight' = FALSE
  /\ installVerified' = FALSE
  /\ windowsHidden' = FALSE
  /\ UNCHANGED <<target, latest, stagedValid, readyFresh, downloadActive,
                 handedOff, opGen, dlGen, staleDl>>

\* Channel switch invalidation: refused once handed off or while install is in flight.
Invalidate ==
  /\ ~handedOff
  /\ ~installInFlight
  /\ opGen < MaxOpGen
  /\ status' = "idle"
  /\ target' = 0
  /\ stagedValid' = FALSE
  /\ readyFresh' = FALSE
  /\ downloadActive' = FALSE
  /\ installInFlight' = FALSE
  /\ installVerified' = FALSE
  /\ windowsHidden' = FALSE
  /\ opGen' = opGen + 1
  /\ dlGen' = 0
  /\ staleDl' = (staleDl \/ downloadActive)
  /\ UNCHANGED <<latest, handedOff>>

Quiesce == handedOff /\ ~staleDl /\ UNCHANGED vars

Next ==
  \/ PublishNewer \/ BeginCheck \/ CheckNoUpdate \/ CheckFound \/ CheckFailure
  \/ StartDownload \/ Cancel \/ DownloadSuccess \/ DownloadFailure
  \/ StaleDownloadSettled \/ VerifySame \/ VerifyNewer \/ VerifyTampered
  \/ StartInstall \/ RetryInstall \/ InstallFreshnessNewer \/ InstallHandoff
  \/ InstallFailure \/ Invalidate \/ Quiesce

Spec ==
  /\ Init
  /\ [][Next]_vars
  /\ WF_vars(InstallHandoff)
  /\ WF_vars(InstallFreshnessNewer)

TypeInvariant ==
  /\ status \in Statuses
  /\ target \in 0..2
  /\ latest \in 1..2
  /\ stagedValid \in BOOLEAN
  /\ readyFresh \in BOOLEAN
  /\ downloadActive \in BOOLEAN
  /\ installInFlight \in BOOLEAN
  /\ installVerified \in BOOLEAN
  /\ handedOff \in BOOLEAN
  /\ windowsHidden \in BOOLEAN
  /\ opGen \in 1..MaxOpGen
  /\ dlGen \in 0..MaxOpGen
  /\ staleDl \in BOOLEAN

ReadyMeansVerified == status = "ready" => stagedValid /\ readyFresh /\ target # 0
NoDownloadAfterCancel == status \in {"idle", "available"} => (~downloadActive /\ dlGen = 0)
FailureRestoresWindows == status = "error" => ~windowsHidden
WindowsHiddenOnlyWhileInstalling == windowsHidden => status = "installing"
HandoffOnlyWhileInstalling == handedOff => status = "installing"
HandoffTargetsCurrentManifest == handedOff => target = latest
GenerationFence == (downloadActive => dlGen = opGen) /\ (dlGen <= opGen)

InstallingEventuallySettles ==
  status = "installing" ~> (handedOff \/ status # "installing")

====
