// Local inference: service and runtime
export const enLocalInferenceService: Record<string, string> = {
  localInferenceBackendSwitchRequiresStoppedService:
    'Unload running models before switching the inference engine version.',
  localInferenceCudaRequiresNvidiaGpu:
    'Local inference requires an NVIDIA CUDA GPU. No compatible NVIDIA GPU was detected on this device.',
  localInferenceCudaGpuRequired: 'NVIDIA CUDA GPU required',
  localInferenceRuntimeCudaDownloadHint:
    'Compatible NVIDIA GPU detected. Download and configure the recommended CUDA inference engine with one click.',
  localInferenceRuntimeCudaUnavailableHint:
    'Local inference requires an NVIDIA CUDA GPU, which was not detected on this device.',
  localInferenceRuntimeSettings: 'Inference Engine',
  localInferenceRuntimeReadyWithBackend: 'Current version: {backend}',
  localInferenceRuntimeNoSelectedVersion: 'Engine not installed',
  localInferenceRuntimeAdvancedVersion: 'Choose specific version',
  localInferenceRuntimeServiceRunning: 'Running',
  localInferenceRuntimeServiceNotRunning: 'Installed · Idle',
  localInferenceRuntimeServiceUnavailable: 'Engine not installed',
  localInferenceService: 'Local Inference Service',
  localInferenceResidencyImmediate: 'Immediately',
  localInferenceResidencyFiveMinutes: '5 minutes',
  localInferenceResidencyThirtyMinutes: '30 minutes',
  localInferenceResidencyOneHour: '1 hour',
  localInferenceResidencyForever: 'Keep loaded',
  localInferenceResidencySaved: 'Model keep-alive setting saved',
  localInferenceServiceConfigPortLabel: 'Port',
  localInferenceKeepRunningOnAppQuit: 'Keep service running after app quit',
  localInferenceInstall: 'Install Engine',
  localInferenceInstallEngine: 'Install Engine',
  localInferenceRuntimeCardTitle: 'Inference Engine',
  localInferenceRuntimeRetry: 'Retry Install',
  localInferenceBackendListFailed:
    'Could not load the available inference engine versions. Please try again or restart the app.',
  localInferenceBackendRecommendedLabel: 'Recommended',
  localInferenceBackendNone: 'No compatible version',
  localInferenceRuntimeReady: 'Local inference engine is installed and ready.',
  localInferenceRuntimeDownloading: 'Downloading: {name}',
  localInferenceRuntimeDownloadTotal: 'Total: {size}',
  localInferenceRuntimeDownloadSpeed: 'Speed: {speed}/s',
  localInferenceRuntimeDownloadProgress: 'Progress: {completed} / {total}',
  localInferenceRuntimeInstallCancelled: 'Installation cancelled.',
  localInferenceRuntimeEnableVersion: 'Enable Version',
  localInferenceRuntimeVersionSwitched: 'Switched to version: {version}.',
  localInferenceRuntimeBackgroundInstallContinues:
    'Version {version} is downloading in the background. Closing this panel will not interrupt it.',
  localInferenceRuntimeBackgroundInstallContinuesGeneric:
    'The inference engine is downloading in the background. Closing this panel will not interrupt it.',
  localInferenceRuntimeBackgroundInstallDone: 'Version {version} finished downloading.',
  localInferenceRuntimeBackgroundInstallFailed: 'Version {version} failed to download.',
  localInferenceRuntimeMissing:
    'Failed to install the inference engine. Check your network and try again.',
  localInferenceInstallExtracting: 'Extracting',
  localInferenceInstallVerifying: 'Verifying',
  localInferenceLoad: 'Load',
  localInferenceUnload: 'Unload',
  localInferenceCancelModelLoad: 'Cancel',
  localInferenceTelemetryVramUnit: 'VRAM',
  localInferenceTelemetryRamUnit: 'RAM',
  localInferenceTelemetrySystemMemory: 'System RAM',
  localInferenceTelemetryFree: '{size} free',
  localInferenceTelemetryIdle: 'Idle',
  localInferenceTelemetryRamSpill: '+{size} RAM',
  localInferenceHardwareDetails: 'View GPU and memory details',
  localInferenceLaunchRestartFailed:
    'Local inference did not enter the running state after restart',
  localInferenceLaunchContextExceedsTrainingLimit:
    'The requested context length {requested} exceeds the model training limit {trained}. Lower it before saving.',
};
