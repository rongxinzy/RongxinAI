// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, test, vi } from 'vitest';

import { i18nService } from '../../../services/i18n';
import { ModelInspectorSheet } from './ModelInspectorSheet';

describe('ModelInspectorSheet', () => {
  test('formats context presets cleanly and gates MoE CPU offload to MoE models only', async () => {
    const user = userEvent.setup();
    const prevLang = i18nService.getLanguage();
    try {
      i18nService.setLanguage('zh', { persist: false });
      const { rerender } = render(
        <ModelInspectorSheet
          open
          model={{
            name: 'Qwen3-8B-Q4_K_M.gguf',
            size: 5_000_000_000,
            details: { parameter_size: '8B', quantization_level: 'Q4_K_M', context_length: 65536 },
          }}
          serviceConfig={{}}
          onOpenChange={vi.fn()}
          onSavePreferences={vi.fn().mockResolvedValue(true)}
          onValidationError={vi.fn()}
        />,
      );

      expect(screen.getByText('Qwen3-8B-Q4_K_M')).toBeInTheDocument();
      expect(screen.getByText('32K')).toBeInTheDocument();
      expect(screen.queryByText('32768')).not.toBeInTheDocument();

      await user.click(screen.getByRole('button', { name: '高级参数' }));
      expect(screen.queryByLabelText('MoE 专家层卸载至 CPU 的层数')).not.toBeInTheDocument();

      rerender(
        <ModelInspectorSheet
          open
          model={{
            name: 'Qwen3-30B-A3B-Q4_K_M.gguf',
            size: 18_000_000_000,
            details: {
              parameter_size: '30B-A3B',
              quantization_level: 'Q4_K_M',
              context_length: 131072,
            },
          }}
          serviceConfig={{}}
          onOpenChange={vi.fn()}
          onSavePreferences={vi.fn().mockResolvedValue(true)}
          onValidationError={vi.fn()}
        />,
      );

      await user.click(screen.getByRole('button', { name: '高级参数' }));
      expect(screen.getByLabelText('MoE 专家层卸载至 CPU 的层数')).toBeInTheDocument();
    } finally {
      i18nService.setLanguage(prevLang, { persist: false });
    }
  });
});
