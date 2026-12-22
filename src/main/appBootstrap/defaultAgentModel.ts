import { getStore } from './runtimeServices';
import { getBranding } from '../../shared/branding';
import { isRetiredHostModel } from '../magpie/hostProviders';
import { MAGPIE_DEFAULT_MODEL_ID_KEY } from '../magpie/modelService';
import { aisphereService } from '../extensions/aisphere';

/** The model id configured as the default for agent sessions, or empty when unset/retired. */
export const resolveDefaultAgentModelRef = (): string => {
  if (getBranding().features.enableAISphere) return aisphereService.defaultModelRef();
  const modelRef = getStore().get<string>(MAGPIE_DEFAULT_MODEL_ID_KEY)?.trim() ?? '';
  if (!modelRef) return '';
  return isRetiredHostModel(modelRef) ? '' : modelRef;
};
