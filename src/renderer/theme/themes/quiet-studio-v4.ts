import type { ComponentAppearances } from '../components/contract';
import { recipe } from '../components/recipe';
import { sidebarTaskAppearances } from '../components/shell-sidebar';

/**
 * v5.0 Quiet Winter appearance overrides.
 *
 * Implements DESIGN.md v5.0: cool-aired winter palettes (First Snow Morning /
 * Winter Eve Hearth), editorial serif display contrast, specular top edges,
 * double-shell frosted composer halo, and subtle ambient winter surfaces.
 */

const transition = {
  'transition-property': 'color, background-color, border-color, box-shadow, opacity, translate',
  'transition-duration': '150ms',
  'transition-timing-function': 'cubic-bezier(0.22, 1, 0.36, 1)',
} as const;

const focusRing = {
  'outline-color': 'var(--ring)',
  'outline-style': 'solid',
  'outline-width': '2px',
  'outline-offset': '1px',
  'box-shadow': 'none',
} as const;

const sansFont =
  "-apple-system, BlinkMacSystemFont, 'SF Pro Text', 'Segoe UI', 'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei UI', sans-serif";
const headingFont =
  "'New York', 'Iowan Old Style', Georgia, 'Songti SC', STSong, 'Noto Serif SC', serif";
const monoFont = "'SF Mono', 'Fira Code', Menlo, Monaco, Consolas, monospace";

export const quietStudioLightTokens: Record<string, string> = {
  // Six-step type scale, 12 / 14 / 16 / 18 / 20 / 24.
  'component-text-xs': '12px',
  'component-text-xs--line-height': '16px',
  'component-text-sm': '14px',
  'component-text-sm--line-height': '20px',
  'component-text-base': '16px',
  'component-text-base--line-height': '24px',
  'component-text-lg': '18px',
  'component-text-lg--line-height': '28px',
  'component-text-xl': '20px',
  'component-text-xl--line-height': '28px',
  'component-text-2xl': '24px',
  'component-text-2xl--line-height': '32px',
  'component-text-3xl': '30px',
  'component-text-3xl--line-height': '40px',
  'style-text-xxl': '24px',
  'style-text-xxl--line-height': '32px',
  'style-body-leading': '1.5',

  'style-font-sans': sansFont,
  'style-font-heading': headingFont,
  'style-font-mono': monoFont,

  radius: '8px',
  'semantic-radius': '8px',
  'semantic-radius-sm': '4px',
  'semantic-radius-md': '6px',
  'semantic-radius-lg': '8px',
  'semantic-radius-xl': '14px',
  'style-radius-sm': '4px',
  'style-radius-md': '6px',
  'style-radius-lg': '8px',
  'style-radius-xl': '14px',
  'style-radius-2xl': '18px',
  'style-radius-3xl': '22px',
  'style-work-chat-thumb-radius': '6px',

  // Multi-layer physical contact + ambient shadows with subtle crisp top specular.
  'style-shadow-xs': 'inset 0 1px 0 rgba(255, 255, 255, 0.85), 0 1px 2px rgba(18, 32, 56, 0.04)',
  'style-shadow-sm':
    'inset 0 1px 0 rgba(255, 255, 255, 0.9), 0 1px 2px rgba(18, 32, 56, 0.04), 0 8px 22px -6px rgba(32, 62, 108, 0.09)',
  'style-shadow-md':
    'inset 0 1px 0 rgba(255, 255, 255, 0.92), 0 2px 6px rgba(18, 32, 56, 0.05), 0 14px 36px -8px rgba(42, 82, 148, 0.14)',
  'style-shadow-lg':
    'inset 0 1px 0 rgba(255, 255, 255, 0.85), 0 16px 48px -12px rgba(18, 32, 56, 0.16)',
  'style-shadow-xl':
    'inset 0 1px 0 rgba(255, 255, 255, 0.85), 0 16px 48px -12px rgba(18, 32, 56, 0.16)',
  'style-shadow-2xl':
    'inset 0 1px 0 rgba(255, 255, 255, 0.85), 0 16px 48px -12px rgba(18, 32, 56, 0.16)',
  'style-shadow-subtle': '0 1px 2px rgba(18, 32, 56, 0.04)',
  'style-shadow-card':
    'inset 0 1px 0 rgba(255, 255, 255, 0.85), 0 1px 2px rgba(18, 32, 56, 0.04)',
  'style-shadow-elevated':
    'inset 0 1px 0 rgba(255, 255, 255, 0.9), 0 2px 6px rgba(18, 32, 56, 0.05), 0 14px 36px -8px rgba(42, 82, 148, 0.14)',
  'style-shadow-modal':
    'inset 0 1px 0 rgba(255, 255, 255, 0.85), 0 16px 48px -12px rgba(18, 32, 56, 0.16)',
  'style-shadow-popover':
    'inset 0 1px 0 rgba(255, 255, 255, 0.85), 0 16px 48px -12px rgba(18, 32, 56, 0.16)',
  'style-shadow-glow-accent': 'none',
  'style-shadow-inset': 'none',
  'style-ease-smooth': 'cubic-bezier(0.22, 1, 0.36, 1)',

  // First Snow Morning (浅色 · 初雪晨窗)
  background: '#FCFDFE',
  foreground: '#172030',
  surface: '#EEF2F7',
  'surface-foreground': '#172030',
  'surface-raised': '#FFFFFF',
  'surface-tertiary': '#EEF2F7',
  'surface-overlay': '#FFFFFF',

  accent: 'rgba(22, 42, 74, 0.045)',
  'accent-foreground': '#172030',

  'chat-user': 'rgba(22, 42, 74, 0.055)',
  'chat-user-foreground': '#172030',
  'chat-bot': 'transparent',
  'chat-bot-foreground': '#172030',

  'text-primary': '#172030',
  'text-muted-foreground': '#4E5A6D',
  'text-muted': '#687588',

  border: 'rgba(24, 42, 72, 0.07)',
  'border-subtle': 'rgba(24, 42, 72, 0.07)',
  'input-border': 'rgba(24, 42, 72, 0.11)',

  primary: '#366BE0',
  'primary-foreground': '#FFFFFF',
  'primary-hover': '#2A5CCF',
  'primary-strong': '#366BE0',
  'primary-muted': 'rgba(54, 107, 224, 0.10)',
  'switch-thumb-foreground': '#172030',
  'switch-track-checked': '#172030',
  'switch-track-checked-hover': '#2C3A52',

  destructive: '#D93829',
  'destructive-foreground': '#FFFFFF',
  'style-destructive-confirm': '#D93829',
  success: '#13935C',
  warning: '#D48942',

  ring: 'rgba(54, 107, 224, 0.38)',

  'semantic-background': '#FCFDFE',
  'semantic-foreground': '#172030',
  'semantic-card': '#FFFFFF',
  'semantic-card-foreground': '#172030',
  'semantic-popover': '#FFFFFF',
  'semantic-popover-foreground': '#172030',
  'semantic-primary': '#366BE0',
  'semantic-primary-foreground': '#FFFFFF',
  'semantic-secondary': 'rgba(22, 42, 74, 0.045)',
  'semantic-secondary-foreground': '#172030',
  'semantic-muted': 'rgba(22, 42, 74, 0.045)',
  'semantic-muted-foreground': '#4E5A6D',
  'semantic-accent': 'rgba(22, 42, 74, 0.045)',
  'semantic-accent-foreground': '#172030',
  'semantic-destructive': '#D93829',
  'semantic-border': 'rgba(24, 42, 72, 0.07)',
  'semantic-input': 'rgba(24, 42, 72, 0.11)',
  'semantic-ring': 'rgba(54, 107, 224, 0.38)',

  'semantic-sidebar': '#EEF2F7',
  'semantic-sidebar-foreground': '#172030',
  'semantic-sidebar-primary': '#366BE0',
  'semantic-sidebar-primary-foreground': '#FFFFFF',
  'semantic-sidebar-accent': 'rgba(22, 42, 74, 0.07)',
  'semantic-sidebar-accent-foreground': '#172030',
  'semantic-sidebar-border': 'rgba(24, 42, 72, 0.07)',
  'semantic-sidebar-ring': 'rgba(54, 107, 224, 0.38)',

  'state-input-solid': '#FFFFFF',
  'state-input-hover': 'rgba(22, 42, 74, 0.045)',
  'state-input-border': 'rgba(24, 42, 72, 0.11)',
  'state-input-field': 'transparent',
  'state-muted-hover': 'rgba(22, 42, 74, 0.045)',
  'state-login-hover-tint': 'rgba(22, 42, 74, 0.045)',
  'state-session-tint': 'rgba(22, 42, 74, 0.03)',
  'state-page-pill-bg': 'rgba(255, 255, 255, 0.86)',
  'state-page-pill-hover': '#FFFFFF',
  'state-muted-tab-text': '#4E5A6D',
  'state-tab-selected-border': 'rgba(24, 42, 72, 0.09)',
  'state-input-tint-percent': '50%',
  'state-input-disabled-tint-percent': '50%',
  'state-destructive-tint-percent': '10%',
  'state-destructive-border': '#D93829',
  'state-destructive-focus-ring': '20%',
  'state-destructive-hover-tint-percent': '14%',
  'state-primary-border-tint-percent': '30%',
  'state-primary-fill-tint-percent': '8%',

  'style-work-chat-thumb': '#FFFFFF',
  'style-work-chat-track': 'rgba(22, 42, 74, 0.08)',
  'style-switch-thumb': '#FFFFFF',

  'scroll-thumb': 'rgba(22, 42, 74, 0.16)',
  'scroll-thumb-hover': 'rgba(22, 42, 74, 0.26)',
  'syntax-shiki-background': '#F2F5FA',
};

export const quietStudioDarkTokens: Record<string, string> = {
  'component-text-xs': '12px',
  'component-text-xs--line-height': '16px',
  'component-text-sm': '14px',
  'component-text-sm--line-height': '20px',
  'component-text-base': '16px',
  'component-text-base--line-height': '24px',
  'component-text-lg': '18px',
  'component-text-lg--line-height': '28px',
  'component-text-xl': '20px',
  'component-text-xl--line-height': '28px',
  'component-text-2xl': '24px',
  'component-text-2xl--line-height': '32px',
  'component-text-3xl': '30px',
  'component-text-3xl--line-height': '40px',
  'style-text-xxl': '24px',
  'style-text-xxl--line-height': '32px',
  'style-body-leading': '1.5',
  'style-font-sans': sansFont,
  'style-font-heading': headingFont,
  'style-font-mono': monoFont,
  radius: '8px',
  'semantic-radius': '8px',
  'semantic-radius-sm': '4px',
  'semantic-radius-md': '6px',
  'semantic-radius-lg': '8px',
  'semantic-radius-xl': '14px',
  'style-radius-sm': '4px',
  'style-radius-md': '6px',
  'style-radius-lg': '8px',
  'style-radius-xl': '14px',
  'style-radius-2xl': '18px',
  'style-radius-3xl': '22px',
  'style-work-chat-thumb-radius': '6px',

  // Winter Eve Hearth (深色 · 冬夜暖灯)
  'text-muted': '#8593A8',
  'semantic-background': '#121722',
  'semantic-foreground': '#EAEFF8',
  'semantic-card': '#171D2B',
  'semantic-card-foreground': '#EAEFF8',
  'semantic-popover': '#1E2536',
  'semantic-popover-foreground': '#EAEFF8',
  'semantic-primary': '#3D70E0',
  'semantic-primary-foreground': '#FFFFFF',
  'semantic-secondary': 'rgba(214, 228, 255, 0.06)',
  'semantic-secondary-foreground': '#EAEFF8',
  'semantic-muted': 'rgba(214, 228, 255, 0.05)',
  'semantic-muted-foreground': '#A1AEC2',
  'semantic-accent': 'rgba(214, 228, 255, 0.055)',
  'semantic-accent-foreground': '#EAEFF8',
  'semantic-destructive': '#F97066',
  'semantic-border': 'rgba(210, 226, 255, 0.07)',
  'semantic-input': 'rgba(210, 226, 255, 0.12)',
  'semantic-ring': 'rgba(114, 162, 248, 0.50)',
  'semantic-sidebar': '#0D1118',
  'semantic-sidebar-foreground': '#EAEFF8',
  'semantic-sidebar-primary': '#3D70E0',
  'semantic-sidebar-primary-foreground': '#FFFFFF',
  'semantic-sidebar-accent': 'rgba(214, 228, 255, 0.09)',
  'semantic-sidebar-accent-foreground': '#EAEFF8',
  'semantic-sidebar-border': 'rgba(210, 226, 255, 0.07)',
  'semantic-sidebar-ring': 'rgba(114, 162, 248, 0.50)',

  background: '#121722',
  foreground: '#EAEFF8',
  surface: '#0D1118',
  'surface-foreground': '#EAEFF8',
  'surface-raised': '#171D2B',
  'surface-tertiary': '#121722',
  'surface-overlay': '#1E2536',
  accent: 'rgba(214, 228, 255, 0.055)',
  'accent-foreground': '#EAEFF8',
  'chat-user': 'rgba(214, 228, 255, 0.07)',
  'chat-user-foreground': '#EAEFF8',
  'chat-bot': 'transparent',
  'chat-bot-foreground': '#EAEFF8',
  'text-primary': '#EAEFF8',
  'text-muted-foreground': '#A1AEC2',
  border: 'rgba(210, 226, 255, 0.07)',
  'border-subtle': 'rgba(210, 226, 255, 0.07)',
  'input-border': 'rgba(210, 226, 255, 0.12)',
  primary: '#3D70E0',
  'primary-foreground': '#FFFFFF',
  'primary-hover': '#4E7EE6',
  'primary-strong': '#3D70E0',
  'primary-muted': 'rgba(61, 112, 224, 0.18)',
  'switch-thumb-foreground': '#EAEFF8',
  'switch-track-checked': '#EAEFF8',
  'switch-track-checked-hover': '#FFFFFF',
  destructive: '#F97066',
  'destructive-foreground': '#171D2B',
  'style-destructive-confirm': '#F97066',
  success: '#47CD89',
  warning: '#EAB06D',
  ring: 'rgba(114, 162, 248, 0.50)',

  // Specular frosted top edge + deep winter-night elevation.
  'style-shadow-xs': 'inset 0 1px 0 rgba(220, 236, 255, 0.08), 0 1px 2px rgba(0, 0, 0, 0.30)',
  'style-shadow-sm':
    'inset 0 1px 0 rgba(220, 236, 255, 0.10), 0 10px 28px -10px rgba(0, 0, 0, 0.60)',
  'style-shadow-md':
    'inset 0 1px 0 rgba(220, 236, 255, 0.14), 0 16px 40px -10px rgba(0, 0, 0, 0.72)',
  'style-shadow-lg':
    'inset 0 1px 0 rgba(220, 236, 255, 0.10), 0 18px 50px -12px rgba(0, 0, 0, 0.72)',
  'style-shadow-xl':
    'inset 0 1px 0 rgba(220, 236, 255, 0.10), 0 18px 50px -12px rgba(0, 0, 0, 0.72)',
  'style-shadow-2xl':
    'inset 0 1px 0 rgba(220, 236, 255, 0.10), 0 18px 50px -12px rgba(0, 0, 0, 0.72)',
  'style-shadow-subtle': 'inset 0 1px 0 rgba(220, 236, 255, 0.06)',
  'style-shadow-card': 'inset 0 1px 0 rgba(220, 236, 255, 0.08)',
  'style-shadow-elevated':
    'inset 0 1px 0 rgba(220, 236, 255, 0.12), 0 16px 40px -10px rgba(0, 0, 0, 0.72)',
  'style-shadow-modal':
    'inset 0 1px 0 rgba(220, 236, 255, 0.10), 0 18px 50px -12px rgba(0, 0, 0, 0.72)',
  'style-shadow-popover':
    'inset 0 1px 0 rgba(220, 236, 255, 0.10), 0 18px 50px -12px rgba(0, 0, 0, 0.72)',
  'style-shadow-glow-accent': 'none',
  'style-shadow-inset': 'none',
  'style-ease-smooth': 'cubic-bezier(0.22, 1, 0.36, 1)',

  'state-input-solid': '#171D2B',
  'state-input-hover': 'rgba(214, 228, 255, 0.055)',
  'state-input-border': 'rgba(210, 226, 255, 0.12)',
  'state-input-field': 'transparent',
  'state-muted-hover': 'rgba(214, 228, 255, 0.055)',
  'state-login-hover-tint': 'rgba(214, 228, 255, 0.055)',
  'state-session-tint': 'rgba(214, 228, 255, 0.04)',
  'state-page-pill-bg': 'rgba(214, 228, 255, 0.04)',
  'state-page-pill-hover': 'rgba(214, 228, 255, 0.08)',
  'state-muted-tab-text': '#A1AEC2',
  'state-tab-selected-border': 'rgba(210, 226, 255, 0.12)',
  'state-input-tint-percent': '30%',
  'state-input-disabled-tint-percent': '50%',
  'state-destructive-tint-percent': '14%',
  'state-destructive-border': '#F97066',
  'state-destructive-focus-ring': '28%',
  'state-destructive-hover-tint-percent': '20%',
  'state-primary-border-tint-percent': '32%',
  'state-primary-fill-tint-percent': '12%',

  'style-work-chat-thumb': '#171D2B',
  'style-work-chat-track': 'rgba(214, 228, 255, 0.08)',
  'style-switch-thumb': '#121722',

  'scroll-thumb': 'rgba(214, 228, 255, 0.16)',
  'scroll-thumb-hover': 'rgba(214, 228, 255, 0.26)',
  'syntax-shiki-background': '#0D1118',
};

export function quietStudioAppearances(): Partial<ComponentAppearances> {
  return {
    'shell-main-panel': recipe({
      base: {
        'border-radius': 'var(--zy-style-radius-xl)',
        'background-color': 'var(--zy-background)',
        'border-width': '1px',
        'border-style': 'solid',
        'border-color': 'var(--zy-border)',
        'box-shadow': 'var(--zy-style-shadow-xs)',
      },
    }),
    'shell-brand': recipe({
      base: {
        height: '2rem',
        gap: '0.5rem',
        color: 'var(--zy-text-primary)',
        'font-size': 'var(--zy-component-text-base)',
        'font-weight': 'var(--zy-component-font-weight-semibold)',
      },
    }),
    'shell-brand-mark': recipe({ base: { height: '1.25rem' } }),
    'shell-kbd': recipe({
      base: {
        height: '1.125rem',
        'padding-inline': '0.375rem',
        'border-radius': 'var(--zy-style-radius-md)',
        'font-size': 'var(--zy-component-text-xs)',
        'line-height': '1.125rem',
        color: 'var(--zy-text-muted)',
        opacity: '0.68',
        'box-shadow': 'inset 0 0 0 1px var(--zy-border)',
        'transition-property': 'opacity, color',
        'transition-duration': '150ms',
        'transition-timing-function': 'cubic-bezier(0.22, 1, 0.36, 1)',
      },
      parentHover: { opacity: '1' },
      parentFocus: { opacity: '1' },
    }),
    'shell-sidebar-time': recipe({
      base: {
        opacity: '0',
        'font-variant-numeric': 'tabular-nums',
        'transition-property': 'opacity',
        'transition-duration': '150ms',
        'transition-timing-function': 'cubic-bezier(0.22, 1, 0.36, 1)',
      },
      parentHover: { opacity: '1' },
      parentFocus: { opacity: '1' },
    }),
    'shell-account-avatar': recipe({
      base: {
        height: '1.75rem',
        width: '1.75rem',
        'border-radius': '9999px',
        'background-color': 'var(--sidebar-accent)',
        color: 'var(--zy-text-muted)',
      },
    }),
    'shell-account-name': recipe({
      base: {
        'font-size': 'var(--zy-component-text-sm)',
        'line-height': '1.125rem',
        'font-weight': 'var(--zy-component-font-weight-medium)',
        color: 'var(--zy-text-primary)',
      },
    }),
    'shell-account-hint': recipe({
      base: {
        'font-size': 'var(--zy-component-text-xs)',
        'line-height': 'var(--zy-component-text-xs--line-height)',
        color: 'var(--zy-text-muted)',
      },
    }),
    'shell-status-dot': recipe({
      base: {
        height: '0.375rem',
        width: '0.375rem',
        'border-radius': '9999px',
        'background-color': 'var(--zy-success)',
      },
    }),
    'shell-status-dot-warning': recipe({
      base: {
        height: '0.375rem',
        width: '0.375rem',
        'border-radius': '9999px',
        'background-color': 'var(--zy-warning)',
      },
    }),
    'welcome-screen': recipe({
      base: {
        'background-color': 'var(--background)',
        'background-image':
          'radial-gradient(68% 42% at 50% 0%, color-mix(in oklab, var(--zy-primary) 12%, transparent) 0%, color-mix(in oklab, var(--zy-primary) 3%, transparent) 55%, transparent 100%), radial-gradient(36% 28% at 50% 42%, color-mix(in oklab, var(--zy-warning) 7%, transparent) 0%, transparent 100%)',
        color: 'var(--foreground)',
        'transition-property': 'opacity',
        'transition-duration': '360ms',
      },
      exiting: { opacity: '0' },
    }),
    'welcome-title': recipe({
      base: {
        'font-family': 'var(--zy-style-font-heading)',
        'font-size': 'var(--zy-component-text-2xl)',
        'line-height': 'var(--zy-component-text-2xl--line-height)',
        'font-weight': 'var(--zy-component-font-weight-medium)',
        'letter-spacing': '-0.015em',
        color: 'var(--zy-text-primary)',
      },
    }),
    'home-greeting': recipe({
      base: {
        'font-family': 'var(--zy-style-font-heading)',
        'font-size': 'var(--zy-component-text-3xl)',
        'line-height': 'var(--zy-component-text-3xl--line-height)',
        'font-weight': 'var(--zy-component-font-weight-medium)',
        'letter-spacing': '-0.015em',
        color: 'var(--zy-text-primary)',
      },
    }),
    'home-atmosphere': recipe({
      base: {
        'background-image':
          'radial-gradient(68% 42% at 50% 0%, color-mix(in oklab, var(--zy-primary) 14%, transparent) 0%, color-mix(in oklab, var(--zy-primary) 4%, transparent) 55%, transparent 100%), radial-gradient(36% 28% at 50% 42%, color-mix(in oklab, var(--zy-warning) 9%, transparent) 0%, transparent 100%)',
        'transition-property': 'opacity',
        'transition-duration': '400ms',
        'transition-timing-function': 'cubic-bezier(0.22, 1, 0.36, 1)',
      },
    }),
    'home-snow-toggle': recipe({
      base: {
        height: '1.875rem',
        'padding-inline': '0.75rem',
        gap: '0.375rem',
        'border-radius': '9999px',
        'border-width': '1px',
        'border-style': 'solid',
        'border-color': 'var(--zy-border)',
        'background-color': 'color-mix(in oklab, var(--card) 92%, transparent)',
        color: 'var(--zy-text-secondary)',
        'font-size': 'var(--zy-component-text-xs)',
        'font-weight': 'var(--zy-component-font-weight-medium)',
        'box-shadow': 'var(--zy-style-shadow-sm)',
        ...transition,
      },
      hover: {
        'background-color': 'var(--card)',
        'border-color': 'var(--zy-input-border)',
        color: 'var(--zy-text-primary)',
        'box-shadow': 'var(--zy-style-shadow-md)',
      },
      focus: focusRing,
      pressed: { translate: '0 1px' },
    }),
    'home-season-note': recipe({
      base: {
        height: '1.5rem',
        'padding-inline': '0.375rem',
        gap: '0.5rem',
        'border-radius': 'var(--zy-style-radius-md)',
        'border-width': '0px',
        'border-color': 'transparent',
        'background-color': 'transparent',
        color: 'var(--zy-text-muted)',
        'font-size': 'var(--zy-component-text-xs)',
        'letter-spacing': '0.03em',
        'box-shadow': 'none',
        ...transition,
      },
      hover: {
        'background-color': 'transparent',
        color: 'var(--zy-text-primary)',
      },
      focus: focusRing,
    }),

    'shell-sidebar': recipe({
      base: {
        'background-color': 'var(--sidebar)',
        color: 'var(--zy-text-primary)',
        'border-right-width': '0px',
        'border-style': 'solid',
        'border-color': 'transparent',
      },
    }),
    'shell-sidebar-header': recipe({
      base: {
        height: '2rem',
        'padding-inline': '0.25rem',
        'padding-inline-start': '0.625rem',
        'border-bottom-width': '0px',
        'border-style': 'solid',
        'border-color': 'transparent',
      },
    }),
    'shell-sidebar-logo': recipe({ base: { height: '1.25rem' } }),
    'shell-sidebar-section': recipe({
      base: {
        height: '1.75rem',
        'padding-inline': '0.625rem',
        'font-size': 'var(--zy-component-text-xs)',
        'font-weight': 'var(--zy-component-font-weight-medium)',
        'letter-spacing': '0.03em',
        color: 'var(--zy-text-muted)',
        'background-color': 'var(--sidebar)',
      },
    }),
    'shell-sidebar-scroll': recipe({
      base: { 'padding-inline': '0.5rem', 'padding-bottom': '0.5rem' },
    }),
    'shell-sidebar-footer': recipe({
      base: {
        'padding-inline': '0.25rem',
        'padding-block': '0.5rem',
        'border-top-width': '1px',
        'border-style': 'solid',
        'border-color': 'var(--zy-border)',
      },
    }),
    'shell-sidebar-nav': recipe({
      base: {
        ...transition,
        height: '2rem',
        gap: '0.625rem',
        'padding-inline': '0.625rem',
        'font-size': 'var(--zy-component-text-sm)',
        'font-weight': 'var(--zy-component-font-weight-normal)',
        'border-radius': 'var(--zy-style-radius-lg)',
        'border-width': '0px',
        'box-shadow': 'none',
        'background-color': 'transparent',
        color: 'var(--zy-text-secondary)',
      },
      hover: { 'background-color': 'var(--accent)', color: 'var(--zy-text-primary)' },
      pressed: { 'background-color': 'var(--sidebar-accent)', translate: '0px 1px' },
      focus: focusRing,
      disabled: { opacity: '0.5' },
    }),
    'shell-sidebar-nav-selected': recipe({
      base: {
        'background-color': 'color-mix(in oklab, var(--card) 74%, transparent)',
        color: 'var(--zy-text-primary)',
        'font-weight': 'var(--zy-component-font-weight-medium)',
        'box-shadow': 'inset 0 0 0 1px var(--zy-border), var(--zy-style-shadow-xs)',
      },
      hover: {
        'background-color': 'color-mix(in oklab, var(--card) 86%, transparent)',
        color: 'var(--zy-text-primary)',
      },
      selected: {
        'background-color': 'color-mix(in oklab, var(--card) 74%, transparent)',
        color: 'var(--zy-text-primary)',
        'font-weight': 'var(--zy-component-font-weight-medium)',
        'box-shadow': 'inset 0 0 0 1px var(--zy-border), var(--zy-style-shadow-xs)',
      },
      pressed: { 'background-color': 'color-mix(in oklab, var(--card) 86%, transparent)' },
    }),
    ...sidebarTaskAppearances(),
    'shell-sidebar-caption': recipe({
      base: {
        'font-size': 'var(--zy-component-text-xs)',
        'font-weight': 'var(--zy-component-font-weight-normal)',
        color: 'var(--zy-text-muted)',
      },
    }),
    'shell-sidebar-workspace': recipe({
      base: {
        ...transition,
        height: '2rem',
        'background-color': 'transparent',
        color: 'var(--zy-text-primary)',
        'border-radius': 'var(--zy-style-radius-lg)',
        'box-shadow': 'none',
        'font-size': 'var(--zy-component-text-sm)',
        'font-weight': 'var(--zy-component-font-weight-normal)',
      },
      hover: { 'background-color': 'var(--accent)', color: 'var(--zy-text-primary)' },
      selected: {
        'background-color': 'color-mix(in oklab, var(--card) 74%, transparent)',
        color: 'var(--zy-text-primary)',
        'font-weight': 'var(--zy-component-font-weight-medium)',
        'box-shadow': 'inset 0 0 0 1px var(--zy-border), var(--zy-style-shadow-xs)',
      },
    }),
    'shell-sidebar-workspace-main': recipe({
      base: {
        ...transition,
        height: '2rem',
        'padding-inline': '0.625rem',
        gap: '0.5rem',
        color: 'inherit',
        'font-weight': 'inherit',
        'text-align': 'left',
        'border-width': '0px',
        'background-color': 'transparent',
        'box-shadow': 'none',
      },
      hover: { 'background-color': 'transparent' },
      expanded: { 'background-color': 'transparent', color: 'inherit' },
      pressed: { translate: '0px 1px' },
      focus: focusRing,
    }),
    'shell-sidebar-action': recipe({
      base: {
        ...transition,
        opacity: '0',
        color: 'var(--zy-text-muted)',
        'border-width': '0px',
        'box-shadow': 'none',
      },
      parentHover: { opacity: '1' },
      parentFocus: { opacity: '1' },
      hover: { color: 'var(--zy-text-primary)', 'background-color': 'var(--accent)' },
      focus: { ...focusRing, opacity: '1' },
      expanded: { opacity: '1', 'background-color': 'var(--sidebar-accent)' },
    }),
    'shell-mode': recipe({
      base: {
        height: '2rem',
        width: '100%',
        'border-width': '0px',
        'border-radius': 'var(--zy-style-radius-lg)',
        'background-color': 'var(--sidebar-accent)',
        'box-shadow': 'none',
      },
      checked: { 'background-color': 'var(--sidebar-accent)' },
      focus: focusRing,
    }),
    'shell-mode-thumb': recipe({
      base: {
        height: '1.75rem',
        width: 'calc(50% - 4px)',
        'border-radius': 'var(--zy-style-radius-md)',
        'background-color': 'var(--card)',
        'box-shadow':
          '0 0 0 1px color-mix(in oklab, var(--zy-primary) 12%, var(--zy-border)), var(--zy-style-shadow-xs)',
        'transition-property': 'translate',
        'transition-duration': '200ms',
        'transition-timing-function': 'cubic-bezier(0.22, 1, 0.36, 1)',
      },
    }),
    'shell-mode-label': recipe({
      base: {
        'font-size': 'var(--zy-component-text-sm)',
        'font-weight': 'var(--zy-component-font-weight-normal)',
        color: 'var(--zy-text-secondary)',
      },
    }),
    'shell-mode-label-selected': recipe({
      base: {
        'font-weight': 'var(--zy-component-font-weight-medium)',
        color: 'var(--zy-text-primary)',
      },
    }),

    heading: recipe({ base: { 'font-family': 'var(--zy-style-font-heading)' } }),

    // Empty states: short 18px title, 14px explanation, one CTA. No oversized
    // icon tile, no dashed card around the whole block.
    'empty-title': recipe({
      base: {
        'font-size': 'var(--zy-component-text-lg)',
        'line-height': 'var(--zy-component-text-lg--line-height)',
        'font-weight': 'var(--zy-component-font-weight-semibold)',
        color: 'var(--zy-text-primary)',
      },
    }),
    'empty-description': recipe({
      base: {
        'font-size': 'var(--zy-component-text-sm)',
        'line-height': 'var(--zy-component-text-sm--line-height)',
        color: 'var(--zy-text-muted)',
      },
    }),
    'empty-media-icon': recipe({
      base: {
        width: '2rem',
        height: '2rem',
        'border-radius': 'var(--zy-style-radius-lg)',
        'background-color': 'transparent',
        color: 'var(--zy-text-muted)',
      },
    }),
    'scene-model-empty': recipe({
      base: {
        'border-width': '0px',
        'border-style': 'solid',
        'border-color': 'transparent',
        'background-color': 'transparent',
        padding: '1.5rem',
      },
    }),
    'scene-model-empty-title': recipe({
      base: {
        'font-size': 'var(--zy-component-text-lg)',
        'line-height': 'var(--zy-component-text-lg--line-height)',
        'font-weight': 'var(--zy-component-font-weight-semibold)',
        color: 'var(--zy-text-primary)',
      },
    }),

    // Page tabs: the shared underline is the only selected affordance.
    'tabs-line-trigger': recipe({
      base: { 'background-color': 'transparent' },
      selected: {
        'background-color': 'transparent',
        'border-color': 'transparent',
        'box-shadow': 'none',
        color: 'var(--zy-text-primary)',
      },
    }),

    button: recipe({
      base: {
        'border-radius': 'var(--zy-style-radius-lg)',
        'border-style': 'solid',
        'border-width': '0px',
        'border-color': 'transparent',
        'font-size': 'var(--zy-component-text-sm)',
        'font-weight': 'var(--zy-component-font-weight-medium)',
        'outline-style': 'none',
        ...transition,
      },
      focus: focusRing,
      pressed: { translate: '0 1px' },
      disabled: { opacity: '0.5' },
      invalid: {
        'border-color': 'var(--zy-destructive)',
        'box-shadow': '0 0 0 2px color-mix(in oklab, var(--zy-destructive) 20%, transparent)',
      },
    }),
    'button-default': recipe({
      base: {
        'background-color': 'var(--zy-primary)',
        color: 'var(--primary-foreground)',
        'border-width': '0px',
      },
      hover: { 'background-color': 'var(--zy-primary-hover)' },
      disabled: {
        'background-color': 'var(--sidebar-accent)',
        color: 'var(--zy-text-muted)',
        opacity: '1',
      },
    }),
    'button-secondary': recipe({
      base: {
        'background-color': 'var(--card)',
        color: 'var(--zy-text-primary)',
        'border-width': '1px',
        'border-style': 'solid',
        'border-color': 'color-mix(in oklab, var(--zy-primary) 12%, var(--zy-border))',
        'border-top-color': 'color-mix(in oklab, var(--zy-primary) 24%, var(--zy-border))',
        'box-shadow': 'var(--zy-style-shadow-xs)',
        'font-weight': 'var(--zy-component-font-weight-medium)',
      },
      hover: {
        'background-color': 'var(--card)',
        'border-color': 'color-mix(in oklab, var(--zy-primary) 28%, var(--zy-input-border))',
        'box-shadow': 'var(--zy-style-shadow-sm)',
        color: 'var(--zy-text-primary)',
      },
      pressed: { translate: '0 1px' },
    }),
    'button-outline': recipe({
      base: {
        'border-width': '1px',
        'border-style': 'solid',
        'border-color': 'var(--zy-input-border)',
        'background-color': 'var(--card)',
        color: 'var(--zy-text-primary)',
        'box-shadow': 'var(--zy-style-shadow-xs)',
      },
      hover: {
        'background-color': 'var(--accent)',
        'border-color': 'var(--zy-input-border)',
        color: 'var(--zy-text-primary)',
      },
      expanded: {
        'background-color': 'var(--accent)',
        'border-color': 'var(--zy-input-border)',
        color: 'var(--zy-text-primary)',
      },
    }),
    'button-ghost': recipe({
      hover: { 'background-color': 'var(--accent)', color: 'var(--zy-text-primary)' },
      expanded: { 'background-color': 'var(--accent)', color: 'var(--zy-text-primary)' },
    }),
    'button-destructive': recipe({
      base: {
        'background-color': 'var(--zy-destructive)',
        color: 'var(--zy-destructive-foreground)',
        'border-width': '0px',
      },
      hover: {
        'background-color': 'color-mix(in oklab, var(--zy-destructive) 88%, black)',
        color: 'var(--zy-destructive-foreground)',
      },
      focus: focusRing,
      disabled: {
        'background-color': 'var(--sidebar-accent)',
        color: 'var(--zy-text-muted)',
        opacity: '1',
      },
    }),
    'button-appearance': recipe({
      base: {
        'border-color': 'var(--zy-border)',
        'background-color': 'var(--card)',
        color: 'var(--zy-text-primary)',
        'box-shadow': 'var(--zy-style-shadow-xs)',
      },
      hover: {
        'border-color': 'var(--zy-input-border)',
        'background-color': 'var(--card)',
        color: 'var(--zy-text-primary)',
      },
      selected: {
        'border-color': 'var(--zy-text-primary)',
        'background-color': 'var(--card)',
        color: 'var(--zy-text-primary)',
        'box-shadow': 'var(--zy-style-shadow-xs)',
      },
    }),
    'button-navigation': recipe({
      base: {
        ...transition,
        color: 'var(--zy-text-secondary)',
        'font-weight': 'var(--zy-component-font-weight-normal)',
      },
      hover: { 'background-color': 'var(--accent)', color: 'var(--zy-text-primary)' },
      selected: {
        'background-color': 'color-mix(in oklab, var(--card) 74%, transparent)',
        color: 'var(--zy-text-primary)',
        'font-weight': 'var(--zy-component-font-weight-medium)',
        'box-shadow': 'inset 0 0 0 1px var(--zy-border), var(--zy-style-shadow-xs)',
      },
    }),
    'button-size-default': recipe({
      base: { height: '2rem', gap: '0.5rem', 'padding-inline': '0.875rem' },
    }),
    'button-size-sm': recipe({
      base: { height: '1.75rem', gap: '0.375rem', 'padding-inline': '0.625rem' },
    }),
    'button-size-lg': recipe({
      base: { height: '2.25rem', gap: '0.5rem', 'padding-inline': '1rem' },
    }),
    'button-size-navigation': recipe({
      base: { height: '2rem', gap: '0.625rem', 'padding-inline': '0.625rem' },
    }),
    'button-size-icon': recipe({ base: { height: '2rem', width: '2rem' } }),
    'button-size-icon-sm': recipe({ base: { height: '1.75rem', width: '1.75rem' } }),
    'button-size-icon-xs': recipe({ base: { height: '1.5rem', width: '1.5rem' } }),
    'page-login-button-button-1': recipe({
      base: {
        height: '2.75rem',
        gap: '0.75rem',
        'border-radius': 'var(--zy-style-radius-lg)',
        'padding-inline': '0.25rem',
        'font-size': 'var(--zy-component-text-sm)',
        'font-weight': 'var(--zy-component-font-weight-normal)',
        color: 'var(--zy-text-primary)',
        ...transition,
      },
      hover: { 'background-color': 'var(--accent)' },
      focus: focusRing,
    }),
    'action-window': recipe({
      base: {
        height: '1.75rem',
        width: '2.25rem',
        'border-radius': 'var(--zy-style-radius-md)',
        color: 'var(--zy-text-muted)',
      },
      hover: { color: 'var(--zy-text-primary)', 'background-color': 'var(--accent)' },
    }),
    'page-window-title-bar-button-1': recipe({
      base: {
        height: '1.75rem',
        width: '2.25rem',
        'border-radius': 'var(--zy-style-radius-md)',
        color: 'var(--zy-text-muted)',
      },
      hover: {
        'background-color': 'var(--zy-destructive)',
        color: 'var(--zy-destructive-foreground)',
      },
    }),

    'home-caption': recipe({
      base: {
        'font-size': 'var(--zy-component-text-sm)',
        'line-height': 'var(--zy-component-text-sm--line-height)',
        color: 'var(--zy-text-secondary)',
      },
    }),
    'home-sticky': recipe({
      base: {
        'background-color': 'var(--background)',
        'padding-bottom': '0.5rem',
        'box-shadow': '0 1px 0 color-mix(in oklab, var(--foreground) 6%, transparent)',
      },
    }),
    'home-prompt-editor': recipe({
      base: {
        'font-size': 'var(--zy-component-text-base)',
        'line-height': 'var(--zy-component-text-base--line-height)',
        'min-height': '3rem',
      },
    }),
    'home-status': recipe({
      base: {
        'font-size': 'var(--zy-component-text-xs)',
        color: 'var(--zy-text-muted)',
        'transition-property': 'opacity',
        'transition-duration': '150ms',
        'transition-timing-function': 'cubic-bezier(0.22, 1, 0.36, 1)',
      },
    }),
    'home-status-icon': recipe({
      base: { width: '0.75rem', height: '0.75rem', color: 'var(--zy-text-muted)' },
    }),

    'composer-surface': recipe({
      base: {
        padding: '3px',
        'border-radius': 'calc(var(--zy-style-radius-3xl) + 3px)',
        'background-color': 'color-mix(in oklab, var(--zy-primary) 3.5%, var(--zy-background))',
        'border-width': '1px',
        'border-style': 'solid',
        'border-color': 'color-mix(in oklab, var(--zy-primary) 13%, var(--zy-border))',
        'box-shadow':
          'inset 0 1px 0 color-mix(in oklab, var(--zy-background) 70%, transparent), var(--zy-style-shadow-sm)',
        'transition-property': 'box-shadow, border-color, background-color',
        'transition-duration': '220ms',
        'transition-timing-function': 'cubic-bezier(0.22, 1, 0.36, 1)',
      },
      composerFocus: {
        'background-color': 'color-mix(in oklab, var(--zy-primary) 5%, var(--zy-background))',
        'border-color': 'color-mix(in oklab, var(--zy-primary) 32%, var(--zy-border))',
        'box-shadow':
          'var(--zy-style-shadow-md), 0 0 0 2px color-mix(in oklab, var(--zy-primary) 12%, transparent)',
      },
    }),
    'composer-input-surface': recipe({
      base: {
        'border-radius': 'var(--zy-style-radius-3xl)',
        'background-color': 'var(--card)',
        'border-width': '1px',
        'border-style': 'solid',
        'border-color': 'color-mix(in oklab, var(--zy-input-border) 82%, var(--zy-primary) 18%)',
        'border-top-color': 'color-mix(in oklab, var(--zy-primary) 42%, var(--zy-input-border))',
        'box-shadow':
          'inset 0 1px 0 color-mix(in oklab, var(--zy-background) 80%, var(--zy-primary) 20%)',
      },
      groupFocus: {
        'border-color': 'color-mix(in oklab, var(--zy-input-border) 62%, var(--zy-primary) 38%)',
        'border-top-color': 'color-mix(in oklab, var(--zy-primary) 56%, var(--zy-input-border))',
        'box-shadow':
          'inset 0 1px 0 color-mix(in oklab, var(--zy-background) 70%, var(--zy-primary) 30%)',
      },
      composerFocus: {
        'border-color': 'color-mix(in oklab, var(--zy-input-border) 62%, var(--zy-primary) 38%)',
        'border-top-color': 'color-mix(in oklab, var(--zy-primary) 56%, var(--zy-input-border))',
        'box-shadow':
          'inset 0 1px 0 color-mix(in oklab, var(--zy-background) 70%, var(--zy-primary) 30%)',
      },
    }),
    'input-submit': recipe({
      base: {
        'border-radius': '9999px',
        height: '2rem',
        width: '2rem',
        'background-color': 'var(--zy-primary)',
        color: 'var(--zy-primary-foreground)',
        'transition-property': 'background-color, color, translate',
        'transition-duration': '150ms',
        'transition-timing-function': 'cubic-bezier(0.22, 1, 0.36, 1)',
      },
      hover: { 'background-color': 'var(--zy-primary-hover)' },
      pressed: { translate: '0 1px' },
      disabled: {
        'background-color': 'var(--sidebar-accent)',
        color: 'var(--zy-text-muted)',
        opacity: '1',
      },
      focus: focusRing,
    }),
    'page-quick-action-bar-button-1': recipe({
      base: {
        gap: '0.4375rem',
        'padding-inline': '0.9375rem',
        'padding-block': '0px',
        height: '2.125rem',
        'border-radius': '9999px',
        'border-width': '1px',
        'border-style': 'solid',
        'font-size': 'var(--zy-component-text-sm)',
        'font-weight': 'var(--zy-component-font-weight-normal)',
        'transition-property': 'color, background-color, border-color, box-shadow',
        'transition-duration': '150ms',
        'transition-timing-function': 'cubic-bezier(0.22, 1, 0.36, 1)',
        'background-color': 'var(--zy-state-page-pill-bg)',
        'border-color': 'var(--zy-border)',
        'box-shadow': 'var(--zy-style-shadow-xs)',
        color: 'var(--zy-text-secondary)',
      },
      hover: {
        'background-color': 'var(--zy-state-page-pill-hover)',
        'border-color': 'color-mix(in oklab, var(--zy-primary) 26%, var(--zy-input-border))',
        'box-shadow': 'var(--zy-style-shadow-sm)',
        color: 'var(--zy-text-primary)',
      },
    }),
  };
}
