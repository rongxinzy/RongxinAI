import {
  classifyCoworkError,
  CoworkErrorKind,
  getUserErrorI18nKey,
} from '../../common/coworkError';
import { normalizeError, readErrorMessage } from './errorNormalization';
import { i18nService } from './i18n';

const DEFAULT_FALLBACK_KEY = 'operationFailed';

/**
 * Resolve the text a surface should show for an error produced by the app.
 */
export function appErrorText(error: unknown, fallbackKey = DEFAULT_FALLBACK_KEY): string {
  const message = readErrorMessage(error).trim();
  if (!message) return i18nService.t(fallbackKey);

  const classified = classifyCoworkError(message);
  if (classified.kind !== CoworkErrorKind.Unknown) {
    return i18nService.t(getUserErrorI18nKey(classified.kind));
  }
  return normalizeError(message);
}

/**
 * Translate and forward the raw detail to the application log. Use this at
 * event handlers; render paths use {@link appErrorText} so repeated renders do
 * not flood the log.
 */
export function reportAppError(
  error: unknown,
  fallbackKey = DEFAULT_FALLBACK_KEY,
  tag = 'App',
): string {
  const message = readErrorMessage(error).trim();
  if (message) {
    console.error(`[${tag}] ${message}`);
    // The bridge only exists in the Electron renderer; unit tests and any
    // non-window context must still be able to format the error.
    if (typeof window !== 'undefined') {
      window.electron?.log?.fromRenderer?.('error', tag, message);
    }
  }
  return appErrorText(error, fallbackKey);
}
