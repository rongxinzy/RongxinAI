import type { ComponentAppearances } from '../components/contract';
import type { ThemeBackground } from '../background/background';
import type { TokenName } from '../tokens/contract';

interface ThemeMeta {
  id: string;
  name: string;
  description: string;
  appearance: 'light' | 'dark';
}

/** A theme must provide a CSS value for every key in TOKEN_CONTRACT */
type ThemeTokens = Record<TokenName, string>;

export interface ThemeAppearance {
  meta: ThemeMeta;
  tokens: ThemeTokens;
  /** Optional clarity overrides emitted under `@media (max-resolution: 1.6dppx)` for 1x–1.5x displays. */
  lowDprTokens?: Partial<ThemeTokens>;
  background?: ThemeBackground;
}

export interface ThemeDefinition extends ThemeAppearance {
  components: ComponentAppearances;
}
