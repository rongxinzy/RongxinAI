import crypto from 'node:crypto';
import { app, net } from 'electron';

import {
  DEFAULT_TELEMETRY_ENDPOINT,
  TELEMETRY_ENABLED_STORE_KEY,
  TELEMETRY_INSTALL_ID_STORE_KEY,
  type TelemetryEvent,
  type TelemetryPayload,
} from '../../shared/telemetry/constants';
import { resolveBuildVariant } from '../libs/appUpdateBuildFlavor';
import { readChannelPreference } from '../libs/appUpdateChannelPreference';
import type { SqliteStore } from '../sqliteStore';

const TELEMETRY_REQUEST_TIMEOUT_MS = 5_000;

export interface TelemetryClientOptions {
  enterpriseBuild?: boolean;
  endpoint?: string;
  isPackaged?: boolean;
  version?: string;
  platform?: NodeJS.Platform;
  arch?: string;
  edition?: string;
  fetchFn?: (url: string, init: RequestInit) => Promise<{ ok: boolean; status: number }>;
}

/**
 * Minimal fire-and-forget telemetry client targeting Cloudflare Workers Analytics Engine.
 * Sends only anonymous install UUID, app version, platform/edition/channel, and bounded event detail.
 */
export class TelemetryClient {
  private readonly store: SqliteStore;
  private readonly enterpriseBuild: boolean;
  private readonly endpoint: string;
  private readonly explicitEndpoint: boolean;
  private readonly isPackaged: boolean;
  private readonly version: string;
  private readonly platform: NodeJS.Platform;
  private readonly arch: string;
  private readonly edition: string;
  private readonly fetchFn: (
    url: string,
    init: RequestInit,
  ) => Promise<{ ok: boolean; status: number }>;

  constructor(store: SqliteStore, options: TelemetryClientOptions = {}) {
    this.store = store;
    this.enterpriseBuild = options.enterpriseBuild === true;
    const envEndpoint = process.env.ZHIYUAN_TELEMETRY_URL?.trim();
    const configured = options.endpoint?.trim() || envEndpoint || '';
    this.explicitEndpoint = Boolean(configured);
    this.endpoint = configured || DEFAULT_TELEMETRY_ENDPOINT;
    this.isPackaged = options.isPackaged ?? app.isPackaged;
    this.version = options.version ?? app.getVersion();
    this.platform = options.platform ?? process.platform;
    this.arch = options.arch ?? process.arch;
    this.edition = options.edition ?? resolveBuildVariant();
    this.fetchFn = options.fetchFn ?? ((url, init) => net.fetch(url, init));
  }

  isEnabled(): boolean {
    if (this.enterpriseBuild) return false;
    if (!this.isPackaged && !this.explicitEndpoint) return false;
    return this.store.get<boolean>(TELEMETRY_ENABLED_STORE_KEY) !== false;
  }

  private getOrCreateInstallId(): string {
    const existing = this.store.get<string>(TELEMETRY_INSTALL_ID_STORE_KEY);
    if (typeof existing === 'string' && existing.trim()) {
      return existing.trim();
    }
    const created = crypto.randomUUID();
    this.store.set(TELEMETRY_INSTALL_ID_STORE_KEY, created);
    return created;
  }

  async send(event: TelemetryEvent, detail?: string): Promise<boolean> {
    if (!this.isEnabled()) return false;

    const payload: TelemetryPayload = {
      event,
      installId: this.getOrCreateInstallId(),
      version: this.version,
      platform: this.platform,
      arch: this.arch,
      edition: this.edition,
      channel: readChannelPreference(this.store),
      ...(detail?.trim() ? { detail: detail.trim().slice(0, 64) } : {}),
    };

    try {
      const response = await this.fetchFn(this.endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(TELEMETRY_REQUEST_TIMEOUT_MS),
      });
      if (!response.ok) {
        console.debug(`[Telemetry] endpoint rejected ${event} with HTTP ${response.status}`);
        return false;
      }
      return true;
    } catch (error) {
      console.debug(`[Telemetry] failed to report ${event}:`, error);
      return false;
    }
  }
}
