import { BackgroundKind, DEFAULT_BACKGROUND } from '../background/background';
import type { ThemeAppearance } from './types';
import { quietStudioLightLowDprTokens, quietStudioLightTokens } from './quiet-studio-v4';

/**
 * Zenith Light - Quiet Winter v6.0 (Alabaster & Pure Monochrome)
 *
 * Pure achromatic paper-and-ink palette with zero chrome tinting, Monochrome
 * Ink primary CTA, crisp hairline borders, and soft ice-blue reserved
 * exclusively for winter snow and frost.
 */
export const zenithLight: ThemeAppearance = {
  meta: {
    id: 'zenith-light',
    name: 'Zenith Light',
    description: 'Quiet Winter light theme (Alabaster Studio)',
    appearance: 'light',
  },
  background: {
    ...DEFAULT_BACKGROUND,
    kind: BackgroundKind.Color,
    color: '#FAFAFA',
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
    'state-avatar-blend': 'darken',
    'state-banner-destructive-bg': 'color-mix(in oklab, var(--zy-destructive) 8%, transparent)',
    'state-banner-destructive-border':
      'color-mix(in oklab, var(--zy-destructive) 25%, transparent)',
    'state-banner-destructive-text':
      'color-mix(in oklab, var(--zy-destructive) 70%, var(--zy-component-palette-black))',
    'state-banner-warning-bg': 'color-mix(in oklab, var(--zy-warning) 10%, transparent)',
    'state-banner-warning-border': 'color-mix(in oklab, var(--zy-warning) 30%, transparent)',
    'state-banner-warning-text':
      'color-mix(in oklab, var(--zy-warning) 60%, var(--zy-component-palette-black))',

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
    'model-tag-violet-background': 'rgba(139, 92, 246, 0.1)',
    'model-tag-violet-foreground': '#7C3AED',
    'model-tag-violet-border': 'rgba(139, 92, 246, 0.3)',
    'model-tag-green-background': 'rgba(16, 185, 129, 0.1)',
    'model-tag-green-foreground': '#059669',
    'model-tag-green-border': 'rgba(16, 185, 129, 0.3)',
    'skill-blue-background': 'rgba(59, 130, 246, 0.08)',
    'skill-blue-foreground': '#3B82F6',

    // ── Gradients & Charts ──
    'gradient-1': 'rgba(59, 130, 246, 0.05)',
    'gradient-2': 'rgba(139, 92, 246, 0.05)',
    'semantic-chart-1': '#3B82F6',
    'semantic-chart-2': '#8B5CF6',
    'semantic-chart-3': '#10B981',
    'semantic-chart-4': '#F59E0B',
    'semantic-chart-5': '#EF4444',

    // ── Component Palettes ──
    'component-palette-white': '#FFFFFF',
    'component-palette-black': '#000000',
    'component-palette-blue-400': '#60A5FA',
    'component-palette-blue-500': '#3B82F6',
    'component-palette-blue-600': '#2563EB',
    'component-palette-green-400': '#34D399',
    'component-palette-green-500': '#10B981',
    'component-palette-green-600': '#059669',
    'component-palette-yellow-50': '#FEFCE8',
    'component-palette-yellow-200': '#FEF08A',
    'component-palette-yellow-400': '#FACC15',
    'component-palette-yellow-500': '#EAB308',
    'component-palette-yellow-600': '#CA8A04',
    'component-palette-yellow-700': '#A16207',
    'component-palette-yellow-800': '#854D0E',
    'component-palette-yellow-900': '#713F12',
    'component-palette-amber-50': '#FFFBEB',
    'component-palette-amber-200': '#FDE68A',
    'component-palette-amber-400': '#FBBF24',
    'component-palette-amber-500': '#F59E0B',
    'component-palette-amber-700': '#B45309',
    'component-palette-amber-800': '#92400E',
    'component-palette-amber-950': '#451A03',
    'component-palette-orange-500': '#F97316',
    'component-palette-orange-600': '#EA580C',
    'component-palette-red-50': '#FEF2F2',
    'component-palette-red-200': '#FECACA',
    'component-palette-red-400': '#F87171',
    'component-palette-red-500': '#EF4444',
    'component-palette-red-600': '#DC2626',
    'component-palette-red-700': '#B91C1C',
    'component-palette-red-800': '#991B1B',
    'component-palette-red-900': '#7F1D1D',
    'component-palette-neutral-50': '#FAFAFA',
    'component-palette-neutral-200': '#E5E5E5',
    'component-palette-neutral-300': '#D4D4D4',
    'component-palette-neutral-600': '#525252',
    'component-palette-neutral-700': '#404040',
    'component-palette-neutral-800': '#262626',
    'component-palette-neutral-950': '#0A0A0A',
    'component-palette-gray-300': '#D1D5DB',
    'component-palette-gray-400': '#9CA3AF',
    'component-palette-gray-600': '#4B5563',
    'component-palette-zinc-100': '#F4F4F5',
    'component-palette-zinc-400': '#A1A1AA',
    'component-palette-zinc-800': '#27272A',
    'component-palette-zinc-950': '#09090B',

    // ── Editor Colors ──
    'component-editor-selection': 'rgba(59, 130, 246, 0.15)',
    'component-editor-active-line': 'rgba(59, 130, 246, 0.05)',
    'component-editor-deleted': 'rgba(239, 68, 68, 0.1)',
    'component-editor-inserted': 'rgba(16, 185, 129, 0.1)',
    'component-editor-indent': 'rgba(0, 0, 0, 0.03)',
    'component-editor-indent-active': 'rgba(59, 130, 246, 0.15)',
    'component-editor-deleted-chunk': 'rgba(239, 68, 68, 0.08)',
    'component-editor-inserted-chunk': 'rgba(16, 185, 129, 0.08)',
    'component-editor-changed': 'rgba(245, 158, 11, 0.15)',
    'component-editor-search': 'rgba(245, 158, 11, 0.25)',
    'component-editor-search-selected': 'rgba(245, 158, 11, 0.4)',
    'component-editor-error': 'rgba(239, 68, 68, 0.15)',
    'component-editor-indent-fallback': 'rgba(0, 0, 0, 0.03)',
    'component-editor-indent-active-fallback': 'rgba(59, 130, 246, 0.1)',

    // ── Overlay ──
    'component-overlay-strong': 'rgba(10, 22, 40, 0.4)',

    // ── Diff Colors ──
    'component-diff-added': '#10B981',
    'component-diff-removed': '#EF4444',
    'component-diff-added-background': 'rgba(16, 185, 129, 0.1)',
    'component-diff-removed-background': 'rgba(239, 68, 68, 0.1)',

    // ── Component Misc ──
    'component-shimmer': 'rgba(59, 130, 246, 0.1)',

    // ── Syntax Highlighting (CodeMirror) ──
    'syntax-codemirror-0': 'rgba(255, 255, 255, 0.95)',
    'syntax-codemirror-6': '#64748B',
    'syntax-codemirror-7': '#3B82F6',
    'syntax-codemirror-8': '#10B981',
    'syntax-codemirror-9': '#8B5CF6',
    'syntax-codemirror-10': '#F59E0B',
    'syntax-codemirror-11': '#EF4444',
    'syntax-codemirror-12': '#EC4899',
    'syntax-codemirror-13': '#06B6D4',
    'syntax-codemirror-14': '#84CC16',
    'syntax-codemirror-15': '#F97316',
    'syntax-codemirror-16': '#A855F7',
    'syntax-codemirror-17': '#14B8A6',
    'syntax-codemirror-18': '#FB923C',

    // ── Syntax Highlighting (Shiki) ──
    'syntax-shiki-token-comment': '#64748B',
    'syntax-shiki-token-keyword': '#8B5CF6',
    'syntax-shiki-token-string': '#10B981',
    'syntax-shiki-token-string-expression': '#059669',
    'syntax-shiki-token-constant': '#F59E0B',
    'syntax-shiki-token-parameter': '#3B82F6',
    'syntax-shiki-token-function': '#06B6D4',
    'syntax-shiki-token-punctuation': '#475569',
    'syntax-shiki-token-link': '#2563EB',
    'syntax-shiki-ansi-black': '#0F172A',
    'syntax-shiki-ansi-bright-black': '#475569',
    'syntax-shiki-ansi-red': '#EF4444',
    'syntax-shiki-ansi-bright-red': '#F87171',
    'syntax-shiki-ansi-green': '#10B981',
    'syntax-shiki-ansi-bright-green': '#34D399',
    'syntax-shiki-ansi-yellow': '#F59E0B',
    'syntax-shiki-ansi-bright-yellow': '#FBBF24',
    'syntax-shiki-ansi-blue': '#3B82F6',
    'syntax-shiki-ansi-bright-blue': '#60A5FA',
    'syntax-shiki-ansi-magenta': '#8B5CF6',
    'syntax-shiki-ansi-bright-magenta': '#A78BFA',
    'syntax-shiki-ansi-cyan': '#06B6D4',
    'syntax-shiki-ansi-bright-cyan': '#22D3EE',
    'syntax-shiki-ansi-white': '#E2E8F0',
    'syntax-shiki-ansi-bright-white': '#F8FAFC',

    // ── v6.0 Quiet Winter core tokens ──
    ...quietStudioLightTokens,
  },
  lowDprTokens: quietStudioLightLowDprTokens,
};
