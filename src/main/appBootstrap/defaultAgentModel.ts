import { getStore } from './runtimeServices';
import { getBranding } from '../../shared/branding';
import { COMMUNITY_FREE_MAGPIE_MODEL_REF } from '../../shared/magpie/constants';
import { isRetiredHostModel } from '../magpie/hostProviders';
import { MAGPIE_DEFAULT_MODEL_ID_KEY } from '../magpie/modelService';
import { aisphereService } from '../extensions/aisphere';

/** The model id configured as the default for agent sessions (defaults to ZhiYuan Free when unset). */
export const resolveDefaultAgentModelRef = (): string => {
  if (getBranding().features.enableAISphere) return aisphereService.defaultModelRef();
  const modelRef = getStore().get<string>(MAGPIE_DEFAULT_MODEL_ID_KEY)?.trim() ?? '';
  if (!modelRef) return COMMUNITY_FREE_MAGPIE_MODEL_REF;
  return isRetiredHostModel(modelRef) ? '' : modelRef;
};
