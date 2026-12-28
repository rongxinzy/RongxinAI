import { addAbortListener } from 'node:events';

import type {
  LlamaCppImportModelFilesResult,
  LlamaCppInstallModelInput,
  LlamaCppInstallProgress,
  LlamaCppModelInstallSnapshot,
  LlamaCppModelLaunchInput,
  LlamaCppModelLaunchResult,
  LlamaCppModelUnloadResult,
} from '../../../shared/llamacpp';
import {
  LlamaCppMemoryPolicy,
  LlamaCppModelLaunchLogPhase,
  LlamaCppModelResidencyMode,
} from '../../../shared/llamacpp';
import { t } from '../../i18n';
import type { LlamaCppManager } from '../../libs/llamacppManager';
import { createLlamaCppModelLaunchLogger } from '../../libs/llamacppModelLaunchLog';
import {
  getLlamaCppModelLoadFailureI18nKey,
  LlamaCppModelLoadError,
  LlamaCppModelLoadFailureReason,
} from '../../libs/llamacppModelLoadErrors';
import { planLlamaCppModelGpuPlacement } from '../../libs/llamacppModelGpuPlacement';
import { LlamaCppModelLoadLock } from '../../libs/llamacppModelLoadLock';
import { loadLlamaCppModelThroughPipeline } from '../../libs/llamacppModelLoadPipeline';
import type { LlamaCppModelResidencyManager } from '../../libs/llamacppModelResidencyManager';
import { evictIdleLlamaCppRouterModelsForLoad } from '../../libs/llamacppRouterEviction';
import type { LlamaCppRouterOrchestrator } from '../../libs/llamacppRouterOrchestrator';
import type { LlamaCppServiceTransitionLock } from '../../libs/llamacppServiceTransitionLock';
import { resolveLlamaCppHostServiceDefaults } from '../../libs/llamacppNvidiaEnvironment';
import { getNvidiaSmiSnapshot } from '../../libs/nvidiaSmi';
import { getSystemMemorySnapshot } from '../../libs/systemMemory';
import type { SqliteStore } from '../../sqliteStore';
import {
  applyStoredModelPreferencesToLaunchInput,
  getLlamaCppModelPreferenceInputName,
  getLlamaCppModelPreferences,
  getLlamaCppServiceConfig,
  isAbortError,
  sanitizeUpdatedModelPreferences,
  shouldRefreshLlamaCppModelBindings,
} from './config';
import {
  getLlamaCppLoadedModelLimitViolation,
  hasRecoveredVram,
  parsePositiveConfigInt,
  recordLocalModelMeta,
  throwIfLlamaCppModelLoadCancelled,
  toUserFacingLlamaCppModelLoadError,
  waitForLlamaCppModelUnloadConfirmation,
  type LlamaCppLocalModelMeta,
  type LlamaCppModelBindingRefreshResult,
} from './helpers';

const LLAMACPP_MODEL_PREFERENCES_KEY = 'llamacpp_model_preferences';
const LLAMACPP_UNLOAD_VRAM_POLL_TIMEOUT_MS = 5_000;
const LLAMACPP_UNLOAD_VRAM_POLL_INTERVAL_MS = 250;
const TERMINAL_INSTALL_PHASES = new Set<LlamaCppInstallProgress['phase']>([
  'done',
  'failed',
  'cancelled',
  'needs-manual',
]);
const GGUF_QUANTIZATION_PATTERN =
  /(?:^|[-_./])((?:ud[-_])?(?:q[234568](?:_[0-9]+)?(?:_[kmst](?:_?(?:xl|[sml]))?)?|iq[1-4]_[a-z0-9]+|tq[12]_0)|mxfp4(?:_moe)?|bf16|fp16|f16|f32)(?:[-_.]|$)/i;

function extractQuantizationFromPath(filePath: string): string | undefined {
  const base = filePath.split(/[\\/]+/).at(-1) ?? filePath;
  const match = base.match(GGUF_QUANTIZATION_PATTERN)?.[1];
  return match ? match.toUpperCase().replace(/^UD_/, 'UD-') : undefined;
}

export interface LlamaCppModelHandlerContext {
  manager: LlamaCppManager;
  router: LlamaCppRouterOrchestrator;
  residency: LlamaCppModelResidencyManager;
  serviceTransitionLock: LlamaCppServiceTransitionLock;
  localModelMetaByName: Map<string, LlamaCppLocalModelMeta>;
  lastUsedAtByModel: Map<string, number>;
  getStore: () => SqliteStore;
  runServiceTransition: <T>(action: () => Promise<T>) => Promise<T>;
  readRunningModels: () => ReturnType<LlamaCppRouterOrchestrator['listRunningModels']>;
  updateRunningModelBindings: (
    runningModels: Awaited<ReturnType<LlamaCppRouterOrchestrator['listRunningModels']>>,
    baseUrl?: string | null,
  ) => Promise<boolean>;
  refreshRunningModelBindings: (input?: {
    preserveExistingWhenEmpty?: boolean;
  }) => Promise<LlamaCppModelBindingRefreshResult>;
  sendProgress: (progress: LlamaCppInstallProgress) => void;
  sendModelLaunchLog: Parameters<typeof createLlamaCppModelLaunchLogger>[0]['emit'];
  clearModelLaunchLog?: (modelName: string) => void;
  getServiceGeneration?: () => number;
  isClosing?: () => boolean;
  registerImpl: (method: string, fn: (...args: never[]) => unknown) => void;
}

export function registerLlamaCppModelHandlers(ctx: LlamaCppModelHandlerContext): {
  hasActiveModelLoad: () => boolean;
  loadModelCore: (
    input: LlamaCppModelLaunchInput,
    signal?: AbortSignal,
  ) => Promise<LlamaCppModelLaunchResult>;
  abortActiveModelLoad: () => void;
  abortAll: () => void;
} {
  const loadModelLock = new LlamaCppModelLoadLock();
  let activeModelLoad: { modelName: string; controller: AbortController } | null = null;
  const activeUnloads = new Map<string, Promise<void>>();
  const activeInstalls = new Map<string, AbortController>();
  let modelInstallSnapshot: LlamaCppModelInstallSnapshot = { active: false };

  ctx.registerImpl('listLocalModels', async () => {
    return await ctx.manager.listLocalModels();
  });
  ctx.registerImpl('listRunningModels', ctx.readRunningModels);
  ctx.registerImpl('deleteModel', (_event: unknown, name: string) =>
    ctx.runServiceTransition(async () => {
      const result = await ctx.manager.deleteModel(name, (modelName, modelPath) =>
        ctx.residency.withModelUnavailable(modelName, async () => {
          await ctx.router.deleteModelFile(modelName, modelPath);
          ctx.residency.markUnloaded(modelName);
        }),
      );
      if (!result.success || !result.deleted || !result.removedModelName) {
        return result;
      }

      const store = ctx.getStore();
      const modelPreferences = getLlamaCppModelPreferences(store);
      if (modelPreferences[result.removedModelName]) {
        const { [result.removedModelName]: _removedPreference, ...nextPreferences } =
          modelPreferences;
        store.set(LLAMACPP_MODEL_PREFERENCES_KEY, nextPreferences);
      }
      ctx.clearModelLaunchLog?.(result.removedModelName);
      await ctx.refreshRunningModelBindings();
      return result;
    }),
  );
  ctx.registerImpl('getModelPreferences', async () => {
    return getLlamaCppModelPreferences(ctx.getStore());
  });
  ctx.registerImpl('setModelPreference', async (_event: unknown, input: unknown) => {
    const store = ctx.getStore();
    const current = getLlamaCppModelPreferences(store);
    const next = sanitizeUpdatedModelPreferences(current, input);
    store.set(LLAMACPP_MODEL_PREFERENCES_KEY, next);
    const modelName = getLlamaCppModelPreferenceInputName(input);
    if (modelName) {
      // Immediately reschedule/cancel any armed idle-eviction timer for this model.
      ctx.residency.refreshPolicy(modelName);
      if (shouldRefreshLlamaCppModelBindings(current[modelName], next[modelName])) {
        await ctx.refreshRunningModelBindings();
      }
    }
    return next;
  });
  ctx.registerImpl('importModelFiles', async (_event: unknown, input: unknown) => {
    const paths = Array.isArray(input)
      ? input.filter(
          (value): value is string => typeof value === 'string' && value.trim().length > 0,
        )
      : [];
    if (paths.length === 0) {
      const result: LlamaCppImportModelFilesResult = {
        success: true,
        importedModels: [],
        skippedPaths: [],
      };
      return result;
    }
    const importedModels = await ctx.manager.importModelFiles(paths);
    const result: LlamaCppImportModelFilesResult = {
      success: true,
      importedModels,
      skippedPaths: paths.filter(filePath => !filePath.trim().toLowerCase().endsWith('.gguf')),
    };
    return result;
  });

  const loadModelCore = async (
    input: LlamaCppModelLaunchInput,
    signal?: AbortSignal,
  ): Promise<LlamaCppModelLaunchResult> => {
    const modelName = input.model.trim();
    const launchLogger = createLlamaCppModelLaunchLogger({
      modelName,
      emit: ctx.sendModelLaunchLog,
    });
    launchLogger.info(LlamaCppModelLaunchLogPhase.Requested, undefined, { modelName });
    if (!modelName) {
      launchLogger.error(LlamaCppModelLaunchLogPhase.Failed, undefined, 'Model name is required');
      throw new Error(
        t(getLlamaCppModelLoadFailureI18nKey(LlamaCppModelLoadFailureReason.ModelNotFound)),
      );
    }
    if (ctx.serviceTransitionLock.isActive()) {
      launchLogger.error(
        LlamaCppModelLaunchLogPhase.Failed,
        undefined,
        'Service transition is active',
      );
      throw new Error(t('llamacppLoadModelServiceUnavailable'));
    }
    const loadServiceGen = ctx.getServiceGeneration?.();
    return await loadModelLock.runExclusive(
      modelName,
      async () => {
        const controller = new AbortController();
        const externalAbortListener = signal
          ? addAbortListener(signal, () => controller.abort(signal.reason))
          : undefined;
        if (signal?.aborted) controller.abort(signal.reason);
        activeModelLoad = { modelName, controller };
        const isServiceGenerationCurrent = (): boolean =>
          ctx.getServiceGeneration === undefined || ctx.getServiceGeneration() === loadServiceGen;
        const assertServiceCurrent = (): void => {
          throwIfLlamaCppModelLoadCancelled(controller.signal);
          if (ctx.serviceTransitionLock.isActive() || !isServiceGenerationCurrent()) {
            controller.abort(
              new DOMException('The local inference service was stopped.', 'AbortError'),
            );
            throw new Error(t('llamacppLoadModelServiceUnavailable'));
          }
        };
        let evictedAnyModel = false;
        let bindingsUpdated = false;
        try {
          const pendingUnload = activeUnloads.get(modelName);
          if (pendingUnload) {
            await pendingUnload.catch((): undefined => undefined);
          }
          assertServiceCurrent();
          const store = ctx.getStore();
          const serviceConfig = await resolveLlamaCppHostServiceDefaults(
            getLlamaCppServiceConfig(store),
          );
          const inputWithPreferences = applyStoredModelPreferencesToLaunchInput(store, input);
          launchLogger.info(LlamaCppModelLaunchLogPhase.CheckingService);
          assertServiceCurrent();

          // Validate target model file, runtime probe, and GPU placement BEFORE
          // evicting any healthy running models.
          const localModels = await ctx.manager.listLocalModels(controller.signal);
          recordLocalModelMeta(localModels, ctx.localModelMetaByName);
          assertServiceCurrent();
          const targetModel = localModels.find(
            model =>
              model.name === modelName || model.id === modelName || model.model === modelName,
          );
          launchLogger.info(LlamaCppModelLaunchLogPhase.PreparingModel, undefined, {
            modelFound: Boolean(targetModel),
            modelSizeBytes: targetModel?.size,
            modelPath: targetModel?.path,
          });
          launchLogger.info(LlamaCppModelLaunchLogPhase.CheckingRuntime);
          if (!targetModel?.path) {
            const error = new Error(
              t(getLlamaCppModelLoadFailureI18nKey(LlamaCppModelLoadFailureReason.ModelNotFound)),
            );
            launchLogger.error(LlamaCppModelLaunchLogPhase.Failed, undefined, error);
            throw toUserFacingLlamaCppModelLoadError(error);
          }

          const runtimeCapabilities = await ctx.manager
            .getRuntimeCapabilities(controller.signal)
            .catch(error => {
              assertServiceCurrent();
              const failure =
                error instanceof LlamaCppModelLoadError
                  ? error
                  : new LlamaCppModelLoadError({
                      reason: LlamaCppModelLoadFailureReason.RuntimeUnavailable,
                      detail: error instanceof Error ? error.message : String(error),
                    });
              launchLogger.error(LlamaCppModelLaunchLogPhase.Failed, undefined, failure);
              throw toUserFacingLlamaCppModelLoadError(failure);
            });
          assertServiceCurrent();
          let nvidiaSnapshot = await getNvidiaSmiSnapshot().catch((): null => null);
          assertServiceCurrent();
          const parallel =
            serviceConfig.kvUnified === false
              ? parsePositiveConfigInt(serviceConfig.parallel)
              : undefined;
          const globalMoeCacheMib = parsePositiveConfigInt(serviceConfig.moeCacheMib);
          const baseLaunchInput: LlamaCppModelLaunchInput = {
            ...inputWithPreferences,
            model: modelName,
            modelPath: targetModel.path,
            ...(targetModel.mmprojPath ? { mmprojPath: targetModel.mmprojPath } : {}),
          };
          const basePlacementInput = {
            launchInput: baseLaunchInput,
            runtimeBackend: serviceConfig.runtimeBackend,
            runtimeCapabilities,
            memoryBudgetPercent: serviceConfig.memoryBudgetPercent,
            modelSizeBytes: targetModel.size,
            mmprojSizeBytes: targetModel.mmprojSizeBytes,
            parallel,
            globalMoeCacheMib,
            cacheTypeK: serviceConfig.cacheTypeK,
            cacheTypeV: serviceConfig.cacheTypeV,
            signal: controller.signal,
          };
          // Validate GPU/runtime/nCpuMoe before touching running models; defer the
          // live-free-VRAM manual memory budget check until after idle eviction can reclaim VRAM.
          const placementPrecheck = await planLlamaCppModelGpuPlacement({
            ...basePlacementInput,
            nvidiaSnapshot,
            systemMemorySnapshot: getSystemMemorySnapshot(),
            memoryPolicy: LlamaCppMemoryPolicy.Auto,
          });
          assertServiceCurrent();
          if (placementPrecheck.success === false) {
            const error = new LlamaCppModelLoadError({
              reason: placementPrecheck.reason,
              detail: placementPrecheck.detail,
            });
            launchLogger.error(LlamaCppModelLaunchLogPhase.Failed, undefined, error);
            throw toUserFacingLlamaCppModelLoadError(error);
          }

          let runningModels = await ctx.router.listRunningModels({ signal: controller.signal });
          assertServiceCurrent();
          let loadLimitViolation = getLlamaCppLoadedModelLimitViolation({
            modelsMax: serviceConfig.modelsMax,
            runningModels,
            targetModelName: modelName,
          });
          if (loadLimitViolation) {
            if (serviceConfig.memoryPolicy === LlamaCppMemoryPolicy.Manual) {
              // In Manual mode, fail before evicting healthy idle models when the target
              // still exceeds total GPU VRAM plus the configured host-RAM budget.
              const systemMemorySnapshot = getSystemMemorySnapshot();
              const manualUpperBoundPrecheck = await planLlamaCppModelGpuPlacement({
                ...basePlacementInput,
                nvidiaSnapshot: nvidiaSnapshot?.available
                  ? {
                      ...nvidiaSnapshot,
                      gpus: nvidiaSnapshot.gpus.map(gpu => ({
                        ...gpu,
                        memoryFreeMiB: gpu.memoryTotalMiB,
                      })),
                    }
                  : nvidiaSnapshot,
                systemMemorySnapshot: systemMemorySnapshot.available
                  ? {
                      ...systemMemorySnapshot,
                      freeMemoryMiB: systemMemorySnapshot.totalMemoryMiB,
                    }
                  : systemMemorySnapshot,
                memoryPolicy: LlamaCppMemoryPolicy.Manual,
              });
              assertServiceCurrent();
              if (manualUpperBoundPrecheck.success === false) {
                const error = new LlamaCppModelLoadError({
                  reason: manualUpperBoundPrecheck.reason,
                  detail: manualUpperBoundPrecheck.detail,
                });
                launchLogger.error(LlamaCppModelLaunchLogPhase.Failed, undefined, error);
                throw toUserFacingLlamaCppModelLoadError(error);
              }
            }
            const hasAtomicUnload = typeof ctx.residency.tryBeginUnload === 'function';
            // Router mode owns capacity: free room by evicting idle models
            // (never one with an active residency lease, busy/unknown /slots, or Forever-pinned).
            const freedModels = await evictIdleLlamaCppRouterModelsForLoad({
              limit: loadLimitViolation.limit,
              runningModelNames: runningModels.map(model =>
                (model.name || model.model || model.id || '').trim(),
              ),
              targetModelName: modelName,
              signal: controller.signal,
              lastUsedAt: candidateName => ctx.lastUsedAtByModel.get(candidateName),
              isPinned: candidateName =>
                ctx.residency.getSnapshot(candidateName)?.policy.mode ===
                  LlamaCppModelResidencyMode.Forever ||
                getLlamaCppModelPreferences(store)[candidateName]?.residency?.mode ===
                  LlamaCppModelResidencyMode.Forever,
              isInUse: candidateName =>
                (ctx.residency.getSnapshot(candidateName)?.activeRequests ?? 0) > 0,
              ...(hasAtomicUnload
                ? {
                    tryBeginUnload: (candidateName: string) =>
                      ctx.residency.tryBeginUnload(candidateName, { allowUntracked: true }),
                  }
                : {}),
              slotsBusy: async candidateName =>
                await ctx.router.getModelSlots(candidateName).then(slots => slots.busy),
              stopModel: async candidateName => {
                const status = await ctx.router.stopModel(candidateName);
                const stillRunning = status?.runningModels?.some(
                  model => (model.name || model.model || model.id || '').trim() === candidateName,
                );
                if (stillRunning) return { confirmed: false };
                evictedAnyModel = true;
                if (!hasAtomicUnload) {
                  ctx.residency.markUnloaded(candidateName);
                }
                return { confirmed: true };
              },
            });
            assertServiceCurrent();
            if (freedModels.length > 0) {
              launchLogger.info(LlamaCppModelLaunchLogPhase.LoadingModel, undefined, {
                evictedIdleModels: freedModels,
              });
              runningModels = await ctx.router.listRunningModels({ signal: controller.signal });
              assertServiceCurrent();
              // Re-probe VRAM after evicted workers have exited so placement sees freed memory.
              nvidiaSnapshot = await getNvidiaSmiSnapshot().catch((): null => null);
              assertServiceCurrent();
              loadLimitViolation = getLlamaCppLoadedModelLimitViolation({
                modelsMax: serviceConfig.modelsMax,
                runningModels,
                targetModelName: modelName,
              });
            }
          }
          if (loadLimitViolation) {
            launchLogger.error(LlamaCppModelLaunchLogPhase.Failed, undefined, loadLimitViolation);
            throw new Error(
              t('llamacppLoadModelLimitReached')
                .replace('{limit}', String(loadLimitViolation.limit))
                .replace('{next}', String(loadLimitViolation.next)),
            );
          }

          try {
            launchLogger.info(LlamaCppModelLaunchLogPhase.LoadingModel);
            const pipelineResult = await loadLlamaCppModelThroughPipeline({
              ...basePlacementInput,
              nvidiaSnapshot,
              systemMemorySnapshot: getSystemMemorySnapshot(),
              memoryPolicy: serviceConfig.memoryPolicy,
              defaultContextSize: parsePositiveConfigInt(serviceConfig.ctxSize),
              onLog: launchLogger.report,
              loadModel: async launchInput => {
                assertServiceCurrent();
                const routerStatus = await ctx.router.ensureModel(
                  {
                    ...launchInput,
                    model: modelName,
                    modelPath: targetModel.path,
                    ...(targetModel.mmprojPath ? { mmprojPath: targetModel.mmprojPath } : {}),
                  },
                  { signal: controller.signal },
                );
                return { success: true, runningModels: routerStatus.runningModels };
              },
              listRunningModels: () =>
                typeof ctx.router.listActiveModelsIfRunning === 'function'
                  ? ctx.router.listActiveModelsIfRunning()
                  : ctx.router.listRunningModels({
                      signal: controller.signal,
                      includeLoading: true,
                    }),
              unloadModel: async unloadModelName => {
                await ctx.router.stopModel(unloadModelName);
              },
            });
            assertServiceCurrent();
            ctx.lastUsedAtByModel.set(modelName, Date.now());
            const result: LlamaCppModelLaunchResult = {
              success: true,
              runningModels: pipelineResult.runningModels,
            };
            await ctx.updateRunningModelBindings(result.runningModels);
            bindingsUpdated = true;
            assertServiceCurrent();
            if (activeModelLoad?.controller === controller) {
              activeModelLoad = null;
            }
            launchLogger.info(LlamaCppModelLaunchLogPhase.Succeeded, undefined, {
              runningModelCount: result.runningModels.length,
            });
            return result;
          } catch (error) {
            if (controller.signal.aborted) {
              if (!ctx.isClosing?.() && isServiceGenerationCurrent()) {
                await ctx.router.stopModel(modelName);
                await ctx.refreshRunningModelBindings();
                bindingsUpdated = true;
              }
              launchLogger.info(LlamaCppModelLaunchLogPhase.Failed, 'Model startup cancelled');
              if (!isServiceGenerationCurrent()) {
                throw new Error(t('llamacppLoadModelServiceUnavailable'));
              }
              throw new Error(t('llamacppModelLoadCancelled'));
            }
            launchLogger.error(LlamaCppModelLaunchLogPhase.Failed, undefined, error);
            throw toUserFacingLlamaCppModelLoadError(error);
          }
        } finally {
          if (
            !bindingsUpdated &&
            evictedAnyModel &&
            !ctx.isClosing?.() &&
            isServiceGenerationCurrent()
          ) {
            await ctx.refreshRunningModelBindings().catch((): undefined => undefined);
          }
          externalAbortListener?.[Symbol.dispose]();
          if (activeModelLoad?.controller === controller) {
            activeModelLoad = null;
          }
        }
      },
      () => {
        launchLogger.error(
          LlamaCppModelLaunchLogPhase.Failed,
          undefined,
          'Another model load is in progress',
        );
        return new Error(t('llamacppModelLoadInProgress'));
      },
    );
  };

  ctx.registerImpl('loadModel', async (_event: unknown, input: LlamaCppModelLaunchInput) => {
    if (ctx.serviceTransitionLock.isActive()) {
      throw new Error(t('llamacppLoadModelServiceUnavailable'));
    }
    let result: LlamaCppModelLaunchResult | undefined;
    await ctx.residency.ensureReady(input.model, async () => {
      result = await loadModelCore(input);
    });
    return result ?? { success: true, runningModels: await ctx.readRunningModels() };
  });
  ctx.registerImpl('cancelModelLoad', async (_event: unknown, input: unknown) => {
    const activeLoad = activeModelLoad;
    const requestedModelName = typeof input === 'string' ? input.trim() : '';
    if (
      !activeLoad ||
      activeLoad.controller.signal.aborted ||
      (requestedModelName && requestedModelName !== activeLoad.modelName)
    ) {
      return { success: true, cancelled: false };
    }

    activeLoad.controller.abort();
    return {
      success: true,
      cancelled: true,
      modelName: activeLoad.modelName,
    };
  });
  ctx.registerImpl('unloadModel', async (_event: unknown, name: string) => {
    const modelName = name.trim();
    if (!modelName) throw new Error('Model name is required');
    if (activeModelLoad && activeModelLoad.modelName === modelName) {
      activeModelLoad.controller.abort(new DOMException('Model unload requested', 'AbortError'));
    }
    const unloadDeferred = Promise.withResolvers<void>();
    const previousUnload = activeUnloads.get(modelName);
    const currentUnload = (
      previousUnload ? previousUnload.catch(() => {}) : Promise.resolve()
    ).then(() => unloadDeferred.promise);
    activeUnloads.set(modelName, currentUnload);
    try {
      const beforeRunningModels = await ctx.readRunningModels();
      const unloadingModel = beforeRunningModels.find(
        model => model.name === modelName || model.model === modelName || model.id === modelName,
      );
      const beforeSnapshot = unloadingModel?.size_vram ? await getNvidiaSmiSnapshot() : null;
      await ctx.router.stopModel(modelName);
      const confirmation = await waitForLlamaCppModelUnloadConfirmation({
        modelName,
        listRunningModels: ctx.readRunningModels,
      });
      if (confirmation.confirmed) {
        ctx.residency.markUnloaded(modelName);
        ctx.clearModelLaunchLog?.(modelName);
      }
      await ctx.updateRunningModelBindings(confirmation.runningModels);
      const result: LlamaCppModelUnloadResult = {
        success: true,
        confirmed: confirmation.confirmed,
        runningModels: confirmation.runningModels,
      };
      if (!confirmation.confirmed) {
        result.warning = t('llamacppUnloadConfirmationPending');
      }
      if (unloadingModel?.size_vram && beforeSnapshot?.available) {
        const deadline = Date.now() + LLAMACPP_UNLOAD_VRAM_POLL_TIMEOUT_MS;
        let recovered = false;
        while (Date.now() < deadline) {
          const currentSnapshot = await getNvidiaSmiSnapshot();
          if (
            hasRecoveredVram({
              beforeSnapshot,
              currentSnapshot,
              sizeVramBytes: unloadingModel.size_vram,
            })
          ) {
            recovered = true;
            break;
          }
          await new Promise(resolve => setTimeout(resolve, LLAMACPP_UNLOAD_VRAM_POLL_INTERVAL_MS));
        }
        if (!recovered && confirmation.confirmed) {
          result.warning = t('llamacppUnloadVramRecoveryPending');
        }
      }
      return result;
    } finally {
      unloadDeferred.resolve();
      if (activeUnloads.get(modelName) === currentUnload) {
        activeUnloads.delete(modelName);
      }
    }
  });
  ctx.registerImpl('getModelInstallSnapshot', (): LlamaCppModelInstallSnapshot => ({
    ...modelInstallSnapshot,
    ...(modelInstallSnapshot.progress ? { progress: { ...modelInstallSnapshot.progress } } : {}),
  }));
  ctx.registerImpl('installModel', async (_event: unknown, input: LlamaCppInstallModelInput) => {
    const modelId = input.modelId.trim();
    if (!modelId) throw new Error('Model ID is required');
    if (activeInstalls.size > 0) {
      throw new Error('Another model install is already in progress');
    }
    const controller = new AbortController();
    activeInstalls.set(modelId, controller);
    const modelName = input.displayName?.trim() || modelId;
    const filePath = input.filePath?.trim() || undefined;
    const quantization = filePath ? extractQuantizationFromPath(filePath) : undefined;
    const extraSizeBytes = (input.extraFiles ?? []).reduce(
      (sum, file) => sum + (file.sizeBytes && file.sizeBytes > 0 ? file.sizeBytes : 0),
      0,
    );
    const mmprojSizeBytes =
      input.mmprojSizeBytes && input.mmprojSizeBytes > 0 ? input.mmprojSizeBytes : 0;
    const totalInputSizeBytes =
      (input.fileSizeBytes && input.fileSizeBytes > 0 ? input.fileSizeBytes : 0) +
      extraSizeBytes +
      mmprojSizeBytes;
    const startedAt = Date.now();
    const initialProgress: LlamaCppInstallProgress = {
      modelId,
      modelName,
      phase: 'starting',
    };
    modelInstallSnapshot = {
      active: true,
      modelName,
      displayName: modelName,
      repoId: modelId,
      ...(filePath ? { filePath } : {}),
      ...(quantization ? { quantization } : {}),
      ...(totalInputSizeBytes > 0 ? { sizeBytes: totalInputSizeBytes } : {}),
      phase: 'starting',
      progress: initialProgress,
      startedAt,
      updatedAt: startedAt,
    };

    const recordAndSendProgress = (progress: LlamaCppInstallProgress): void => {
      const now = Date.now();
      const isTerminal = TERMINAL_INSTALL_PHASES.has(progress.phase);
      const nextFilePath =
        modelInstallSnapshot.filePath ??
        (progress.targetPath ? progress.targetPath.split(/[\\/]+/).pop() || undefined : undefined);
      const nextQuantization =
        modelInstallSnapshot.quantization ??
        (nextFilePath ? extractQuantizationFromPath(nextFilePath) : undefined);
      const nextSizeBytes =
        (typeof progress.total === 'number' && progress.total > 0
          ? progress.total
          : modelInstallSnapshot.sizeBytes) || undefined;
      const resolvedName =
        progress.modelName?.trim() || modelInstallSnapshot.modelName || modelName;
      modelInstallSnapshot = {
        ...modelInstallSnapshot,
        active: !isTerminal,
        modelName: resolvedName,
        displayName: resolvedName,
        ...(nextFilePath ? { filePath: nextFilePath } : {}),
        ...(nextQuantization ? { quantization: nextQuantization } : {}),
        ...(nextSizeBytes ? { sizeBytes: nextSizeBytes } : {}),
        phase: progress.phase,
        progress,
        updatedAt: now,
        ...(progress.error ? { error: progress.error } : { error: undefined }),
      };
      ctx.sendProgress(progress);
    };

    try {
      await ctx.manager.installModel(input, recordAndSendProgress, { signal: controller.signal });
      if (modelInstallSnapshot.active) {
        const completedAt = Date.now();
        const doneProgress: LlamaCppInstallProgress = {
          ...modelInstallSnapshot.progress,
          modelId,
          modelName: modelInstallSnapshot.modelName ?? modelName,
          phase: 'done',
          percent: 100,
        };
        modelInstallSnapshot = {
          ...modelInstallSnapshot,
          active: false,
          phase: 'done',
          progress: doneProgress,
          updatedAt: completedAt,
          error: undefined,
        };
      }
      return { success: true };
    } catch (error) {
      if (controller.signal.aborted || isAbortError(error)) {
        recordAndSendProgress({
          modelId,
          modelName,
          phase: 'cancelled',
        });
        return { success: false, cancelled: true };
      }
      recordAndSendProgress({
        modelId,
        modelName,
        phase: 'failed',
        error: error instanceof Error ? error.message : String(error),
      });
      throw error;
    } finally {
      activeInstalls.delete(modelId);
    }
  });
  ctx.registerImpl('cancelInstall', async (_event: unknown, modelId: string) => {
    const normalizedModelId = modelId.trim();
    const controller = activeInstalls.get(normalizedModelId);
    if (!controller) return { success: true, cancelled: false };
    // Let installModel's catch block broadcast the 'cancelled' phase
    // on abort — no need to send 'cancelling' first, which would cause
    // a double broadcast (cancelling → cancelled) and an extra
    // terminal-phase callback in the renderer.
    controller.abort(new Error('Install cancelled'));
    return { success: true, cancelled: true };
  });

  return {
    hasActiveModelLoad: () => Boolean(loadModelLock.getActiveModelName()),
    loadModelCore,
    abortActiveModelLoad: () => {
      activeModelLoad?.controller.abort(
        new DOMException('The local inference service was stopped.', 'AbortError'),
      );
    },
    abortAll: () => {
      activeModelLoad?.controller.abort();
      for (const controller of activeInstalls.values()) controller.abort();
    },
  };
}
