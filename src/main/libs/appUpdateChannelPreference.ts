import { AppUpdateChannelPreference } from '../../shared/appUpdate/constants';
import type { SqliteStore } from '../sqliteStore';

const APP_UPDATE_CHANNEL_STORE_KEY = 'app_update_channel';

export const readChannelPreference = (store: SqliteStore): AppUpdateChannelPreference => {
  const stored = store.get<string>(APP_UPDATE_CHANNEL_STORE_KEY);
  return stored === AppUpdateChannelPreference.Beta
    ? AppUpdateChannelPreference.Beta
    : AppUpdateChannelPreference.Stable;
};

export const writeChannelPreference = (
  store: SqliteStore,
  channel: AppUpdateChannelPreference,
): void => {
  if (
    channel !== AppUpdateChannelPreference.Stable &&
    channel !== AppUpdateChannelPreference.Beta
  ) {
    throw new Error('Unsupported update channel preference');
  }
  store.set(APP_UPDATE_CHANNEL_STORE_KEY, channel);
};
