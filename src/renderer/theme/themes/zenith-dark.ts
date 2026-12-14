import { BackgroundKind, DEFAULT_BACKGROUND } from '../background/background';
import type { ThemeAppearance } from './types';
import { quietStudioDarkLowDprTokens, quietStudioDarkTokens } from './quiet-studio-v4';

/**
 * Zenith Dark - Quiet Winter v6.0 (Obsidian Studio)
 *
 * Pure obsidian canvas framed by a subtly lighter charcoal sidebar, Monochrome
 * Ink primary CTA, crisp white specular top edges, and moonlight silver winter
 * snow and frost.
 */
export const zenithDark: ThemeAppearance = {
  meta: {
    id: 'zenith-dark',
    name: 'Zenith Dark',
    description: 'Quiet Winter dark theme (Obsidian Studio)',
    appearance: 'dark',
  },
  background: {
    ...DEFAULT_BACKGROUND,
    kind: BackgroundKind.Color,
    color: '#111115',
    opacity: 0,
  },
  tokens: {
    // ── Extended Display Scale (contract slots above v6 six-step UI scale) ──
    'component-text-4xl': '28px',
    'component-text-4xl--line-height': '36px',
    'component-text-5xl': '32px',
    'component-text-5xl--line-height': '40px',
    'component-text-6xl': '36px',
    'component-text-6xl--line-height': '44px',
    'component-text-7xl': '40px',
    'component-text-7xl--line-height': '48px',
    'component-text-8xl': '48px',
    'component-text-8xl--line-height': '56px',
    'component-text-9xl': '56px',
    'component-text-9xl--line-height': '64px',

    // ── Font Weights ──
    'component-font-weight-normal': '400',
    'component-font-weight-medium': '500',
    'component-font-weight-semibold': '600',
    'component-font-weight-bold': '700',

    // ── Appearance-conditioned state tokens ──
    'state-avatar-blend': 'lighten',
    'state-banner-destructive-bg': 'color-mix(in oklab, var(--zy-destructive) 16%, transparent)',
    'state-banner-destructive-border':
      'color-mix(in oklab, var(--zy-destructive) 40%, transparent)',
    'state-banner-destructive-text': 'var(--zy-destructive)',
    'state-banner-warning-bg': 'color-mix(in oklab, var(--zy-warning) 14%, transparent)',
    'state-banner-warning-border': 'color-mix(in oklab, var(--zy-warning) 35%, transparent)',
    'state-banner-warning-text': 'var(--zy-warning)',

    // ── Switch Control Geometry ──
    'style-switch-width': '36px',
    'style-switch-height': '20px',
    'style-switch-thumb-size': '16px',
    'style-switch-width-sm': '28px',
    'style-switch-height-sm': '16px',
    'style-switch-thumb-size-sm': '12px',
    'style-switch-thumb-offset': '2px',
    'style-switch-hover-extend': '1px',
    'style-switch-press-extend': '2px',
    'style-switch-press-shrink': '1px',
    'style-switch-motion-ms': '150',

    // ── Model & Skill Tag Accents ──
    'model-tag-violet-background': 'rgba(167, 139, 250, 0.15)',
    'model-tag-violet-foreground': '#A78BFA',
    'model-tag-violet-border': 'rgba(167, 139, 250, 0.35)',
    'model-tag-green-background': 'rgba(52, 211, 153, 0.15)',
    'model-tag-green-foreground': '#34D399',
    'model-tag-green-border': 'rgba(52, 211, 153, 0.35)',
    'skill-blue-background': 'rgba(96, 165, 250, 0.12)',
    'skill-blue-foreground': '#60A5FA',

    // ── Gradients & Charts ──
    'gradient-1': 'rgba(96, 165, 250, 0.08)',
    'gradient-2': 'rgba(167, 139, 250, 0.08)',
    'semantic-chart-1': '#60A5FA',
    'semantic-chart-2': '#A78BFA',
    'semantic-chart-3': '#34D399',
    'semantic-chart-4': '#FBBF24',
    'semantic-chart-5': '#F87171',

    // ── Component Palettes ──
    'component-palette-white': '#FFFFFF',
    'component-palette-black': '#000000',
    'component-palette-blue-400': '#60A5FA',
    'component-palette-blue-500': '#3B82F6',
    'component-palette-blue-600': '#2563EB',
    'component-palette-green-400': '#34D399',
    'component-palette-green-500': '#10B981',
    'component-palette-green-600': '#059669',
    'component-palette-yellow-50': '#713F12',
    'component-palette-yellow-200': '#A16207',
    'component-palette-yellow-400': '#FACC15',
    'component-palette-yellow-500': '#EAB308',
    'component-palette-yellow-600': '#CA8A04',
    'component-palette-yellow-700': '#A16207',
    'component-palette-yellow-800': '#854D0E',
    'component-palette-yellow-900': '#713F12',
    'component-palette-amber-50': '#78350F',
    'component-palette-amber-200': '#B45309',
    'component-palette-amber-400': '#FBBF24',
    'component-palette-amber-500': '#F59E0B',
    'component-palette-amber-700': '#B45309',
    'component-palette-amber-800': '#92400E',
    'component-palette-amber-950': '#451A03',
    'component-palette-orange-500': '#F97316',
    'component-palette-orange-600': '#EA580C',
    'component-palette-red-50': '#7F1D1D',
    'component-palette-red-200': '#B91C1C',
    'component-palette-red-400': '#F87171',
    'component-palette-red-500': '#EF4444',
    'component-palette-red-600': '#DC2626',
    'component-palette-red-700': '#B91C1C',
    'component-palette-red-800': '#991B1B',
    'component-palette-red-900': '#7F1D1D',
    'component-palette-neutral-50': '#0A0A0A',
    'component-palette-neutral-200': '#404040',
    'component-palette-neutral-300': '#525252',
    'component-palette-neutral-600': '#A3A3A3',
    'component-palette-neutral-700': '#D4D4D4',
    'component-palette-neutral-800': '#E5E5E5',
    'component-palette-neutral-950': '#FAFAFA',
    'component-palette-gray-300': '#6B7280',
    'component-palette-gray-400': '#9CA3AF',
    'component-palette-gray-600': '#D1D5DB',
    'component-palette-zinc-100': '#27272A',
    'component-palette-zinc-400': '#A1A1AA',
    'component-palette-zinc-800': '#F4F4F5',
    'component-palette-zinc-950': '#FAFAFA',

    // ── Editor Colors ──
    'component-editor-selection': 'rgba(96, 165, 250, 0.20)',
    'component-editor-active-line': 'rgba(96, 165, 250, 0.08)',
    'component-editor-deleted': 'rgba(248, 113, 113, 0.15)',
    'component-editor-inserted': 'rgba(52, 211, 153, 0.15)',
    'component-editor-indent': 'rgba(255, 255, 255, 0.04)',
    'component-editor-indent-active': 'rgba(96, 165, 250, 0.20)',
    'component-editor-deleted-chunk': 'rgba(248, 113, 113, 0.12)',
    'component-editor-inserted-chunk': 'rgba(52, 211, 153, 0.12)',
    'component-editor-changed': 'rgba(251, 191, 36, 0.20)',
    'component-editor-search': 'rgba(251, 191, 36, 0.30)',
    'component-editor-search-selected': 'rgba(251, 191, 36, 0.45)',
    'component-editor-error': 'rgba(248, 113, 113, 0.20)',
    'component-editor-indent-fallback': 'rgba(255, 255, 255, 0.04)',
    'component-editor-indent-active-fallback': 'rgba(96, 165, 250, 0.15)',

    // ── Overlay ──
    'component-overlay-strong': 'rgba(10, 14, 26, 0.6)',

    // ── Diff Colors ──
    'component-diff-added': '#34D399',
    'component-diff-removed': '#F87171',
    'component-diff-added-background': 'rgba(52, 211, 153, 0.15)',
    'component-diff-removed-background': 'rgba(248, 113, 113, 0.15)',

    // ── Component Misc ──
    'component-shimmer': 'rgba(96, 165, 250, 0.15)',

    // ── Syntax Highlighting (CodeMirror) ──
    'syntax-codemirror-0': 'rgba(15, 20, 30, 0.95)',
    'syntax-codemirror-6': '#94A3B8',
    'syntax-codemirror-7': '#60A5FA',
    'syntax-codemirror-8': '#34D399',
    'syntax-codemirror-9': '#A78BFA',
    'syntax-codemirror-10': '#FBBF24',
    'syntax-codemirror-11': '#F87171',
    'syntax-codemirror-12': '#F472B6',
    'syntax-codemirror-13': '#22D3EE',
    'syntax-codemirror-14': '#A3E635',
    'syntax-codemirror-15': '#FB923C',
    'syntax-codemirror-16': '#C084FC',
    'syntax-codemirror-17': '#2DD4BF',
    'syntax-codemirror-18': '#FDBA74',

    // ── Syntax Highlighting (Shiki) ──
    'syntax-shiki-token-comment': '#94A3B8',
    'syntax-shiki-token-keyword': '#A78BFA',
    'syntax-shiki-token-string': '#34D399',
    'syntax-shiki-token-string-expression': '#10B981',
    'syntax-shiki-token-constant': '#FBBF24',
    'syntax-shiki-token-parameter': '#60A5FA',
    'syntax-shiki-token-function': '#22D3EE',
    'syntax-shiki-token-punctuation': '#CBD5E1',
    'syntax-shiki-token-link': '#3B82F6',
    'syntax-shiki-ansi-black': '#0F172A',
    'syntax-shiki-ansi-bright-black': '#475569',
    'syntax-shiki-ansi-red': '#F87171',
    'syntax-shiki-ansi-bright-red': '#FCA5A5',
    'syntax-shiki-ansi-green': '#34D399',
    'syntax-shiki-ansi-bright-green': '#6EE7B7',
    'syntax-shiki-ansi-yellow': '#FBBF24',
    'syntax-shiki-ansi-bright-yellow': '#FDE047',
    'syntax-shiki-ansi-blue': '#60A5FA',
    'syntax-shiki-ansi-bright-blue': '#93C5FD',
    'syntax-shiki-ansi-magenta': '#A78BFA',
    'syntax-shiki-ansi-bright-magenta': '#C4B5FD',
    'syntax-shiki-ansi-cyan': '#22D3EE',
    'syntax-shiki-ansi-bright-cyan': '#67E8F9',
    'syntax-shiki-ansi-white': '#CBD5E1',
    'syntax-shiki-ansi-bright-white': '#F1F5F9',

    // ── v6.0 Quiet Winter core tokens ──
    ...quietStudioDarkTokens,
  },
  lowDprTokens: quietStudioDarkLowDprTokens,
};
