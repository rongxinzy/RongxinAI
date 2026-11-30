import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { applyBrandText } from './brandText';

describe('applyBrandText', () => {
  const origEnv = process.env.APP_EDITION;

  beforeEach(() => {
    delete process.env.APP_EDITION;
    delete process.env.VITE_APP_EDITION;
  });

  afterEach(() => {
    if (origEnv !== undefined) {
      process.env.APP_EDITION = origEnv;
    } else {
      delete process.env.APP_EDITION;
    }
  });

  it('keeps text unchanged for the default ZhiYuan edition', () => {
    expect(applyBrandText('知远智能体 设置')).toBe('知远智能体 设置');
    expect(applyBrandText('About ZhiYuan Agent')).toBe('About ZhiYuan Agent');
  });

  it('rewrites brand names for a custom edition', () => {
    process.env.APP_EDITION = 'lingce';
    expect(applyBrandText('知远智能体 设置')).toBe('灵策智能体 设置');
    expect(applyBrandText('为知远智能体设置自定义指令...')).toBe('为灵策智能体设置自定义指令...');
    expect(applyBrandText('知远智能体 (ZhiYuan Agent)')).toBe('灵策智能体 (LingCe Agent)');
    expect(applyBrandText('About ZhiYuan Agent')).toBe('About LingCe Agent');
    expect(applyBrandText('Welcome to ZhiYuan')).toBe('Welcome to LingCe Agent');
    expect(applyBrandText('打开知远')).toBe('打开灵策');
  });

  it('does not rewrite internal identifiers glued to latin words', () => {
    process.env.APP_EDITION = 'lingce';
    expect(applyBrandText('ZhiYuanAgent')).toBe('ZhiYuanAgent');
  });
});
