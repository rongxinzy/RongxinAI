/**
 * Typed error classification for Cowork / AI agent errors.
 *
 * Replaces the regex-based classifyErrorKey() in coworkErrorClassify.ts
 * with a structured CoworkError model that preserves metadata through the
 * IPC boundary, enabling differentiated user prompts, log levels, and
 * automatic recovery strategies.
 *
 * Corresponds to OpenHuman's rpc_handler error classification in
 * src/core/jsonrpc.rs — each kind maps to a distinct log level and
 * Sentry reporting policy.
 */

// ─── Error Kind ─────────────────────────────────────────────────────────────

export const CoworkErrorKind = {
  /** API key invalid/expired — user must update credentials */
  AuthExpired: 'auth_expired',
  /** Rate limit / overloaded — transient, can retry after delay */
  RateLimited: 'rate_limited',
  /** Insufficient balance / quota exceeded — user must top up */
  BudgetExceeded: 'budget_exceeded',
  /** Input too long / context length exceeded */
  InputTooLong: 'input_too_long',
  /** Model not found / not available */
  ModelNotFound: 'model_not_found',
  /**
   * The server rejected a modality the client sent — deterministic, retrying
   * with the same payload always fails (e.g. llama.cpp without an mmproj
   * vision projector answering "image input is not supported").
   */
  ModelCapabilityUnsupported: 'model_capability_unsupported',
  /** The provider/model this session uses is disabled or no longer configured */
  ProviderUnavailable: 'provider_unavailable',
  /** Content filtered by moderation */
  ContentFiltered: 'content_filtered',
  /** Local model gateway failed to start or exited unexpectedly */
  GatewayStartFailed: 'gateway_start_failed',
  /** Gateway disconnected unexpectedly */
  GatewayDisconnected: 'gateway_disconnected',
  /** Gateway draining for restart */
  GatewayDraining: 'gateway_draining',
  /** Agent runtime not ready (starting or recovering) */
  EngineNotReady: 'engine_not_ready',
  /** Network error (ECONNREFUSED, ENOTFOUND, ETIMEDOUT) */
  NetworkError: 'network_error',
  /** Upstream server error (5xx) */
  ServerError: 'server_error',
  StreamInterrupted: 'stream_interrupted',
  /** Model hit its max output token limit before finishing */
  OutputTruncated: 'output_truncated',
  /** Model completed with stopReason=stop but emitted no visible text */
  EmptyResponse: 'empty_response',
  TurnTimeout: 'turn_timeout',
  FileWriteTruncated: 'file_write_truncated',
  /** Tool execution timeout */
  ToolTimeout: 'tool_timeout',
  /** Tool execution permission denied */
  ToolPermissionDenied: 'tool_permission_denied',
  /** Max iterations exceeded in agent loop */
  MaxIterations: 'max_iterations',
  /** Service restart in progress */
  ServiceRestart: 'service_restart',
  /** PDF processing failure */
  CouldNotProcessPdf: 'could_not_process_pdf',
  /** Unclassified / unknown error */
  Unknown: 'unknown',
} as const;

export type CoworkErrorKind = (typeof CoworkErrorKind)[keyof typeof CoworkErrorKind];

// ─── CoworkError ────────────────────────────────────────────────────────────

/** Structured error object that replaces bare `error: string` throughout the system. */
export interface CoworkError {
  /** Machine-readable error category */
  kind: CoworkErrorKind;
  /** Human-readable message (may be the original upstream error text) */
  message: string;
  /** HTTP status code, if available */
  statusCode?: number;
  /** HTTP status code alias */
  status?: number;
  /** Suggested retry delay in milliseconds (e.g. from Retry-After header) */
  retryAfterMs?: number;
  /** Provider that returned the error (e.g. 'anthropic', 'deepseek') */
  provider?: string;
  /** Unique request identifier for debugging */
  requestId?: string;
  /** Original raw error string before classification */
  raw?: string;
}

// ─── Error Classification Rules ─────────────────────────────────────────────

interface ErrorRule {
  kind: CoworkErrorKind;
  pattern: RegExp;
  /** Exclude false-positive matches without loosening the primary pattern */
  exclude?: RegExp;
  /** Extract metadata like statusCode from the error string */
  extract?: (error: string) => Partial<CoworkError>;
}

/**
 * Classification rules ordered by specificity.
 *
 * Unlike the old regex-array approach, each rule independently maps to
 * a specific CoworkErrorKind — there is no positional dependency between
 * rules because they produce typed output rather than a flat i18n key.
 * The first match wins, so more specific patterns should come first.
 */
const RULES: ErrorRule[] = [
  // ── Auth (most specific first) ──────────────────────────────────────────
  {
    kind: CoworkErrorKind.AuthExpired,
    pattern:
      /authentication[_\s](?:error|fails?)|api[_\s]key.*(?:invalid|expired|not[_\s]valid)|invalid.*api.*key|incorrect.*api.*key|unauthorized|PERMISSION_DENIED|\b401\b/i,
    extract: () => ({ statusCode: 401 }),
  },

  // ── Budget (before RateLimited so 429 insufficient_quota/1308 isn't masked;
  // Gemini RESOURCE_EXHAUSTED stays RateLimited via exclude) ──────────────
  {
    kind: CoworkErrorKind.BudgetExceeded,
    pattern:
      /insufficient.*(?:balance|quota|credits)|exceeded your current quota|billing|quota[_\s]exceeded|Arrearage|account.*not.*in.*good.*standing|余额不足|\b402\b|"code"\s*:\s*"?1308(?![0-9])|\b1308\b.*usage\s+limit|usage\s+limit\s+reached/i,
    exclude: /RESOURCE_EXHAUSTED/i,
    extract: () => ({ statusCode: 402 }),
  },

  // ── Rate limit ──────────────────────────────────────────────────────────
  {
    kind: CoworkErrorKind.RateLimited,
    pattern: /\b429\b|\b529\b|rate[_\s]limit|too many requests|overloaded|RESOURCE_EXHAUSTED/i,
    extract: (error: string) => {
      const m = error.match(/\b(429|529)\b/);
      return { statusCode: m ? parseInt(m[1], 10) : 429 };
    },
  },

  // ── Output token limit (before input/context limits) ───────────────────
  {
    kind: CoworkErrorKind.OutputTruncated,
    pattern:
      /达到最大输出长度|达到输出或上下文上限|reached (?:the|its) maximum output length|reached (?:the|its) output(?: token| or context)? limit|truncated response recovery failed|generation hit the token cap/i,
  },

  // ── Input too long ──────────────────────────────────────────────────────
  {
    kind: CoworkErrorKind.InputTooLong,
    pattern:
      /input.*too.*long|prompt.*too.*long|context.*length.*exceeded|range of input length|\b413\b|payload.*too.*large|request.*entity.*too.*large|max[_\s]tokens\s+exceed(?:ed|s)?|exceed(?:ed|s)?\s+max[_\s]tokens|exceed.*context|context.*(?:size|window|limit|length).*exceed|exceed_context_size_error|context_overflow|context overflow(?: recovery failed)?|summary instructions leave no room|summarization did not reduce the oversized history|maximum context length|is longer than the model'?s context length|prompt token.*exceed|token.*limit.*exceed|exceed.*token.*limit|reduce the length of the messages|prompt exceeds max length|larger than the maximum context length|超出.*(?:上下文|长度)|(?:上下文|输入).*(?:超限|过长|超出)|model requires context size/i,
    exclude:
      /^(?![\s\S]*(?:\bcontext\b|\bprompt\b|\binput\b|上下文|输入))[\s\S]*\bmax_(?:completion_|output_)?tokens\b[^\n]*(?:exceeds?\s+(?:(?:the\s+|model'?s\s+)?(?:max(?:imum)?\s+)?(?:output|completion|limit\b)|\d+)|最大输出|输出长度)/i,
    extract: (error: string) => {
      const m = error.match(/\b(400|413)\b/);
      const code = m ? parseInt(m[1], 10) : 400;
      return { statusCode: code, status: code };
    },
  },

  // ── Model not found ─────────────────────────────────────────────────────
  {
    kind: CoworkErrorKind.ModelNotFound,
    pattern: /model.*not.*(?:found|exist)/i,
  },

  // ── Provider unavailable (disabled or model removed since the session ran) ──
  {
    kind: CoworkErrorKind.ProviderUnavailable,
    pattern:
      /provider\s+\S.*\bis not enabled\b|no enabled provider found|enable (?:the )?unified model (?:management|service)|choose a default model in model settings|selected model is no longer available or is restricted/i,
  },

  // ── Content filtered ────────────────────────────────────────────────────
  {
    kind: CoworkErrorKind.ContentFiltered,
    pattern:
      /DataInspectionFailed|content.*(?:review|filter)|审核未通过|未通过.*审核|inappropriate.*content|\b451\b|flagged.*input|model refused to complete the request|provider stopped with:\s*sensitive|不安全或敏感内容|\b1301\b.*(?:敏感|安全|sensitive)/i,
    extract: () => ({ statusCode: 451 }),
  },

  // ── Gateway draining (before disconnected — more specific) ──────────────
  {
    kind: CoworkErrorKind.GatewayDraining,
    pattern: /gateway.*draining|draining.*restart/i,
  },

  // ── Gateway startup / exit failure ──────────────────────────────────────
  {
    kind: CoworkErrorKind.GatewayStartFailed,
    pattern:
      /unable to start the verified (?:local )?model service|(?:local )?model service exited|model service could not start|unable to stop the (?:local )?model service/i,
  },

  // ── Gateway disconnected ────────────────────────────────────────────────
  {
    kind: CoworkErrorKind.GatewayDisconnected,
    pattern: /gateway.*disconnect|client disconnected/i,
  },

  // ── Service restart ─────────────────────────────────────────────────────
  {
    kind: CoworkErrorKind.ServiceRestart,
    pattern: /service restart/i,
  },

  // ── Network ─────────────────────────────────────────────────────────────
  {
    kind: CoworkErrorKind.NetworkError,
    pattern:
      /ECONNREFUSED|ENOTFOUND|ETIMEDOUT|could not connect|connection.*refused|network.*error/i,
  },

  // ── Model capability mismatch (must precede ServerError: llama.cpp without a
  // vision projector answers 500 "image input is not supported … mmproj", which
  // /50[023]/ would otherwise classify as a transient server error) ────────────
  {
    kind: CoworkErrorKind.ModelCapabilityUnsupported,
    // A bare "mmproj" mention is not a capability verdict (logs mention the
    // projector when loading it, too) — only failure wording after it counts.
    pattern:
      /image input is not supported|mmproj[^"\n]*(?:missing|not\s+\w+|fail\w*|unsupported)|does not support (?:image|vision|audio|video)(?: input)?|modality not supported|budgeted thinking requires at least/i,
    extract: (error: string) => {
      const m = error.match(/\b([45]\d{2})\b/);
      return m ? { statusCode: parseInt(m[1], 10) } : {};
    },
  },

  // ── Server ──────────────────────────────────────────────────────────────
  {
    kind: CoworkErrorKind.ServerError,
    pattern:
      /internal.server.error|bad.gateway|service.unavailable|gateway.time-?out|\b50[0234]\b|\b52[024]\b/i,
    extract: (error: string) => {
      const m = error.match(/\b(50[0234]|52[024])\b/);
      return m ? { statusCode: parseInt(m[1], 10) } : {};
    },
  },

  // ── PDF ─────────────────────────────────────────────────────────────────
  {
    kind: CoworkErrorKind.CouldNotProcessPdf,
    pattern: /could not process pdf/i,
  },

  // ── Stream interrupted ──────────────────────────────────────────────────
  {
    kind: CoworkErrorKind.StreamInterrupted,
    // An abort or a dropped stream. Deliberately narrow: matching a bare
    // "terminated" would swallow unrelated upstream wording.
    pattern:
      /\baborted\b|operation was aborted|socket hang up|premature close|stream (?:was )?(?:closed|interrupted)|stream ended (?:without (?:finish_reason|a stop reason)|before (?:message_stop|a terminal response event))|malformed server-sent event json|ECONNRESET/i,
  },

  // ── Empty response (HTTP 200 stop without visible text) ─────────────────
  {
    kind: CoworkErrorKind.EmptyResponse,
    pattern:
      /\[模型未输出内容\]|\[No output\]|returned no visible (?:reply|output)|未生成可见回复|未返回可见回复/i,
  },

  // ── Turn timeout / truncated writes ─────────────────────────────────────
  // Both kinds are also set explicitly by the runtime when it knows the cause;
  // the patterns keep the text-only paths (conversation status lines, IPC
  // strings) classified instead of leaking English to the UI.
  {
    kind: CoworkErrorKind.TurnTimeout,
    pattern: /produced no output for|turn exceeded .* without finishing|turn was stopped/i,
  },
  {
    kind: CoworkErrorKind.FileWriteTruncated,
    pattern: /file mutation payload was truncated|chunked-write guidance/i,
  },

  // ── Tool timeout ────────────────────────────────────────────────────────
  {
    kind: CoworkErrorKind.ToolTimeout,
    pattern: /tool.*timed?[_\s]?out|execution.*timed?[_\s]?out|timed?[_\s]?out.*tool/i,
  },

  // ── Tool permission ─────────────────────────────────────────────────────
  {
    kind: CoworkErrorKind.ToolPermissionDenied,
    pattern: /permission.*denied.*tool|tool.*permission.*denied|not allowed to use/i,
  },

  // ── Max iterations ──────────────────────────────────────────────────────
  {
    kind: CoworkErrorKind.MaxIterations,
    pattern: /max[_\s]iterations|too many iterations|iteration limit/i,
  },

  // ── Engine not ready ────────────────────────────────────────────────────
  {
    kind: CoworkErrorKind.EngineNotReady,
    pattern:
      /engine.*not.*ready|gateway.*not.*ready|(?:engine|gateway|service|runtime).*not.*running/i,
  },

  // ── Unknown (catch-all from upstream wrappers) ──────────────────────────
  {
    kind: CoworkErrorKind.Unknown,
    pattern: /unknown error|an unknown error occurred/i,
  },
];

// ─── Classification ─────────────────────────────────────────────────────────

/**
 * Classify a raw error string into a structured CoworkError.
 * Returns Unknown kind if no rule matches.
 */
export function classifyCoworkError(rawError: string): CoworkError {
  // Find first matching rule
  for (const rule of RULES) {
    if (rule.pattern.test(rawError) && !rule.exclude?.test(rawError)) {
      const extracted = rule.extract ? rule.extract(rawError) : {};
      const statusCode = extracted.statusCode ?? extracted.status;
      return {
        kind: rule.kind,
        message: rawError,
        raw: rawError,
        ...extracted,
        ...(statusCode !== undefined ? { statusCode, status: statusCode } : {}),
      };
    }
  }

  // No match — return unknown
  return {
    kind: CoworkErrorKind.Unknown,
    message: rawError,
    raw: rawError,
  };
}

/**
 * Convenience: classify + keep existing API compatibility.
 * Returns a CoworkError with the given kind and message.
 */
export function makeCoworkError(
  kind: CoworkErrorKind,
  message: string,
  extra?: Partial<CoworkError>,
): CoworkError {
  const statusCode = extra?.statusCode ?? extra?.status;
  return {
    kind,
    message,
    ...extra,
    ...(statusCode !== undefined ? { statusCode, status: statusCode } : {}),
  };
}

// ─── Error Metadata Specs (Single Source of Truth) ──────────────────────────

export type ErrorLogLevel = 'error' | 'warn' | 'info' | 'debug';

export interface CoworkErrorSpec {
  readonly logLevel: ErrorLogLevel;
  readonly transient: boolean;
  readonly uiI18nKey: string;
  readonly imI18nKey: string | null;
  readonly magpieRecovery: boolean;
}

// Explicit `: null` avoids TS7018 under electron-tsconfig (strictNullChecks: false, noImplicitAny: true).
const NO_IM_ERROR_KEY: null = null;

/**
 * Compile-time exhaustive metadata table for every CoworkErrorKind.
 *
 * Adding a new CoworkErrorKind without adding its entry here fails compilation;
 * CoworkErrorUserI18nKey derives from this table so zh/en i18n bundles also
 * fail compilation if a key is missing.
 */
export const COWORK_ERROR_SPECS = {
  [CoworkErrorKind.AuthExpired]: {
    logLevel: 'error',
    transient: false,
    uiI18nKey: 'coworkErrorAuthInvalid',
    imI18nKey: 'imErrorAuthExpired',
    magpieRecovery: false,
  },
  [CoworkErrorKind.RateLimited]: {
    logLevel: 'warn',
    transient: true,
    uiI18nKey: 'coworkErrorRateLimit',
    imI18nKey: 'imErrorRateLimited',
    magpieRecovery: false,
  },
  [CoworkErrorKind.BudgetExceeded]: {
    logLevel: 'error',
    transient: false,
    uiI18nKey: 'coworkErrorInsufficientBalance',
    imI18nKey: 'imErrorBudgetExceeded',
    magpieRecovery: false,
  },
  [CoworkErrorKind.InputTooLong]: {
    logLevel: 'error',
    transient: false,
    uiI18nKey: 'coworkErrorInputTooLong',
    imI18nKey: 'imErrorInputTooLong',
    magpieRecovery: false,
  },
  [CoworkErrorKind.ModelNotFound]: {
    logLevel: 'error',
    transient: false,
    uiI18nKey: 'coworkErrorModelNotFound',
    imI18nKey: NO_IM_ERROR_KEY,
    magpieRecovery: false,
  },
  [CoworkErrorKind.ModelCapabilityUnsupported]: {
    logLevel: 'error',
    transient: false,
    uiI18nKey: 'coworkErrorModelCapabilityUnsupported',
    imI18nKey: 'imErrorModelCapabilityUnsupported',
    magpieRecovery: false,
  },
  [CoworkErrorKind.ProviderUnavailable]: {
    logLevel: 'error',
    transient: false,
    uiI18nKey: 'coworkErrorProviderUnavailable',
    imI18nKey: 'imErrorProviderUnavailable',
    magpieRecovery: false,
  },
  [CoworkErrorKind.ContentFiltered]: {
    logLevel: 'error',
    transient: false,
    uiI18nKey: 'coworkErrorContentFiltered',
    imI18nKey: 'imErrorContentFiltered',
    magpieRecovery: false,
  },
  [CoworkErrorKind.GatewayStartFailed]: {
    logLevel: 'error',
    transient: false,
    uiI18nKey: 'coworkErrorGatewayStartFailed',
    imI18nKey: 'imErrorGatewayStartFailed',
    magpieRecovery: false,
  },
  [CoworkErrorKind.GatewayDisconnected]: {
    logLevel: 'warn',
    transient: true,
    uiI18nKey: 'coworkErrorGatewayDisconnected',
    imI18nKey: 'imErrorTransient',
    magpieRecovery: true,
  },
  [CoworkErrorKind.GatewayDraining]: {
    logLevel: 'warn',
    transient: true,
    uiI18nKey: 'coworkErrorGatewayDraining',
    imI18nKey: NO_IM_ERROR_KEY,
    magpieRecovery: true,
  },
  [CoworkErrorKind.EngineNotReady]: {
    logLevel: 'info',
    transient: false,
    uiI18nKey: 'coworkErrorEngineNotReady',
    imI18nKey: 'imErrorEngineNotReady',
    magpieRecovery: false,
  },
  [CoworkErrorKind.NetworkError]: {
    logLevel: 'warn',
    transient: true,
    uiI18nKey: 'coworkErrorNetworkError',
    imI18nKey: 'imErrorTransient',
    magpieRecovery: true,
  },
  [CoworkErrorKind.ServerError]: {
    logLevel: 'warn',
    transient: true,
    uiI18nKey: 'coworkErrorServerError',
    imI18nKey: 'imErrorTransient',
    magpieRecovery: false,
  },
  [CoworkErrorKind.StreamInterrupted]: {
    logLevel: 'error',
    transient: true,
    uiI18nKey: 'coworkErrorStreamInterrupted',
    imI18nKey: 'imErrorStreamInterrupted',
    magpieRecovery: true,
  },
  [CoworkErrorKind.OutputTruncated]: {
    logLevel: 'warn',
    transient: false,
    uiI18nKey: 'coworkErrorOutputTruncated',
    imI18nKey: 'imErrorOutputTruncated',
    magpieRecovery: false,
  },
  [CoworkErrorKind.EmptyResponse]: {
    logLevel: 'warn',
    transient: true,
    uiI18nKey: 'coworkErrorEmptyResponse',
    imI18nKey: 'imErrorEmptyResponse',
    magpieRecovery: false,
  },
  [CoworkErrorKind.TurnTimeout]: {
    logLevel: 'error',
    transient: false,
    uiI18nKey: 'coworkErrorTurnTimeout',
    imI18nKey: NO_IM_ERROR_KEY,
    magpieRecovery: false,
  },
  [CoworkErrorKind.FileWriteTruncated]: {
    logLevel: 'error',
    transient: false,
    uiI18nKey: 'coworkErrorFileWriteTruncated',
    imI18nKey: NO_IM_ERROR_KEY,
    magpieRecovery: false,
  },
  [CoworkErrorKind.ToolTimeout]: {
    logLevel: 'warn',
    transient: true,
    uiI18nKey: 'coworkErrorToolTimeout',
    imI18nKey: 'imErrorExecutionLimit',
    magpieRecovery: false,
  },
  [CoworkErrorKind.ToolPermissionDenied]: {
    logLevel: 'debug',
    transient: false,
    uiI18nKey: 'coworkErrorToolPermissionDenied',
    imI18nKey: NO_IM_ERROR_KEY,
    magpieRecovery: false,
  },
  [CoworkErrorKind.MaxIterations]: {
    logLevel: 'info',
    transient: false,
    uiI18nKey: 'coworkErrorMaxIterations',
    imI18nKey: 'imErrorExecutionLimit',
    magpieRecovery: false,
  },
  [CoworkErrorKind.ServiceRestart]: {
    logLevel: 'warn',
    transient: true,
    uiI18nKey: 'coworkErrorServiceRestart',
    imI18nKey: 'imErrorTransient',
    magpieRecovery: false,
  },
  [CoworkErrorKind.CouldNotProcessPdf]: {
    logLevel: 'error',
    transient: false,
    uiI18nKey: 'coworkErrorCouldNotProcessPdf',
    imI18nKey: NO_IM_ERROR_KEY,
    magpieRecovery: false,
  },
  [CoworkErrorKind.Unknown]: {
    logLevel: 'error',
    transient: false,
    uiI18nKey: 'coworkErrorUnknown',
    imI18nKey: NO_IM_ERROR_KEY,
    magpieRecovery: false,
  },
} as const satisfies Record<CoworkErrorKind, CoworkErrorSpec>;

export type CoworkErrorUserI18nKey = (typeof COWORK_ERROR_SPECS)[CoworkErrorKind]['uiI18nKey'];
export type CoworkErrorImI18nKey = Exclude<
  (typeof COWORK_ERROR_SPECS)[CoworkErrorKind]['imI18nKey'],
  null
>;

/** Map each error kind to the appropriate log level. */
export function getErrorLogLevel(kind: CoworkErrorKind): ErrorLogLevel {
  return COWORK_ERROR_SPECS[kind]?.logLevel ?? 'error';
}

/** Whether the error kind is transient and should be auto-retried. */
export function isTransient(kind: CoworkErrorKind): boolean {
  return COWORK_ERROR_SPECS[kind]?.transient ?? false;
}

/** Map error kind to the i18n key for user-facing error messages. */
export function getUserErrorI18nKey(kind: CoworkErrorKind): CoworkErrorUserI18nKey {
  return COWORK_ERROR_SPECS[kind]?.uiI18nKey ?? 'coworkErrorUnknown';
}

/** Map error kind to its dedicated IM reply i18n key, or null to fall back to imErrorUnknown. */
export function getImErrorI18nKey(kind: CoworkErrorKind): CoworkErrorImI18nKey | null {
  return COWORK_ERROR_SPECS[kind]?.imI18nKey ?? null;
}

/** Whether an auto-retry of this error kind should kick Magpie gateway recovery. */
export function shouldTriggerMagpieRecovery(kind: CoworkErrorKind): boolean {
  return COWORK_ERROR_SPECS[kind]?.magpieRecovery ?? false;
}

// ─── Constants ──────────────────────────────────────────────────────────────

/** Error code returned by IPC when the agent runtime is not ready. */
export const ENGINE_NOT_READY_CODE = 'ENGINE_NOT_READY' as const;
