import { describe, expect, test } from 'vitest';

import { ArtifactStageAction } from '../../../shared/cowork/artifacts';
import { ArtifactRole, type Artifact } from '../../types/artifact';
import {
  addArtifact,
  activateSessionArtifactView,
  applyArtifactStageEvent,
  ArtifactLayoutMode,
  ArtifactPanelView,
  closePanel,
  resetArtifactStageUserOverride,
  selectArtifact,
  selectSessionSelectedArtifact,
  selectSelectedArtifact,
  setActiveArtifactProjection,
  setActiveTab,
  setArtifactLayoutMode,
  setPanelView,
  setPanelWidth,
  togglePanel,
} from './artifactSlice';
import artifactReducer from './artifactSlice';

const makeArtifact = (overrides: Partial<Artifact> = {}): Artifact => ({
  id: 'artifact-1',
  messageId: 'message-1',
  sessionId: 'session-1',
  type: 'document',
  title: 'presentation.pptx',
  content: '',
  fileName: 'presentation.pptx',
  filePath: 'D:/workspace/presentation.pptx',
  source: 'tool',
  role: ArtifactRole.Intermediate,
  createdAt: 1,
  ...overrides,
});

describe('artifact reducer', () => {
  test('returns to the file list without clearing the selected artifact', () => {
    let state = artifactReducer(undefined, selectArtifact('artifact-1'));

    expect(state.panelView).toBe(ArtifactPanelView.Preview);

    state = artifactReducer(state, setPanelView(ArtifactPanelView.Files));

    expect(state.panelView).toBe(ArtifactPanelView.Files);
    expect(state.selectedArtifactId).toBe('artifact-1');
  });

  test('merges same-path file events into one row and keeps the newest observed content', () => {
    const sighting = makeArtifact({ content: '' });
    const refresh = makeArtifact({
      id: 'artifact-refresh',
      messageId: 'message-refresh',
      content: '<h1>observed</h1>',
    });

    const stateWithSighting = artifactReducer(
      undefined,
      addArtifact({ sessionId: 'session-1', artifact: sighting }),
    );
    const state = artifactReducer(
      stateWithSighting,
      addArtifact({ sessionId: 'session-1', artifact: refresh }),
    );

    expect(state.artifactsBySession['session-1']).toHaveLength(1);
    expect(state.artifactsBySession['session-1'][0]).toMatchObject({
      // The newest touching event moves the anchor forward…
      id: 'artifact-refresh',
      messageId: 'message-refresh',
      // …but the first sighting keeps its creation stamp.
      createdAt: 1,
      content: '<h1>observed</h1>',
    });
  });

  test('keeps state identity when the same artifact is detected more than once', () => {
    const artifact = makeArtifact({ content: '<h1>ready</h1>' });
    const state = artifactReducer(undefined, addArtifact({ sessionId: 'session-1', artifact }));
    const repeated = artifactReducer(
      state,
      addArtifact({ sessionId: 'session-1', artifact: { ...artifact } }),
    );

    expect(repeated).toBe(state);
    expect(repeated.artifactsBySession['session-1']).toBe(state.artifactsBySession['session-1']);
    expect(repeated.artifactsBySession['session-1'][0]).toBe(
      state.artifactsBySession['session-1'][0],
    );
  });

  test('keeps inline artifacts separate and idempotent without a file path', () => {
    const firstBlock = makeArtifact({
      id: 'artifact-message-1-0',
      messageId: 'message-1',
      type: 'html',
      content: '<h1>one</h1>',
      source: 'codeblock',
      filePath: undefined,
      fileName: undefined,
      title: 'HTML Page',
    });
    const secondBlock = makeArtifact({
      id: 'artifact-message-1-1',
      messageId: 'message-1',
      type: 'html',
      content: '<h1>two</h1>',
      source: 'codeblock',
      filePath: undefined,
      fileName: undefined,
      title: 'HTML Page',
    });

    let state = artifactReducer(
      undefined,
      addArtifact({ sessionId: 'session-1', artifact: firstBlock }),
    );
    state = artifactReducer(state, addArtifact({ sessionId: 'session-1', artifact: secondBlock }));
    // Re-projecting the same settled message must not churn the rows.
    const repeated = artifactReducer(
      state,
      addArtifact({ sessionId: 'session-1', artifact: { ...secondBlock } }),
    );

    expect(repeated).toBe(state);
    expect(repeated.artifactsBySession['session-1'].map(row => row.id)).toEqual([
      'artifact-message-1-0',
      'artifact-message-1-1',
    ]);
  });

  test('keeps declared metadata while merging observed file content', () => {
    const declared = makeArtifact({
      id: 'declared-artifact',
      messageId: 'declare-message',
      title: 'Explicit title',
      type: 'html',
      role: ArtifactRole.Intermediate,
      declared: true,
    });
    const observed = makeArtifact({
      id: 'write-artifact',
      messageId: 'write-message',
      title: 'presentation.pptx',
      type: 'document',
      content: '<h1>loaded</h1>',
      role: ArtifactRole.Deliverable,
      declared: false,
    });

    let state = artifactReducer(
      undefined,
      addArtifact({ sessionId: 'session-1', artifact: declared }),
    );
    state = artifactReducer(state, addArtifact({ sessionId: 'session-1', artifact: observed }));

    expect(state.artifactsBySession['session-1']).toEqual([
      expect.objectContaining({
        // The anchor moves to the newest touching event…
        id: 'write-artifact',
        messageId: 'write-message',
        // …but an undeclared file event never downgrades declared metadata.
        title: 'Explicit title',
        type: 'html',
        role: ArtifactRole.Intermediate,
        declared: true,
        content: '<h1>loaded</h1>',
      }),
    ]);
  });

  test('moves the anchor forward when a same-path sighting arrives after the declaration', () => {
    const declared = makeArtifact({
      id: 'declared-artifact',
      messageId: 'declare-message-outside-page',
      title: 'Explicit title',
      role: ArtifactRole.Deliverable,
      declared: true,
    });
    const laterSighting = makeArtifact({
      id: 'artifact-later-sighting',
      messageId: 'sighting-message-in-current-page',
      role: ArtifactRole.Deliverable,
      declared: false,
    });

    let state = artifactReducer(
      undefined,
      addArtifact({ sessionId: 'session-1', artifact: declared }),
    );
    state = artifactReducer(
      state,
      addArtifact({ sessionId: 'session-1', artifact: laterSighting }),
    );

    expect(state.artifactsBySession['session-1']).toEqual([
      expect.objectContaining({
        id: 'artifact-later-sighting',
        messageId: 'sighting-message-in-current-page',
        title: 'Explicit title',
        role: ArtifactRole.Deliverable,
        declared: true,
      }),
    ]);
  });

  test('moves the anchor forward when the declaration arrives after the file sighting', () => {
    const sighting = makeArtifact({
      id: 'artifact-sighting',
      messageId: 'sighting-message',
      role: ArtifactRole.Deliverable,
      declared: false,
    });
    const declared = makeArtifact({
      id: 'declared-artifact',
      messageId: 'declare-message',
      title: 'Explicit title',
      role: ArtifactRole.Deliverable,
      declared: true,
    });

    let state = artifactReducer(
      undefined,
      addArtifact({ sessionId: 'session-1', artifact: sighting }),
    );
    state = artifactReducer(state, addArtifact({ sessionId: 'session-1', artifact: declared }));

    expect(state.artifactsBySession['session-1'][0]).toMatchObject({
      id: 'declared-artifact',
      messageId: 'declare-message',
      title: 'Explicit title',
      role: ArtifactRole.Deliverable,
      declared: true,
    });
  });

  test('keeps artifact focus mode explicit and resets it when the panel closes', () => {
    const selected = artifactReducer(undefined, selectArtifact('artifact-1'));
    const focused = artifactReducer(selected, setArtifactLayoutMode(ArtifactLayoutMode.Workspace));

    expect(focused.isPanelOpen).toBe(true);
    expect(focused.layoutMode).toBe(ArtifactLayoutMode.Workspace);

    const closed = artifactReducer(focused, closePanel());
    expect(closed.isPanelOpen).toBe(false);
    expect(closed.layoutMode).toBe(ArtifactLayoutMode.Split);
  });

  test('persists wide panels without a legacy 1000 pixel ceiling', () => {
    const resized = artifactReducer(undefined, setPanelWidth(1536));

    expect(resized.panelWidth).toBe(1536);
  });

  test('projects newly detected artifacts onto the active task run', () => {
    let state = artifactReducer(
      undefined,
      setActiveArtifactProjection({
        sessionId: 'session-1',
        taskId: 'task-1',
        runId: 'run-1',
      }),
    );
    state = artifactReducer(
      state,
      addArtifact({
        sessionId: 'session-1',
        artifact: makeArtifact({ id: 'projected' }),
      }),
    );

    expect(state.artifactsBySession['session-1'][0]).toMatchObject({
      taskId: 'task-1',
      runId: 'run-1',
    });
  });

  test('restores the preview belonging to the active session after switching back', () => {
    let state = artifactReducer(undefined, activateSessionArtifactView('session-1'));
    state = artifactReducer(
      state,
      addArtifact({ sessionId: 'session-1', artifact: makeArtifact({ id: 'session-1-artifact' }) }),
    );
    state = artifactReducer(state, selectArtifact('session-1-artifact'));
    state = artifactReducer(state, setArtifactLayoutMode(ArtifactLayoutMode.Workspace));

    state = artifactReducer(state, activateSessionArtifactView('session-2'));
    expect(state.isPanelOpen).toBe(false);
    expect(state.selectedArtifactId).toBeNull();

    state = artifactReducer(state, activateSessionArtifactView('session-1'));
    expect(state.isPanelOpen).toBe(true);
    expect(state.selectedArtifactId).toBe('session-1-artifact');
    expect(state.layoutMode).toBe(ArtifactLayoutMode.Workspace);
  });

  test('selects the preview from the active session when artifact ids overlap', () => {
    let state = artifactReducer(undefined, activateSessionArtifactView('session-1'));
    state = artifactReducer(
      state,
      addArtifact({
        sessionId: 'session-1',
        artifact: makeArtifact({ id: 'shared-id', title: 'first.pptx' }),
      }),
    );
    state = artifactReducer(state, selectArtifact('shared-id'));
    state = artifactReducer(state, activateSessionArtifactView('session-2'));
    state = artifactReducer(
      state,
      addArtifact({
        sessionId: 'session-2',
        artifact: makeArtifact({ id: 'shared-id', title: 'second.pptx' }),
      }),
    );
    state = artifactReducer(state, selectArtifact('shared-id'));

    expect(selectSelectedArtifact({ artifact: state } as never)?.title).toBe('second.pptx');
    expect(selectSessionSelectedArtifact({ artifact: state } as never, 'session-1')?.title).toBe(
      'first.pptx',
    );
  });

  test('opens the artifact panel for a live deliverable, not for a silent backfill', () => {
    const deliverable = makeArtifact({
      id: 'deliverable-1',
      role: ArtifactRole.Deliverable,
      declared: true,
    });

    // Detection that runs while the panel view is merely being restored (history,
    // persisted seeding) must not open anything.
    const backfilled = artifactReducer(
      artifactReducer(undefined, activateSessionArtifactView('session-1')),
      addArtifact({ sessionId: 'session-1', artifact: deliverable }),
    );
    expect(backfilled.isPanelOpen).toBe(false);

    const live = artifactReducer(
      artifactReducer(undefined, activateSessionArtifactView('session-1')),
      addArtifact({ sessionId: 'session-1', artifact: deliverable, reveal: true }),
    );
    expect(live.isPanelOpen).toBe(true);
    expect(live.selectedArtifactId).toBe('deliverable-1');
    expect(live.panelView).toBe(ArtifactPanelView.Preview);
  });

  test('keeps the tab the user is in when a reveal lands on an open panel', () => {
    let state = artifactReducer(undefined, activateSessionArtifactView('session-1'));
    state = artifactReducer(
      state,
      addArtifact({
        sessionId: 'session-1',
        artifact: makeArtifact({
          id: 'deliverable-1',
          role: ArtifactRole.Deliverable,
          declared: true,
        }),
        reveal: true,
      }),
    );
    state = artifactReducer(state, setActiveTab('code'));

    state = artifactReducer(
      state,
      addArtifact({
        sessionId: 'session-1',
        artifact: makeArtifact({
          id: 'deliverable-2',
          filePath: 'D:/workspace/b.pptx',
          role: ArtifactRole.Deliverable,
          declared: true,
        }),
        reveal: true,
      }),
    );

    expect(state.activeTab).toBe('code');
    expect(state.selectedArtifactId).toBe('deliverable-2');
  });

  test('does not open the panel for an artifact of a session the user is not viewing', () => {
    const state = artifactReducer(
      artifactReducer(undefined, activateSessionArtifactView('session-2')),
      addArtifact({
        sessionId: 'session-1',
        artifact: makeArtifact({
          id: 'deliverable-1',
          role: ArtifactRole.Deliverable,
          declared: true,
        }),
        reveal: true,
      }),
    );

    expect(state.isPanelOpen).toBe(false);
    expect(state.selectedArtifactId).toBeNull();
  });

  test('previews the sole deliverable when the panel is toggled open', () => {
    let state = artifactReducer(undefined, activateSessionArtifactView('session-1'));
    state = artifactReducer(
      state,
      addArtifact({
        sessionId: 'session-1',
        artifact: makeArtifact({
          id: 'only-file',
          role: ArtifactRole.Deliverable,
          declared: true,
        }),
      }),
    );
    state = artifactReducer(state, closePanel());
    state = artifactReducer(state, setPanelView(ArtifactPanelView.Files));
    state = artifactReducer(state, togglePanel());

    expect(state.isPanelOpen).toBe(true);
    expect(state.selectedArtifactId).toBe('only-file');
    expect(state.panelView).toBe(ArtifactPanelView.Preview);
  });

  test('follows the newest deliverable when more files are generated', () => {
    let state = artifactReducer(undefined, activateSessionArtifactView('session-1'));
    state = artifactReducer(
      state,
      addArtifact({
        sessionId: 'session-1',
        artifact: makeArtifact({
          id: 'deliverable-1',
          filePath: 'D:/workspace/a.pptx',
          role: ArtifactRole.Deliverable,
          declared: true,
          createdAt: 1,
        }),
        reveal: true,
      }),
    );
    state = artifactReducer(
      state,
      addArtifact({
        sessionId: 'session-1',
        artifact: makeArtifact({
          id: 'deliverable-2',
          filePath: 'D:/workspace/b.pptx',
          fileName: 'b.pptx',
          title: 'b.pptx',
          role: ArtifactRole.Deliverable,
          declared: true,
          createdAt: 2,
        }),
        reveal: true,
      }),
    );

    expect(state.isPanelOpen).toBe(true);
    expect(state.selectedArtifactId).toBe('deliverable-2');
  });

  test('does not open the panel for intermediate artifacts or unchanged re-detects', () => {
    let state = artifactReducer(undefined, activateSessionArtifactView('session-1'));
    state = artifactReducer(
      state,
      addArtifact({
        sessionId: 'session-1',
        artifact: makeArtifact({ id: 'intermediate-1', role: ArtifactRole.Intermediate }),
      }),
    );
    expect(state.isPanelOpen).toBe(false);

    // Even a live event cannot open the panel for a non-deliverable.
    state = artifactReducer(
      state,
      addArtifact({
        sessionId: 'session-1',
        artifact: makeArtifact({
          id: 'intermediate-2',
          filePath: 'D:/workspace/block.html',
          role: ArtifactRole.Intermediate,
          declared: true,
        }),
        reveal: true,
      }),
    );
    expect(state.isPanelOpen).toBe(false);

    const deliverable = makeArtifact({
      id: 'deliverable-2',
      role: ArtifactRole.Deliverable,
      declared: true,
    });
    state = artifactReducer(
      state,
      addArtifact({ sessionId: 'session-1', artifact: deliverable, reveal: true }),
    );
    expect(state.isPanelOpen).toBe(true);

    state = artifactReducer(state, closePanel());
    state = artifactReducer(
      state,
      addArtifact({ sessionId: 'session-1', artifact: { ...deliverable }, reveal: true }),
    );
    expect(state.isPanelOpen).toBe(false);
  });

  test('reveals a live declared deliverable that the seeding pass already added', () => {
    const persisted = makeArtifact({
      id: 'seeded',
      filePath: 'D:/workspace/report.md',
      type: 'markdown',
      role: ArtifactRole.Deliverable,
      declared: true,
      content: 'seeded body',
    });

    // Persisted seeding adds it silently…
    let state = artifactReducer(undefined, activateSessionArtifactView('session-1'));
    state = artifactReducer(state, addArtifact({ sessionId: 'session-1', artifact: persisted }));
    expect(state.isPanelOpen).toBe(false);

    // …and the live detection of the same declaration must still reveal it.
    state = artifactReducer(
      state,
      addArtifact({ sessionId: 'session-1', artifact: { ...persisted }, reveal: true }),
    );

    expect(state.isPanelOpen).toBe(true);
    expect(state.selectedArtifactId).toBe('seeded');
  });

  test('selects the promoted artifact when a later declaration completes it', () => {
    let state = artifactReducer(undefined, activateSessionArtifactView('session-1'));
    state = artifactReducer(
      state,
      addArtifact({
        sessionId: 'session-1',
        artifact: makeArtifact({
          id: 'earlier-deliverable',
          filePath: 'D:/workspace/earlier.pptx',
          role: ArtifactRole.Deliverable,
          declared: true,
        }),
        reveal: true,
      }),
    );
    state = artifactReducer(
      state,
      addArtifact({
        sessionId: 'session-1',
        artifact: makeArtifact({
          id: 'candidate',
          filePath: 'D:/workspace/candidate.md',
          type: 'markdown',
          role: ArtifactRole.Deliverable,
          declared: false,
        }),
      }),
    );

    // The declaration of the candidate completes a delivery: it becomes the
    // previewed artifact instead of the older deliverable.
    state = artifactReducer(
      state,
      addArtifact({
        sessionId: 'session-1',
        artifact: makeArtifact({
          id: 'candidate',
          filePath: 'D:/workspace/candidate.md',
          type: 'markdown',
          role: ArtifactRole.Deliverable,
          declared: true,
        }),
        reveal: true,
      }),
    );

    expect(state.isPanelOpen).toBe(true);
    expect(state.selectedArtifactId).toBe('candidate');
  });

  test('picks the last deliverable of a batch that arrives in detection order', () => {
    let state = artifactReducer(undefined, activateSessionArtifactView('session-1'));
    for (const [index, id] of ['report-a.md', 'report-b.md', 'report-c.md'].entries()) {
      state = artifactReducer(
        state,
        addArtifact({
          sessionId: 'session-1',
          artifact: makeArtifact({
            id: `deliverable-${index}`,
            filePath: `D:/workspace/${id}`,
            type: 'markdown',
            role: ArtifactRole.Deliverable,
            declared: true,
          }),
          reveal: true,
        }),
      );
    }

    expect(state.selectedArtifactId).toBe('deliverable-2');
  });

  test('respects an explicit close until a new artifact arrives', () => {
    let state = artifactReducer(undefined, activateSessionArtifactView('session-1'));
    state = artifactReducer(
      state,
      addArtifact({
        sessionId: 'session-1',
        artifact: makeArtifact({
          id: 'candidate',
          role: ArtifactRole.Deliverable,
          declared: false,
          content: '',
        }),
      }),
    );
    state = artifactReducer(state, closePanel());

    // The same artifact becoming a declared deliverable later stays closed…
    state = artifactReducer(
      state,
      addArtifact({
        sessionId: 'session-1',
        artifact: makeArtifact({
          id: 'candidate',
          role: ArtifactRole.Deliverable,
          declared: true,
        }),
        reveal: true,
      }),
    );
    expect(state.isPanelOpen).toBe(false);

    // …while a newly added artifact opens it again.
    state = artifactReducer(
      state,
      addArtifact({
        sessionId: 'session-1',
        artifact: makeArtifact({
          id: 'fresh',
          filePath: 'D:/workspace/fresh.pptx',
          role: ArtifactRole.Deliverable,
          declared: true,
        }),
        reveal: true,
      }),
    );
    expect(state.isPanelOpen).toBe(true);
    expect(state.selectedArtifactId).toBe('fresh');
  });

  test('togglePanel previews the sole intermediate artifact when no deliverables exist', () => {
    let state = artifactReducer(undefined, activateSessionArtifactView('session-1'));
    state = artifactReducer(
      state,
      addArtifact({
        sessionId: 'session-1',
        artifact: makeArtifact({
          id: 'script-1',
          type: 'code',
          title: 'analyze.py',
          fileName: 'analyze.py',
          filePath: 'D:/workspace/analyze.py',
          role: ArtifactRole.Intermediate,
        }),
      }),
    );

    state = artifactReducer(state, togglePanel());
    expect(state.isPanelOpen).toBe(true);
    expect(state.selectedArtifactId).toBe('script-1');
  });

  test('user manual collapse prevents model present from reopening until next user turn', () => {
    let state = artifactReducer(undefined, activateSessionArtifactView('session-1'));
    const first = makeArtifact({
      id: 'doc-1',
      filePath: 'D:/workspace/doc-1.html',
      role: ArtifactRole.Deliverable,
      declared: true,
    });
    const second = makeArtifact({
      id: 'doc-2',
      filePath: 'D:/workspace/doc-2.html',
      role: ArtifactRole.Deliverable,
      declared: true,
    });

    state = artifactReducer(state, addArtifact({ sessionId: 'session-1', artifact: first }));
    state = artifactReducer(
      state,
      applyArtifactStageEvent({
        scopeId: 'session-1',
        action: ArtifactStageAction.Present,
        activePath: first.filePath,
        activeArtifactId: first.id,
      }),
    );
    expect(state.isPanelOpen).toBe(true);
    expect(state.selectedArtifactId).toBe('doc-1');

    // User manually collapses the panel during the turn.
    state = artifactReducer(state, closePanel());
    expect(state.isPanelOpen).toBe(false);

    // Subsequent model present updates the artifact list silently without reopening.
    state = artifactReducer(state, addArtifact({ sessionId: 'session-1', artifact: second }));
    state = artifactReducer(
      state,
      applyArtifactStageEvent({
        scopeId: 'session-1',
        action: ArtifactStageAction.Present,
        activePath: second.filePath,
        activeArtifactId: second.id,
      }),
    );
    expect(state.artifactsBySession['session-1']).toHaveLength(2);
    expect(state.isPanelOpen).toBe(false);

    // New user turn resets the override so model present works again.
    state = artifactReducer(state, resetArtifactStageUserOverride('session-1'));
    state = artifactReducer(
      state,
      applyArtifactStageEvent({
        scopeId: 'session-1',
        action: ArtifactStageAction.Present,
        activePath: second.filePath,
        activeArtifactId: second.id,
      }),
    );
    expect(state.isPanelOpen).toBe(true);
    expect(state.selectedArtifactId).toBe('doc-2');
  });

  test('user manual artifact selection prevents model present from stealing focus during the turn', () => {
    let state = artifactReducer(undefined, activateSessionArtifactView('session-1'));
    const first = makeArtifact({
      id: 'doc-1',
      filePath: 'D:/workspace/doc-1.html',
      role: ArtifactRole.Deliverable,
      declared: true,
    });
    const second = makeArtifact({
      id: 'doc-2',
      filePath: 'D:/workspace/doc-2.html',
      role: ArtifactRole.Deliverable,
      declared: true,
    });
    const third = makeArtifact({
      id: 'doc-3',
      filePath: 'D:/workspace/doc-3.html',
      role: ArtifactRole.Deliverable,
      declared: true,
    });

    state = artifactReducer(state, addArtifact({ sessionId: 'session-1', artifact: first }));
    state = artifactReducer(state, addArtifact({ sessionId: 'session-1', artifact: second }));
    // User explicitly switches to doc-1.
    state = artifactReducer(state, selectArtifact('doc-1'));
    expect(state.selectedArtifactId).toBe('doc-1');

    // Model adds and presents doc-3: list updates silently, focus stays on doc-1.
    state = artifactReducer(state, addArtifact({ sessionId: 'session-1', artifact: third }));
    state = artifactReducer(
      state,
      applyArtifactStageEvent({
        scopeId: 'session-1',
        action: ArtifactStageAction.Present,
        activePath: third.filePath,
        activeArtifactId: third.id,
      }),
    );
    expect(state.artifactsBySession['session-1']).toHaveLength(3);
    expect(state.selectedArtifactId).toBe('doc-1');

    // Model collapse is also ignored while user manual override is active.
    state = artifactReducer(
      state,
      applyArtifactStageEvent({
        scopeId: 'session-1',
        action: ArtifactStageAction.Collapse,
      }),
    );
    expect(state.isPanelOpen).toBe(true);
  });

  test('stage remove drops matching artifacts and clears selection if selected artifact was removed', () => {
    let state = artifactReducer(undefined, activateSessionArtifactView('session-1'));
    const keep = makeArtifact({
      id: 'keep-1',
      filePath: 'D:/workspace/keep.html',
      role: ArtifactRole.Deliverable,
      declared: true,
    });
    const drop = makeArtifact({
      id: 'drop-1',
      filePath: 'D:/workspace/drop.html',
      role: ArtifactRole.Deliverable,
      declared: true,
    });

    state = artifactReducer(state, addArtifact({ sessionId: 'session-1', artifact: keep }));
    state = artifactReducer(state, addArtifact({ sessionId: 'session-1', artifact: drop }));
    state = artifactReducer(
      state,
      applyArtifactStageEvent({
        scopeId: 'session-1',
        action: ArtifactStageAction.Present,
        activePath: drop.filePath,
        activeArtifactId: drop.id,
      }),
    );
    expect(state.selectedArtifactId).toBe('drop-1');

    state = artifactReducer(
      state,
      applyArtifactStageEvent({
        scopeId: 'session-1',
        action: ArtifactStageAction.Remove,
        filePaths: ['D:/workspace/drop.html'],
      }),
    );
    expect(state.artifactsBySession['session-1'].map(a => a.id)).toEqual(['keep-1']);
    expect(state.selectedArtifactId).toBeNull();
    expect(state.panelView).toBe(ArtifactPanelView.Files);
  });

  test('prunes file-backed artifact content from older inactive sessions while preserving inline artifacts', () => {
    let state = artifactReducer(undefined, activateSessionArtifactView('s1'));
    state = artifactReducer(
      state,
      addArtifact({
        sessionId: 's1',
        artifact: makeArtifact({
          id: 'file-1',
          filePath: 'D:/workspace/big.html',
          content: '<html>large file-backed</html>',
        }),
      }),
    );
    state = artifactReducer(
      state,
      addArtifact({
        sessionId: 's1',
        artifact: makeArtifact({
          id: 'inline-1',
          filePath: undefined,
          content: 'inline only content',
        }),
      }),
    );

    state = artifactReducer(state, activateSessionArtifactView('s2'));
    expect(state.artifactsBySession.s1[0].content).toBe('<html>large file-backed</html>');

    state = artifactReducer(state, activateSessionArtifactView('s3'));
    // s1 is now outside the 2-session LRU: file-backed content is stripped (reloadable from disk), inline stays.
    expect(state.artifactsBySession.s1[0].content).toBe('');
    expect(state.artifactsBySession.s1[1].content).toBe('inline only content');
  });
});
