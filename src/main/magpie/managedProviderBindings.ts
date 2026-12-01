import type { StrataProviderSnapshot } from './strataProviderBinding';
import type { MagpieHostProvider } from './hostProviders';
import type { ZhiyuanManagedProviderBridge } from '../enterpriseExtension/managedProviderBridge';
import type { LlamaCppRunningModelBinding } from '../libs/llamacppAgentBinding';
import { LOCAL_GPU_MAGPIE_PROVIDER_ID } from '../../shared/magpie/constants';
import { STRATA_MAGPIE_PROVIDER_ID } from '../../shared/strata/constants';
export interface LocalGpuSnapshot {
  baseUrl: string | null;
  models: readonly LlamaCppRunningModelBinding[];
}
/** One full source set prevents one managed backend from disabling another's providers. */
export class ManagedMagpieProviderBindings {
  private gpu: MagpieHostProvider | null = null;
  private strata: MagpieHostProvider | null = null;
  private refreshStrata?: () => Promise<StrataProviderSnapshot>;
  private gpuRevision = 0;
  private strataRevision = 0;
  private refreshGpu?: () => Promise<LocalGpuSnapshot>;
  private expectedStrataPort: number | null = null;
  constructor(
    private readonly enterprise: ZhiyuanManagedProviderBridge,
    private readonly sink: {
      syncHostProviders(providers: readonly MagpieHostProvider[]): Promise<void>;
    },
  ) {}
  setGpuReader(reader: () => Promise<LocalGpuSnapshot>): void {
    this.refreshGpu = reader;
  }
  setGpuSnapshot(baseUrl: string | null, models: readonly LlamaCppRunningModelBinding[]): void {
    this.gpuRevision++;
    this.gpu = null;
    if (!baseUrl || models.length === 0) return;
    const url = new URL(baseUrl);
    if (
      url.protocol !== 'http:' ||
      !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) ||
      !url.port ||
      url.username ||
      url.password ||
      url.search ||
      url.hash
    )
      throw new Error('Local GPU endpoint must be loopback');
    this.gpu = {
      id: LOCAL_GPU_MAGPIE_PROVIDER_ID,
      name: '本地 GPU',
      api: 'openai-completions',
      baseUrl,
      models: models.map(model => ({
        id: model.id,
        name: model.name,
        contextWindow: model.contextWindow ?? model.contextTokens,
        maxTokens: model.maxTokens,
        input: ['text'],
      })),
    };
  }
  setStrataReader(reader: () => Promise<StrataProviderSnapshot>): void {
    this.refreshStrata = reader;
  }
  setExpectedStrataPort(port: number): void {
    this.expectedStrataPort = port;
  }
  setStrataSnapshot(snapshot: StrataProviderSnapshot): void {
    this.strataRevision++;
    this.strata = null;
    if (!snapshot.baseUrl || snapshot.models.length === 0) return;
    const url = new URL(snapshot.baseUrl);
    if (
      url.protocol !== 'http:' ||
      !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) ||
      !url.port ||
      url.username ||
      url.password ||
      url.search ||
      url.hash
    ) {
      throw new Error('Strata host endpoint must be loopback');
    }
    if (this.expectedStrataPort !== null && url.port !== String(this.expectedStrataPort)) {
      throw new Error('Strata host endpoint must match the configured serve port');
    }
    this.strata = {
      id: STRATA_MAGPIE_PROVIDER_ID,
      name: 'Strata',
      api: 'openai-completions',
      baseUrl: snapshot.baseUrl,
      models: snapshot.models,
    };
  }
  async beforeCatalog(): Promise<void> {
    if (this.refreshGpu) {
      const revision = this.gpuRevision;
      try {
        const snapshot = await this.refreshGpu();
        if (revision === this.gpuRevision) this.setGpuSnapshot(snapshot.baseUrl, snapshot.models);
      } catch {
        if (revision === this.gpuRevision) this.gpu = null;
      }
    }
    if (this.refreshStrata) {
      const revision = this.strataRevision;
      try {
        const snapshot = await this.refreshStrata();
        if (revision === this.strataRevision) this.setStrataSnapshot(snapshot);
      } catch {
        if (revision === this.strataRevision) this.strata = null;
      }
    }
    await this.synchronize();
  }
  async synchronize(): Promise<void> {
    await this.sink.syncHostProviders([
      ...this.enterprise.hostProviders(),
      ...(this.gpu ? [this.gpu] : []),
      ...(this.strata ? [this.strata] : []),
    ]);
  }
  allowedModel(modelRef: string): boolean {
    return this.enterprise.allowedModel(modelRef);
  }
}
