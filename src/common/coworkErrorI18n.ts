/**
 * Shared single source of truth for user-facing `coworkError*` i18n copy.
 *
 * Typed against `CoworkErrorUserI18nKey` (derived from `COWORK_ERROR_SPECS`)
 * so both main and renderer bundles stay in sync and fail compilation when a
 * new `CoworkErrorKind` is added without zh/en translations.
 */

import type { CoworkErrorUserI18nKey } from './coworkError';

export const zhCoworkErrorI18n: Record<CoworkErrorUserI18nKey, string> = {
  coworkErrorAuthInvalid: '模型服务认证失败，请在模型设置中检查账号或 API 密钥。',
  coworkErrorInsufficientBalance: 'API 余额不足，请充值后重试。',
  coworkErrorInputTooLong: '对话超出模型的长度限制，请压缩上下文或新建对话。',
  coworkErrorCouldNotProcessPdf: '无法读取这份 PDF，请转为文本后重新发送。',
  coworkErrorModelNotFound: '请求的模型不存在或不可用，请在设置中检查模型配置。',
  coworkErrorModelCapabilityUnsupported:
    '当前模型不支持图像输入（服务端缺少视觉组件）。系统已尝试自动关闭该模型的图像输入能力，请重试；若仍失败请检查模型配置。',
  coworkErrorProviderUnavailable:
    '该会话使用的模型供应商已停用或模型已被移除。请到设置中重新启用供应商或切换其他模型后重试。',
  coworkErrorGatewayStartFailed: '网关启动失败，建议重启应用后再试。',
  coworkErrorGatewayDisconnected: '模型服务连接中断，请重试。仍无法连接时可重启应用。',
  coworkErrorServiceRestart: '模型服务正在重启，请稍后重试。',
  coworkErrorGatewayDraining: '模型服务正在重启，请稍后重试。',
  coworkErrorNetworkError: '网络连接失败，请检查网络设置后重试。',
  coworkErrorRateLimit: '请求过于频繁，请稍后再试。',
  coworkErrorContentFiltered: '内容未通过安全审核，请修改后重试。',
  coworkErrorServerError: '模型服务出错，请稍后重试。',
  coworkErrorStreamInterrupted: '与模型的连接中断，本次任务已停止。请重试。',
  coworkErrorOutputTruncated:
    '回复达到最大输出长度，未能完整生成。请缩短单次请求、要求分步或分段输出，或切换到输出上限更高的模型后重试。',
  coworkErrorEmptyResponse: '模型未返回可见回复，本次任务已停止。请重试，或新建会话后再试。',
  coworkErrorTurnTimeout: '模型长时间没有响应，本次任务已中断。请重试，或减少同时运行的任务数。',
  coworkErrorToolTimeout: '工具执行超时，请重试。',
  coworkErrorToolPermissionDenied: '工具操作未获授权，请检查权限后重试。',
  coworkErrorMaxIterations: '本轮已达到执行步数上限。请继续任务或缩小范围。',
  coworkErrorFileWriteTruncated:
    '文件内容被截断，未能完整写入。请让模型分块写入或减少单次写入长度。',
  coworkErrorEngineNotReady: '模型服务正在启动，请稍后重试。',
  coworkErrorUnknown: '任务执行出错，请重试。如果问题持续出现，请检查模型配置。',
};

export const enCoworkErrorI18n: Record<CoworkErrorUserI18nKey, string> = {
  coworkErrorAuthInvalid:
    'Model authentication failed. Check the account or API key in Model Settings.',
  coworkErrorInsufficientBalance: 'Insufficient API balance. Please top up and try again.',
  coworkErrorInputTooLong:
    'This conversation exceeds the model limit. Compact the context or start a new conversation.',
  coworkErrorCouldNotProcessPdf: 'Unable to read this PDF. Convert it to text and send it again.',
  coworkErrorModelNotFound:
    'The requested model does not exist or is unavailable. Please check the model configuration in settings.',
  coworkErrorModelCapabilityUnsupported:
    'The current model does not support image input (the server is missing the vision component). Image input has been automatically disabled for this model — please try again; if it still fails, check the model configuration.',
  coworkErrorProviderUnavailable:
    'The model provider used by this session is disabled or the model has been removed. Re-enable the provider or switch to another model in Settings, then try again.',
  coworkErrorGatewayStartFailed: 'Gateway failed to start. Please restart the app and try again.',
  coworkErrorGatewayDisconnected:
    'The model service disconnected. Try again, or restart the app if it stays disconnected.',
  coworkErrorServiceRestart: 'The model service is restarting. Try again shortly.',
  coworkErrorGatewayDraining: 'The model service is restarting. Try again shortly.',
  coworkErrorNetworkError:
    'Network connection failed. Please check your network settings and try again.',
  coworkErrorRateLimit: 'Too many requests. Please try again later.',
  coworkErrorContentFiltered:
    'Content did not pass the safety review. Please modify and try again.',
  coworkErrorServerError: 'The model service failed. Try again later.',
  coworkErrorStreamInterrupted:
    'The model connection was interrupted. This task has stopped. Please retry.',
  coworkErrorOutputTruncated:
    'The response reached the maximum output length before completion. Shorten the request, ask to generate in steps or chunks, or switch to a model with a higher output limit and try again.',
  coworkErrorEmptyResponse:
    'The model returned no visible reply, so this task stopped. Please retry or start a new session.',
  coworkErrorTurnTimeout: 'The model stopped responding. Please retry or reduce concurrent tasks.',
  coworkErrorToolTimeout: 'The tool timed out. Please retry.',
  coworkErrorToolPermissionDenied:
    'This tool action was not authorized. Check permissions and retry.',
  coworkErrorMaxIterations:
    'This run reached its step limit. Continue the task or narrow its scope.',
  coworkErrorFileWriteTruncated:
    'The file content was truncated. Ask the model to write smaller chunks.',
  coworkErrorEngineNotReady: 'The model service is starting. Try again shortly.',
  coworkErrorUnknown:
    'Task failed due to an unexpected error. Please retry. If the issue persists, check your model configuration.',
};
