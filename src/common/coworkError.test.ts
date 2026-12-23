import { expect, test } from 'vitest';

import { setLanguage, t } from '../main/i18n';
import { enMain2 } from '../main/i18n/en-2';
import { zhMain2 } from '../main/i18n/zh-2';
import { enCowork } from '../renderer/services/i18n/en/cowork';
import { zhCowork } from '../renderer/services/i18n/zh/cowork';
import {
  classifyCoworkError,
  COWORK_ERROR_SPECS,
  CoworkErrorKind,
  getErrorLogLevel,
  getImErrorI18nKey,
  getUserErrorI18nKey,
  isTransient,
  shouldTriggerMagpieRecovery,
} from './coworkError';
import { enCoworkErrorI18n, zhCoworkErrorI18n } from './coworkErrorI18n';

// ─── Model capability unsupported (Fix: deterministic capability errors) ────

const LLAMACPP_MM_PROJ_500 =
  '500 {"code":500,"message":"image input is not supported - hint: the model may not support vision or the mmproj file is missing","type":"server_error"}';

test('llama.cpp mmproj 500 classifies as ModelCapabilityUnsupported, not ServerError', () => {
  const result = classifyCoworkError(LLAMACPP_MM_PROJ_500);
  expect(result.kind).toBe(CoworkErrorKind.ModelCapabilityUnsupported);
  expect(result.statusCode).toBe(500);
});

test('a bare mmproj mention without failure wording is not a capability error', () => {
  expect(classifyCoworkError('loaded the mmproj projector in 240ms').kind).not.toBe(
    CoworkErrorKind.ModelCapabilityUnsupported,
  );
  expect(classifyCoworkError('using mmproj file at /models/vision.mmproj').kind).not.toBe(
    CoworkErrorKind.ModelCapabilityUnsupported,
  );
});

test('capability errors from other wordings classify as ModelCapabilityUnsupported', () => {
  expect(classifyCoworkError('model does not support image input').kind).toBe(
    CoworkErrorKind.ModelCapabilityUnsupported,
  );
  expect(classifyCoworkError('this model does not support vision input').kind).toBe(
    CoworkErrorKind.ModelCapabilityUnsupported,
  );
  expect(classifyCoworkError('modality not supported by this endpoint').kind).toBe(
    CoworkErrorKind.ModelCapabilityUnsupported,
  );
});

test('ModelCapabilityUnsupported is not transient', () => {
  expect(isTransient(CoworkErrorKind.ModelCapabilityUnsupported)).toBe(false);
});

test('ModelCapabilityUnsupported logs at error level', () => {
  expect(getErrorLogLevel(CoworkErrorKind.ModelCapabilityUnsupported)).toBe('error');
});

test('ModelCapabilityUnsupported maps to its own i18n key', () => {
  expect(getUserErrorI18nKey(CoworkErrorKind.ModelCapabilityUnsupported)).toBe(
    'coworkErrorModelCapabilityUnsupported',
  );
});

test('plain 500 without capability wording still classifies as ServerError', () => {
  const result = classifyCoworkError('Request failed with status 500');
  expect(result.kind).toBe(CoworkErrorKind.ServerError);
  expect(isTransient(result.kind)).toBe(true);
});

// ─── Provider unavailable (Fix: actionable continue errors) ─────────────────

test('disabled provider error classifies as ProviderUnavailable', () => {
  expect(classifyCoworkError('Provider custom_0 is not enabled.').kind).toBe(
    CoworkErrorKind.ProviderUnavailable,
  );
});

test('missing provider model error classifies as ProviderUnavailable', () => {
  expect(classifyCoworkError('No enabled provider found for model: qwen-local').kind).toBe(
    CoworkErrorKind.ProviderUnavailable,
  );
});

test('ProviderUnavailable is not transient', () => {
  expect(isTransient(CoworkErrorKind.ProviderUnavailable)).toBe(false);
});

test('ProviderUnavailable logs at error level', () => {
  expect(getErrorLogLevel(CoworkErrorKind.ProviderUnavailable)).toBe('error');
});

test('ProviderUnavailable maps to its own i18n key', () => {
  expect(getUserErrorI18nKey(CoworkErrorKind.ProviderUnavailable)).toBe(
    'coworkErrorProviderUnavailable',
  );
});

// ─── Input too long / context overflow ─────────────────────────────────────

test('vLLM context overflow with completion tokens classifies as InputTooLong with status 400, not ServerError or 500', () => {
  const vllmError =
    '{"error":{"message":"This model\'s maximum context length is 4096 tokens. However, you requested 5000 tokens (4500 in the messages, 500 in the completion).","type":"BadRequestError","param":null,"code":400}}';
  const result = classifyCoworkError(vllmError);
  expect(result.kind).toBe(CoworkErrorKind.InputTooLong);
  expect(result.kind).not.toBe(CoworkErrorKind.ServerError);
  expect(result.statusCode).toBe(400);
  expect(result.status).toBe(400);
});

test('classifies SGLang context overflow as InputTooLong', () => {
  const sglangError =
    "The input (4500 tokens) is longer than the model's context length (4096 tokens).";
  const result = classifyCoworkError(sglangError);
  expect(result.kind).toBe(CoworkErrorKind.InputTooLong);
  expect(result.statusCode).toBe(400);
  expect(result.status).toBe(400);

  const sglangError2 =
    'The prompt length (4500 tokens) is larger than the maximum context length (4096 tokens).';
  const result2 = classifyCoworkError(sglangError2);
  expect(result2.kind).toBe(CoworkErrorKind.InputTooLong);
  expect(result2.statusCode).toBe(400);
  expect(result2.status).toBe(400);
});

test('classifies live endpoint context overflow errors as InputTooLong', () => {
  const liveError =
    '{"error":{"message":"request (75574 tokens) exceeds the available context size (65536 tokens), try increasing it","type":"exceed_context_size_error","param":"","code":400}}';
  const result = classifyCoworkError(liveError);
  expect(result.kind).toBe(CoworkErrorKind.InputTooLong);
  expect(result.statusCode).toBe(400);
  expect(result.status).toBe(400);

  // Individual phrases
  expect(classifyCoworkError('request exceeds the available context size').kind).toBe(
    CoworkErrorKind.InputTooLong,
  );
  expect(classifyCoworkError('error type: exceed_context_size_error').kind).toBe(
    CoworkErrorKind.InputTooLong,
  );
});

test('classifies Chinese provider context overflow as InputTooLong', () => {
  const chineseError = '输入token超出模型上下文长度限制';
  const result = classifyCoworkError(chineseError);
  expect(result.kind).toBe(CoworkErrorKind.InputTooLong);
  expect(result.statusCode).toBe(400);
  expect(result.status).toBe(400);

  expect(classifyCoworkError('超出模型上下文长度限制').kind).toBe(CoworkErrorKind.InputTooLong);
  expect(classifyCoworkError('输入超出最大长度').kind).toBe(CoworkErrorKind.InputTooLong);
  expect(classifyCoworkError('输入内容过长').kind).toBe(CoworkErrorKind.InputTooLong);
  expect(classifyCoworkError('上下文超出限制').kind).toBe(CoworkErrorKind.InputTooLong);
});

test('classifies context_overflow and prompt too long as InputTooLong', () => {
  expect(classifyCoworkError('context_overflow: maximum context reached').kind).toBe(
    CoworkErrorKind.InputTooLong,
  );
  expect(classifyCoworkError('prompt is too long').kind).toBe(CoworkErrorKind.InputTooLong);
  expect(classifyCoworkError('The input message exceeds the context limit.').kind).toBe(
    CoworkErrorKind.InputTooLong,
  );
  expect(
    classifyCoworkError(
      "This model's maximum context length is 8192 tokens. However, your messages resulted in 9123 tokens. Please reduce the length of the messages.",
    ).kind,
  ).toBe(CoworkErrorKind.InputTooLong);
  expect(classifyCoworkError('Prompt token count of 5000 exceeds the limit of 4096').kind).toBe(
    CoworkErrorKind.InputTooLong,
  );
  expect(
    classifyCoworkError('Your request exceeded model token limit: 5000 (requested: 6000)').kind,
  ).toBe(CoworkErrorKind.InputTooLong);
  expect(classifyCoworkError('Prompt exceeds max length').kind).toBe(CoworkErrorKind.InputTooLong);
  expect(classifyCoworkError('model requires context size of 8192 but got 12000').kind).toBe(
    CoworkErrorKind.InputTooLong,
  );
});

test('extracts 413 status code for standard payload too large errors', () => {
  const result = classifyCoworkError('HTTP 413 Payload Too Large');
  expect(result.kind).toBe(CoworkErrorKind.InputTooLong);
  expect(result.statusCode).toBe(413);
  expect(result.status).toBe(413);
});

test('max_tokens parameter-range 400 errors are NOT misclassified as InputTooLong', () => {
  for (const raw of [
    'Invalid max_tokens value, the valid range of max_tokens is [1, 8192]',
    'Range of max_tokens should be [1, 8192]',
    'max_completion_tokens is too large: 121904. This model supports at most 16384 completion tokens.',
    '400 Bad Request: max_tokens: 65536 > 8192, which is the maximum allowed number of output tokens',
    "max_tokens exceeds model's maximum output tokens (8192)",
    "Requested max_tokens (32768) exceeds model's max output tokens (8192)",
    '参数 max_tokens 超出最大输出长度限制，最大允许 8192',
    'max_tokens exceeds 1024',
  ]) {
    expect(classifyCoworkError(raw).kind, raw).not.toBe(CoworkErrorKind.InputTooLong);
  }

  expect(classifyCoworkError('max_tokens exceeded').kind).toBe(CoworkErrorKind.InputTooLong);
  expect(
    classifyCoworkError(
      "This model's maximum context length is 8192 tokens. However, you requested 9000 tokens (7000 in the messages, 2000 in max_tokens).",
    ).kind,
  ).toBe(CoworkErrorKind.InputTooLong);
});

test('context overflow recovery & compaction exhaustion classify as InputTooLong', () => {
  for (const raw of [
    'Context overflow recovery failed after one compact-and-retry attempt. Try reducing context or switching to a larger-context model.',
    'Summary instructions leave no room for source text in the model context',
    'Summarization did not reduce the oversized history',
  ]) {
    expect(classifyCoworkError(raw).kind, raw).toBe(CoworkErrorKind.InputTooLong);
  }
});

test('HTTP 429 quota/billing errors classify as BudgetExceeded while Gemini RESOURCE_EXHAUSTED stays RateLimited', () => {
  for (const raw of [
    '429: {"message":"You exceeded your current quota, please check your plan and billing details.","type":"insufficient_quota"}',
    '429 {"error":{"message":"Insufficient balance","code":"insufficient_balance"}}',
    '429 {"error":{"code":"1308","message":"Usage limit reached"}}',
    'Zhipu 1308 usage limit reached',
  ]) {
    expect(classifyCoworkError(raw).kind, raw).toBe(CoworkErrorKind.BudgetExceeded);
  }
  expect(classifyCoworkError('RESOURCE_EXHAUSTED: quota exceeded').kind).toBe(
    CoworkErrorKind.RateLimited,
  );
  expect(classifyCoworkError('529 Service busy, try again later')).toMatchObject({
    kind: CoworkErrorKind.RateLimited,
    statusCode: 529,
  });
});

test('budgeted thinking floor classifies as ModelCapabilityUnsupported', () => {
  expect(
    classifyCoworkError(
      'Budgeted thinking requires at least 2048 max output tokens, but model "claude" only allows 1500',
    ).kind,
  ).toBe(CoworkErrorKind.ModelCapabilityUnsupported);
});

test('Anthropic refusal/sensitive and Zhipu 1301 moderation classify as ContentFiltered', () => {
  for (const raw of [
    'The model refused to complete the request',
    'Provider stopped with: sensitive',
    '系统检测到输入或生成内容可能包含不安全或敏感内容',
    '400 {"error":{"code":"1301","message":"sensitive content detected"}}',
  ]) {
    expect(classifyCoworkError(raw).kind, raw).toBe(CoworkErrorKind.ContentFiltered);
  }
});

test('expanded 5xx server codes and tightened EngineNotReady matching', () => {
  for (const [raw, statusCode] of [
    ['504 Gateway Time-out', 504],
    ['520 Web Server Returned an Unknown Error', 520],
    ['522 Connection Timed Out', 522],
    ['524 A timeout occurred', 524],
  ] as const) {
    expect(classifyCoworkError(raw), raw).toMatchObject({
      kind: CoworkErrorKind.ServerError,
      statusCode,
    });
  }
  expect(classifyCoworkError('400 The requested model endpoint is not running').kind).not.toBe(
    CoworkErrorKind.EngineNotReady,
  );
  for (const raw of [
    'Agent engine Gateway is not running.',
    'The model service is not running.',
    'Channel runtime is not running.',
  ]) {
    expect(classifyCoworkError(raw).kind, raw).toBe(CoworkErrorKind.EngineNotReady);
  }
});

// ─── Empty response vs genuine stream interruption ─────────────────────────

test('empty / thinking-only completion wording classifies as EmptyResponse, not StreamInterrupted', () => {
  expect(classifyCoworkError('[模型未输出内容] 模型已完成思考但未生成可见回复。').kind).toBe(
    CoworkErrorKind.EmptyResponse,
  );
  expect(
    classifyCoworkError(
      '[No output] The model finished thinking but did not generate a visible reply.',
    ).kind,
  ).toBe(CoworkErrorKind.EmptyResponse);
  expect(
    classifyCoworkError('The model returned no visible reply, so this task stopped.').kind,
  ).toBe(CoworkErrorKind.EmptyResponse);
  expect(isTransient(CoworkErrorKind.EmptyResponse)).toBe(true);
  expect(getErrorLogLevel(CoworkErrorKind.EmptyResponse)).toBe('warn');
  expect(getUserErrorI18nKey(CoworkErrorKind.EmptyResponse)).toBe('coworkErrorEmptyResponse');
});

test('genuine network / SSE interruptions still classify as StreamInterrupted', () => {
  for (const raw of [
    'socket hang up',
    'read ECONNRESET',
    'premature close',
    'The operation was aborted',
    'stream was interrupted',
    'Stream ended without finish_reason',
    'Anthropic stream ended before message_stop',
    'Anthropic stream ended without a stop reason',
    'OpenAI Responses stream ended before a terminal response event',
    'Error reading response: malformed server-sent event JSON.',
  ]) {
    expect(classifyCoworkError(raw).kind, raw).toBe(CoworkErrorKind.StreamInterrupted);
  }
  expect(getUserErrorI18nKey(CoworkErrorKind.StreamInterrupted)).toBe(
    'coworkErrorStreamInterrupted',
  );
});

test('output token limit wording classifies as OutputTruncated, not StreamInterrupted or InputTooLong', () => {
  expect(zhCowork.coworkErrorOutputTruncated).toBe(zhMain2.coworkErrorOutputTruncated);
  expect(enCowork.coworkErrorOutputTruncated).toBe(enMain2.coworkErrorOutputTruncated);

  for (const raw of [
    'Truncated response recovery failed after one compact-and-retry attempt.',
    'Pi background completion reached its output token limit.',
    zhMain2.coworkErrorOutputTruncated,
    enMain2.coworkErrorOutputTruncated,
    zhMain2.imErrorOutputTruncated,
    enMain2.imErrorOutputTruncated,
  ]) {
    expect(classifyCoworkError(raw).kind, raw).toBe(CoworkErrorKind.OutputTruncated);
  }
  expect(
    classifyCoworkError(
      'Context overflow recovery failed after one compact-and-retry attempt. Try reducing context or switching to a larger-context model.',
    ).kind,
  ).not.toBe(CoworkErrorKind.OutputTruncated);
  expect(isTransient(CoworkErrorKind.OutputTruncated)).toBe(false);
  expect(getErrorLogLevel(CoworkErrorKind.OutputTruncated)).toBe('warn');
  expect(getUserErrorI18nKey(CoworkErrorKind.OutputTruncated)).toBe('coworkErrorOutputTruncated');
});

// ─── Single metadata table (COWORK_ERROR_SPECS) & i18n SSOT ────────────────

test('COWORK_ERROR_SPECS covers every CoworkErrorKind and backs all metadata helpers', () => {
  const allKinds = Object.values(CoworkErrorKind);
  expect(Object.keys(COWORK_ERROR_SPECS).sort()).toEqual([...allKinds].sort());

  for (const kind of allKinds) {
    const spec = COWORK_ERROR_SPECS[kind];
    expect(getErrorLogLevel(kind)).toBe(spec.logLevel);
    expect(isTransient(kind)).toBe(spec.transient);
    expect(getUserErrorI18nKey(kind)).toBe(spec.uiI18nKey);
    expect(getImErrorI18nKey(kind)).toBe(spec.imI18nKey);
    expect(shouldTriggerMagpieRecovery(kind)).toBe(spec.magpieRecovery);
  }

  const magpieRecoveryKinds = allKinds.filter(kind => shouldTriggerMagpieRecovery(kind)).sort();
  expect(magpieRecoveryKinds).toEqual(
    [
      CoworkErrorKind.NetworkError,
      CoworkErrorKind.GatewayDisconnected,
      CoworkErrorKind.GatewayDraining,
      CoworkErrorKind.StreamInterrupted,
    ].sort(),
  );

  // Unknown runtime strings fall back safely without throwing.
  const bogus = 'not_a_real_kind' as CoworkErrorKind;
  expect(getErrorLogLevel(bogus)).toBe('error');
  expect(isTransient(bogus)).toBe(false);
  expect(getUserErrorI18nKey(bogus)).toBe('coworkErrorUnknown');
  expect(getImErrorI18nKey(bogus)).toBeNull();
  expect(shouldTriggerMagpieRecovery(bogus)).toBe(false);
});

test('every CoworkErrorKind uiI18nKey is unified across main and renderer zh/en bundles', () => {
  try {
    for (const kind of Object.values(CoworkErrorKind)) {
      const key = getUserErrorI18nKey(kind);
      expect(zhCoworkErrorI18n[key], `zh SSOT: ${key}`).toBeTruthy();
      expect(enCoworkErrorI18n[key], `en SSOT: ${key}`).toBeTruthy();

      expect(zhCowork[key], `zh renderer: ${key}`).toBe(zhCoworkErrorI18n[key]);
      expect(enCowork[key], `en renderer: ${key}`).toBe(enCoworkErrorI18n[key]);

      setLanguage('zh');
      expect(t(key), `zh main: ${key}`).toBe(zhCoworkErrorI18n[key]);
      setLanguage('en');
      expect(t(key), `en main: ${key}`).toBe(enCoworkErrorI18n[key]);
    }
  } finally {
    setLanguage('zh');
  }
});
