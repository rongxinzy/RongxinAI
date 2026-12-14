import { describe, expect, test } from 'vitest';

import { InferenceEdition, isLocalInferenceEnabledForEdition } from '../../shared/inferenceEdition';
import { shouldShowLocalInferenceNavigation } from './managedModelUiPolicy';

describe('managed model UI policy', () => {
  test('hides local inference navigation only for exclusive managed models or chat mode', () => {
    expect(shouldShowLocalInferenceNavigation(false, true, InferenceEdition.Cuda)).toBe(false);
    expect(shouldShowLocalInferenceNavigation(false, false, InferenceEdition.Cuda)).toBe(true);
    expect(shouldShowLocalInferenceNavigation(true, false, InferenceEdition.Cuda)).toBe(false);
    expect(shouldShowLocalInferenceNavigation(false, false)).toBe(
      isLocalInferenceEnabledForEdition(InferenceEdition.Lite),
    );
  });
});
