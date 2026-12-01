// @vitest-environment jsdom
import { fireEvent, render, screen } from '@testing-library/react';
import { createElement } from 'react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import { CoworkArtifactSource } from '../../../shared/cowork/artifacts';
import type { RootState } from '../../store';
import {
  ArtifactLayoutMode,
  ArtifactPanelView,
  setActiveTab,
} from '../../store/slices/artifactSlice';
import { ArtifactRole, type Artifact } from '../../types/artifact';
import ArtifactPanel from './ArtifactPanel';

const mocks = vi.hoisted(() => ({
  dispatch: vi.fn(),
  toast: vi.fn(),
  state: { current: undefined as unknown as RootState },
}));

vi.mock('react-redux', () => ({
  useDispatch: () => mocks.dispatch,
  useSelector: (selector: (state: RootState) => unknown) => selector(mocks.state.current),
}));
vi.mock('@/services/toastNotification', () => ({ showAppToast: mocks.toast }));
vi.mock('@/services/i18n', () => ({ i18nService: { t: (key: string) => key } }));
vi.mock('./ArtifactRenderer', () => ({
  default: ({ artifact }: { artifact: Artifact }) =>
    createElement('div', { 'data-testid': 'artifact-renderer' }, `rendered:${artifact.title}`),
}));
vi.mock('./ArtifactSourcePreview', () => ({
  ArtifactSourcePreview: ({ artifact }: { artifact: Artifact }) =>
    createElement('pre', { 'data-testid': 'artifact-source' }, artifact.content),
}));
vi.mock('./useArtifactPreviewContent', () => ({
  useArtifactPreviewContent: () => ({
    loadingArtifactId: null,
    artifactLoadError: null,
    imageRevision: 0,
    handleRefresh: vi.fn(),
  }),
}));

const htmlArtifact: Artifact = {
  id: 'art-html',
  messageId: 'msg-1',
  sessionId: 'session-1',
  type: 'html',
  title: 'Q3-sales-report.html',
  fileName: 'Q3-sales-report.html',
  content: '<h1>Q3 Report</h1>',
  source: CoworkArtifactSource.Tool,
  role: ArtifactRole.Deliverable,
  createdAt: 1,
};

const intermediateArtifact: Artifact = {
  id: 'art-script',
  messageId: 'msg-1',
  sessionId: 'session-1',
  type: 'code',
  title: 'analyze_q3.py',
  fileName: 'analyze_q3.py',
  content: 'print(42)',
  source: CoworkArtifactSource.Tool,
  role: ArtifactRole.Intermediate,
  createdAt: 2,
};

function createState(artifacts: Artifact[], selectedArtifactId = htmlArtifact.id): RootState {
  return {
    artifact: {
      isPanelOpen: true,
      selectedArtifactId,
      activeSessionId: 'session-1',
      activeTab: 'preview',
      panelView: ArtifactPanelView.Preview,
      layoutMode: ArtifactLayoutMode.Split,
      panelWidth: 580,
      artifactsBySession: {
        'session-1': artifacts,
      },
    },
  } as unknown as RootState;
}

beforeEach(() => {
  vi.stubGlobal('electron', {
    platform: 'darwin',
    shell: {
      showItemInFolder: vi.fn(),
      openExternal: vi.fn(),
      openPath: vi.fn(),
      openHtmlInBrowser: vi.fn(),
    },
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

test('renders Preview/Code tabs inline in the single header bar and hides intermediate filter when none exist', () => {
  mocks.state.current = createState([htmlArtifact]);
  render(
    createElement(ArtifactPanel, {
      sessionId: 'session-1',
      artifacts: [htmlArtifact],
      panelWidth: 580,
      maxPanelWidth: 760,
      onResizeFrame: vi.fn(),
      onResizeComplete: vi.fn(),
    }),
  );

  expect(screen.getByText('Q3-sales-report.html')).toBeTruthy();
  const tablist = screen.getByRole('tablist', { name: 'artifactViewMode' });
  expect(tablist).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'artifactShowIntermediate' })).toBeNull();

  // Copy action is available when artifact has text content even in preview mode
  expect(screen.getByRole('button', { name: 'artifactCopyCode' })).toBeTruthy();

  fireEvent.click(screen.getByRole('tab', { name: 'artifactCode' }));
  expect(mocks.dispatch).toHaveBeenCalledWith(setActiveTab('code'));
});

test('renders floating file list in a popover surface and places intermediate filter inside it', () => {
  const artifacts = [htmlArtifact, intermediateArtifact];
  mocks.state.current = createState(artifacts);
  render(
    createElement(ArtifactPanel, {
      sessionId: 'session-1',
      artifacts,
      panelWidth: 580,
      maxPanelWidth: 760,
      onResizeFrame: vi.fn(),
      onResizeComplete: vi.fn(),
    }),
  );

  // Intermediate filter is not in the main header before opening file list
  expect(screen.queryByRole('button', { name: 'artifactShowIntermediate' })).toBeNull();

  const fileListToggle = screen.getByRole('button', { name: 'artifactFileList' });
  expect(fileListToggle.getAttribute('aria-pressed')).toBe('false');
  fireEvent.click(fileListToggle);
  expect(fileListToggle.getAttribute('aria-pressed')).toBe('true');

  // Popover surface carries bg-popover and houses the intermediate filter toggle
  const filterBtn = screen.getByRole('button', { name: 'artifactShowIntermediate' });
  expect(filterBtn).toBeTruthy();
  const popover = filterBtn.closest('.bg-popover');
  expect(popover).not.toBeNull();
});
