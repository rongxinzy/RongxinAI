import type { ModelCapabilities } from '../providers';

export const AISphere = {
  HostProviderPrefix: 'zhiyuan-host-aisphere-',
  StoreKey: 'aisphere_binding',
  VerifyPath: '/v1/agent/is_aisphere',
  ModelsPath: '/v1/agent/models',
  ChatPath: '/v1/chat/completions',
} as const;

export const AISphereIpc = {
  Snapshot: 'aisphere:snapshot',
  Connect: 'aisphere:connect',
  Disconnect: 'aisphere:disconnect',
  Refresh: 'aisphere:refresh',
} as const;

export const AISphereStatus = {
  Unconfigured: 'unconfigured',
  Ready: 'ready',
  Unavailable: 'unavailable',
} as const;
export type AISphereStatus = (typeof AISphereStatus)[keyof typeof AISphereStatus];

export const AISphereModelRuntimeStatus = {
  Running: 'running',
  Stopped: 'stopped',
  Unknown: 'unknown',
} as const;

export interface AISphereModel {
  id: string;
  name: string;
  runtimeStatus: string;
  capabilities: Partial<ModelCapabilities>;
  contextWindow?: number;
  maxInput?: number;
  maxTokens?: number;
}

export interface AISphereSnapshot {
  address: string;
  status: AISphereStatus;
  models: AISphereModel[];
}

export const AISphereError = {
  InvalidAddress: 'aisphereInvalidAddress',
  InvalidPlatform: 'aisphereInvalidPlatform',
  InvalidModels: 'aisphereInvalidModels',
  Unavailable: 'aisphereUnavailable',
  MissingModel: 'aisphereMissingModel',
  ModelNotRunning: 'aisphereModelNotRunning',
  Busy: 'aisphereBusy',
  RequestRejected: 'aisphereRequestRejected',
} as const;
