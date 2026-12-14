---- MODULE Updater ----
EXTENDS Naturals

Statuses == {"idle", "checking", "available", "downloading", "paused",
             "verifying", "ready", "installing", "up_to_date", "error"}

VARIABLES status, target, latest, stagedValid, readyFresh,
          downloadActive, installInFlight, installVerified,
          handedOff, windowsHidden

vars == <<status, target, latest, stagedValid, readyFresh,
          downloadActive, installInFlight, installVerified,
          handedOff, windowsHidden>>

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

PublishNewer ==
  /\ ~handedOff
  /\ latest = 1
  /\ latest' = 2
  /\ UNCHANGED <<status, target, stagedValid, readyFresh, downloadActive,
                 installInFlight, installVerified, handedOff, windowsHidden>>

BeginCheck ==
  /\ ~handedOff
  /\ status \in {"idle", "up_to_date", "available", "ready", "error"}
  /\ status' = "checking"
  /\ UNCHANGED <<target, latest, stagedValid, readyFresh, downloadActive,
                 installInFlight, installVerified, handedOff, windowsHidden>>

CheckNoUpdate ==
  /\ status = "checking"
  /\ status' = "up_to_date"
  /\ target' = 0
  /\ stagedValid' = FALSE
  /\ readyFresh' = FALSE
  /\ UNCHANGED <<latest, downloadActive, installInFlight, installVerified,
                 handedOff, windowsHidden>>

CheckFound ==
  /\ status = "checking"
  /\ status' = "available"
  /\ target' = latest
  /\ stagedValid' = FALSE
  /\ readyFresh' = FALSE
  /\ UNCHANGED <<latest, downloadActive, installInFlight, installVerified,
                 handedOff, windowsHidden>>

StartDownload ==
  /\ status = "available"
  /\ target # 0
  /\ status' = "downloading"
  /\ downloadActive' = TRUE
  /\ UNCHANGED <<target, latest, stagedValid, readyFresh, installInFlight,
                 installVerified, handedOff, windowsHidden>>

Pause ==
  /\ status = "downloading"
  /\ downloadActive
  /\ status' = "paused"
  /\ downloadActive' = FALSE
  /\ UNCHANGED <<target, latest, stagedValid, readyFresh, installInFlight,
                 installVerified, handedOff, windowsHidden>>

Resume ==
  /\ status = "paused"
  /\ status' = "downloading"
  /\ downloadActive' = TRUE
  /\ UNCHANGED <<target, latest, stagedValid, readyFresh, installInFlight,
                 installVerified, handedOff, windowsHidden>>

Cancel ==
  /\ status \in {"downloading", "paused"}
  /\ status' = "available"
  /\ downloadActive' = FALSE
  /\ stagedValid' = FALSE
  /\ readyFresh' = FALSE
  /\ UNCHANGED <<target, latest, installInFlight, installVerified,
                 handedOff, windowsHidden>>

DownloadSuccess ==
  /\ status = "downloading"
  /\ downloadActive
  /\ status' = "verifying"
  /\ downloadActive' = FALSE
  /\ UNCHANGED <<target, latest, stagedValid, readyFresh, installInFlight,
                 installVerified, handedOff, windowsHidden>>

DownloadFailure ==
  /\ status \in {"downloading", "verifying"}
  /\ status' = "error"
  /\ downloadActive' = FALSE
  /\ stagedValid' = FALSE
  /\ readyFresh' = FALSE
  /\ UNCHANGED <<target, latest, installInFlight, installVerified,
                 handedOff, windowsHidden>>

VerifySame ==
  /\ status = "verifying"
  /\ latest = target
  /\ status' = "ready"
  /\ stagedValid' = TRUE
  /\ readyFresh' = TRUE
  /\ UNCHANGED <<target, latest, downloadActive, installInFlight,
                 installVerified, handedOff, windowsHidden>>

VerifyNewer ==
  /\ status = "verifying"
  /\ latest > target
  /\ status' = "available"
  /\ target' = latest
  /\ stagedValid' = FALSE
  /\ readyFresh' = FALSE
  /\ UNCHANGED <<latest, downloadActive, installInFlight, installVerified,
                 handedOff, windowsHidden>>

StartInstall ==
  /\ status = "ready"
  /\ stagedValid
  /\ readyFresh
  /\ status' = "installing"
  /\ installInFlight' = TRUE
  /\ installVerified' = TRUE
  /\ UNCHANGED <<target, latest, stagedValid, readyFresh, downloadActive,
                 handedOff, windowsHidden>>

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
  /\ UNCHANGED <<latest, downloadActive, handedOff, windowsHidden>>

InstallHandoff ==
  /\ status = "installing"
  /\ installInFlight
  /\ installVerified
  /\ readyFresh
  /\ handedOff' = TRUE
  /\ installInFlight' = FALSE
  /\ windowsHidden' = TRUE
  /\ UNCHANGED <<status, target, latest, stagedValid, readyFresh,
                 downloadActive, installVerified>>

InstallFailure ==
  /\ status = "installing"
  /\ installInFlight
  /\ status' = "error"
  /\ installInFlight' = FALSE
  /\ installVerified' = FALSE
  /\ windowsHidden' = FALSE
  /\ UNCHANGED <<target, latest, stagedValid, readyFresh, downloadActive, handedOff>>

Invalidate ==
  /\ ~handedOff
  /\ status' = "idle"
  /\ target' = 0
  /\ stagedValid' = FALSE
  /\ downloadActive' = FALSE
  /\ UNCHANGED <<latest, readyFresh, installInFlight, installVerified,
                 handedOff, windowsHidden>>

Quiesce == handedOff /\ UNCHANGED vars

Next ==
  \/ PublishNewer \/ BeginCheck \/ CheckNoUpdate \/ CheckFound
  \/ StartDownload \/ Pause \/ Resume \/ Cancel
  \/ DownloadSuccess \/ DownloadFailure \/ VerifySame \/ VerifyNewer
  \/ StartInstall \/ InstallFreshnessNewer \/ InstallHandoff \/ InstallFailure
  \/ Invalidate \/ Quiesce

Spec == Init /\ [][Next]_vars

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

ReadyMeansVerified == status = "ready" => stagedValid /\ readyFresh /\ target # 0
NoDownloadAfterCancel == status \in {"idle", "available"} => ~downloadActive
FailureRestoresWindows == status = "error" => ~windowsHidden
HandoffOnlyWhileInstalling == handedOff => status = "installing"
HandoffTargetsCurrentManifest == handedOff => target = latest

====
