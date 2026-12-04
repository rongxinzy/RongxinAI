import type { ComponentAppearances } from '../components/contract';
import { recipe } from '../components/recipe';
import { sidebarTaskAppearances } from '../components/shell-sidebar';

export { quietStudioDarkTokens, quietStudioLightTokens } from './quiet-studio-tokens';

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
        height: '2rem',
        'padding-inline': '0.875rem',
        gap: '0.4375rem',
        'border-radius': 'var(--zy-style-radius-lg)',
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
        'border-radius': 'var(--zy-style-radius-md)',
        'border-width': '0px',
        'box-shadow': 'none',
      },
      parentHover: { opacity: '1' },
      parentFocus: { opacity: '1' },
      hover: { color: 'var(--zy-text-primary)', 'background-color': 'var(--accent)' },
      focus: { ...focusRing, opacity: '1' },
      expanded: { opacity: '1', 'background-color': 'var(--sidebar-accent)' },
    }),
    'menu-content': recipe({
      base: {
        'border-radius': '12px',
        'border-width': '1px',
        'border-style': 'solid',
        'border-color': 'var(--zy-input-border)',
        'border-top-color': 'color-mix(in oklab, var(--zy-primary) 20%, var(--zy-input-border))',
        'background-color': 'var(--popover)',
        color: 'var(--popover-foreground)',
        padding: '0.25rem',
        'box-shadow': 'var(--zy-style-shadow-popover)',
        'outline-style': 'none',
      },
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
        'background-color': 'var(--zy-text-primary)',
        color: 'var(--zy-background)',
        'border-width': '1px',
        'border-style': 'solid',
        'border-color': 'color-mix(in oklab, var(--zy-text-primary) 88%, var(--zy-background))',
        'box-shadow':
          'inset 0 1px 0 color-mix(in oklab, var(--zy-background) 18%, transparent), var(--zy-style-shadow-xs)',
      },
      hover: {
        'background-color': 'color-mix(in oklab, var(--zy-text-primary) 88%, var(--zy-background))',
        'box-shadow':
          'inset 0 1px 0 color-mix(in oklab, var(--zy-background) 22%, transparent), var(--zy-style-shadow-sm)',
      },
      disabled: {
        'background-color': 'var(--sidebar-accent)',
        'border-color': 'transparent',
        'box-shadow': 'none',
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
        'border-color': 'color-mix(in oklab, var(--zy-primary) 12%, var(--zy-input-border))',
        'border-top-color': 'color-mix(in oklab, var(--zy-primary) 24%, var(--zy-input-border))',
        'background-color': 'var(--card)',
        color: 'var(--zy-text-primary)',
        'box-shadow': 'var(--zy-style-shadow-xs)',
      },
      hover: {
        'background-color': 'var(--accent)',
        'border-color': 'color-mix(in oklab, var(--zy-primary) 28%, var(--zy-input-border))',
        'box-shadow': 'var(--zy-style-shadow-sm)',
        color: 'var(--zy-text-primary)',
      },
      expanded: {
        'background-color': 'var(--accent)',
        'border-color': 'color-mix(in oklab, var(--zy-primary) 28%, var(--zy-input-border))',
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
      base: { height: '2rem', gap: '0.5rem', 'padding-inline': '1.125rem' },
    }),
    'button-size-xs': recipe({
      base: {
        height: '1.75rem',
        gap: '0.375rem',
        'padding-inline': '0.75rem',
        'border-radius': 'var(--zy-style-radius-md)',
      },
    }),
    'button-size-sm': recipe({
      base: {
        height: '1.75rem',
        gap: '0.4375rem',
        'padding-inline': '0.875rem',
        'border-radius': 'var(--zy-style-radius-md)',
      },
    }),
    'button-size-lg': recipe({
      base: { height: '2.25rem', gap: '0.5625rem', 'padding-inline': '1.25rem' },
    }),
    'button-size-navigation': recipe({
      base: { height: '2rem', gap: '0.625rem', 'padding-inline': '0.625rem' },
    }),
    'button-size-icon': recipe({ base: { height: '2rem', width: '2rem' } }),
    'button-size-icon-sm': recipe({
      base: { height: '1.75rem', width: '1.75rem', 'border-radius': 'var(--zy-style-radius-md)' },
    }),
    'button-size-icon-xs': recipe({
      base: { height: '1.5rem', width: '1.5rem', 'border-radius': 'var(--zy-style-radius-md)' },
    }),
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
        'background-color': 'var(--zy-text-primary)',
        color: 'var(--zy-background)',
        'border-width': '1px',
        'border-style': 'solid',
        'border-color': 'color-mix(in oklab, var(--zy-text-primary) 88%, var(--zy-background))',
        'box-shadow':
          'inset 0 1px 0 color-mix(in oklab, var(--zy-background) 18%, transparent), var(--zy-style-shadow-xs)',
        'transition-property': 'background-color, border-color, box-shadow, color, translate',
        'transition-duration': '150ms',
        'transition-timing-function': 'cubic-bezier(0.22, 1, 0.36, 1)',
      },
      hover: {
        'background-color': 'color-mix(in oklab, var(--zy-text-primary) 88%, var(--zy-background))',
        'box-shadow':
          'inset 0 1px 0 color-mix(in oklab, var(--zy-background) 22%, transparent), var(--zy-style-shadow-sm)',
      },
      pressed: { translate: '0 1px' },
      disabled: {
        'background-color': 'var(--sidebar-accent)',
        'border-color': 'transparent',
        'box-shadow': 'none',
        color: 'var(--zy-text-muted)',
        opacity: '1',
      },
      focus: focusRing,
    }),
    'page-quick-action-bar-button-1': recipe({
      base: {
        gap: '0.5rem',
        'padding-inline': '1.125rem',
        'padding-block': '0px',
        height: '2.25rem',
        'border-radius': '11px',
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
