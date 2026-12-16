export const TELEMETRY_ENABLED_STORE_KEY = 'app_telemetry_enabled';
export const TELEMETRY_INSTALL_ID_STORE_KEY = 'app_telemetry_install_id';
export const DEFAULT_TELEMETRY_ENDPOINT = 'https://updates.rongxzyai.com/v1/telemetry';

export const TelemetryEvent = {
  AppStart: 'app_start',
  UpdateApplied: 'update_applied',
  UpdateFailed: 'update_failed',
} as const;

export type TelemetryEvent = (typeof TelemetryEvent)[keyof typeof TelemetryEvent];

export interface TelemetryPayload {
  event: TelemetryEvent;
  installId: string;
  version: string;
  platform: string;
  arch: string;
  edition: string;
  channel: string;
  detail?: string;
}
