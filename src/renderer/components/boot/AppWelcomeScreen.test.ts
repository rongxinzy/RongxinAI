// @vitest-environment jsdom
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { createElement } from 'react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { AppWelcomeScreen, WELCOME_EXIT_DURATION_MS } from './AppWelcomeScreen';

vi.mock('../../services/i18n', () => ({
  i18nService: { t: (key: string) => key, getLanguage: () => 'zh' },
}));

let media: MediaQueryList;
beforeEach(() => {
  vi.useFakeTimers();
  const target = new EventTarget();
  media = Object.assign(target, { matches: false }) as MediaQueryList;
  vi.stubGlobal('matchMedia', () => media);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

test('shows the brand and starts fading as soon as the workbench is ready', () => {
  const complete = vi.fn();
  const screen = render(
    createElement(AppWelcomeScreen, { exiting: false, onExitComplete: complete }),
  );
  expect(screen.getByRole('heading').textContent).toBe('秦曜政务智能体');
  expect(screen.getByText('welcomeInstituteName')).toBeTruthy();
  expect(screen.container.querySelector('img')?.getAttribute('alt')).toBe('');
  expect(screen.getByRole('status').textContent).toBe('welcomePreparing');
  screen.rerender(createElement(AppWelcomeScreen, { exiting: true, onExitComplete: complete }));
  expect(screen.getByRole('status').textContent).toBe('welcomeReady');
  expect(screen.getByTestId('app-welcome').hasAttribute('data-ending-style')).toBe(true);
  act(() => vi.advanceTimersByTime(WELCOME_EXIT_DURATION_MS - 1));
  expect(complete).not.toHaveBeenCalled();
  act(() => vi.advanceTimersByTime(1));
  expect(complete).toHaveBeenCalledOnce();
});

test('image loading failure cannot hold initialization or repeat the exit callback', () => {
  const first = vi.fn();
  const latest = vi.fn();
  const screen = render(createElement(AppWelcomeScreen, { exiting: true, onExitComplete: first }));
  fireEvent.error(screen.getByAltText(''));
  expect(screen.queryByAltText('')).toBeNull();
  screen.rerender(createElement(AppWelcomeScreen, { exiting: true, onExitComplete: latest }));
  act(() => vi.advanceTimersByTime(WELCOME_EXIT_DURATION_MS));
  expect(first).not.toHaveBeenCalled();
  expect(latest).toHaveBeenCalledOnce();
  screen.rerender(createElement(AppWelcomeScreen, { exiting: false, onExitComplete: latest }));
  screen.rerender(createElement(AppWelcomeScreen, { exiting: true, onExitComplete: latest }));
  act(() => vi.advanceTimersByTime(WELCOME_EXIT_DURATION_MS));
  expect(latest).toHaveBeenCalledOnce();
});

test('a bootstrap failure shows the startup error status before exiting', () => {
  const complete = vi.fn();
  const screen = render(
    createElement(AppWelcomeScreen, {
      exiting: true,
      failed: true,
      onExitComplete: complete,
    }),
  );
  expect(screen.getByRole('status').textContent).toBe('welcomeFailed');
  act(() => vi.advanceTimersByTime(WELCOME_EXIT_DURATION_MS));
  expect(complete).toHaveBeenCalledOnce();
});

test('reduced motion can end a pending transition immediately and unmount cancels work', () => {
  const complete = vi.fn();
  const screen = render(
    createElement(AppWelcomeScreen, { exiting: true, onExitComplete: complete }),
  );
  act(() => {
    Object.assign(media, { matches: true });
    media.dispatchEvent(new Event('change'));
  });
  act(() => vi.advanceTimersByTime(0));
  expect(complete).toHaveBeenCalledOnce();
  screen.unmount();
  const cancelled = vi.fn();
  const second = render(
    createElement(AppWelcomeScreen, { exiting: true, onExitComplete: cancelled }),
  );
  second.unmount();
  act(() => vi.runAllTimers());
  expect(cancelled).not.toHaveBeenCalled();
});
