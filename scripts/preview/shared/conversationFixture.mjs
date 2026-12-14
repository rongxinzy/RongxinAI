/** Drive the production renderer with explicit transcript data; no model/network calls. */
export async function installConversation(
  page,
  messages,
  artifacts = [],
  { id = 'conversation-regression', messagesOffset = 0 } = {},
) {
  await page.evaluate(
    async ({ messages, artifacts, id, messagesOffset }) => {
      const { store } = await import(
        new URL('/src/renderer/store/index.ts', window.location.href).href
      );
      const { setCurrentSession, clearLoadingSessionId } = await import(
        new URL('/src/renderer/store/slices/coworkSlice.ts', window.location.href).href
      );
      const { activateSessionArtifactView, addArtifact } = await import(
        new URL('/src/renderer/store/slices/artifactSlice.ts', window.location.href).href
      );
      const now = Date.now();
      store.dispatch(
        setCurrentSession({
          id,
          title: 'Conversation regression',
          status: 'completed',
          mode: 'work',
          pinned: false,
          cwd: '/home/user/projects/preview',
          systemPrompt: '',
          modelOverride: '',
          executionMode: 'local',
          activeSkillIds: [],
          workspaceId: store.getState().workspace.currentWorkspaceId,
          agentId: store.getState().agent.currentAgentId,
          source: 'work',
          messages,
          messagesOffset,
          totalMessages: messagesOffset + messages.length,
          createdAt: now,
          updatedAt: now,
        }),
      );
      const loading = store.getState().cowork.loadingSessionId;
      if (loading) store.dispatch(clearLoadingSessionId(loading));
      store.dispatch(activateSessionArtifactView(id));
      for (const artifact of artifacts) store.dispatch(addArtifact({ sessionId: id, artifact }));
    },
    { messages, artifacts, id, messagesOffset },
  );
  await page.locator('[data-turn-id]').first().waitFor();
}

export function historyMessages(start, count) {
  return Array.from({ length: count }, (_, index) => {
    const id = start + index;
    return [
      { id: `u-${id}`, type: 'user', content: `Prompt ${id}`, timestamp: 1000 + id * 2 },
      {
        id: `a-${id}`,
        type: 'assistant',
        content: Array.from({ length: 8 }, (_, line) => `Line ${line + 1} of reply ${id}.`).join(
          '\n\n',
        ),
        timestamp: 1001 + id * 2,
      },
    ];
  }).flat();
}

/** Multi-part turns, with a measured completion time only on the first turn. */
export function settledTurnMessages(start, count) {
  return Array.from({ length: count }, (_, index) => {
    const id = start + index;
    const startedAt = 2000 + id * 60_000;
    return [
      { id: `su-${id}`, type: 'user', content: `Settled prompt ${id}`, timestamp: startedAt },
      {
        id: `sth-${id}`,
        type: 'assistant',
        content: `Thinking through settled task ${id}.`,
        timestamp: startedAt + 1,
        metadata: { isThinking: true, isFinal: true },
      },
      {
        id: `stu-${id}`,
        type: 'tool_use',
        content: '',
        timestamp: startedAt + 2,
        metadata: {
          toolUseId: `settled-tool-${id}`,
          toolName: 'read',
          toolInput: { path: `settled-${id}.json` },
        },
      },
      {
        id: `str-${id}`,
        type: 'tool_result',
        content: `Output for settled ${id}`,
        timestamp: startedAt + 3,
        metadata: { toolUseId: `settled-tool-${id}` },
      },
      {
        id: `sam-${id}`,
        type: 'assistant',
        content: `Intermediate progress for settled task ${id}.`,
        timestamp: startedAt + 4,
      },
      {
        id: `sfa-${id}`,
        type: 'assistant',
        content: `Final answer for settled task ${id}.`,
        timestamp: startedAt + 5,
        metadata: {
          isFinalAnswer: true,
          ...(index === 0 && { metrics: { completedAt: startedAt + 42_000 } }),
        },
      },
    ];
  }).flat();
}

export const settledHistoryPages = {
  older: [
    { id: 'set-user', type: 'user', content: 'Run the settled history task.', timestamp: 3000 },
    {
      id: 'set-think-0',
      type: 'assistant',
      content: 'Earlier thinking for the settled task.',
      timestamp: 3001,
      metadata: { isThinking: true, isFinal: true },
    },
    {
      id: 'set-tool-0-use',
      type: 'tool_use',
      content: '',
      timestamp: 3002,
      metadata: {
        toolUseId: 'settled-history-tool-0',
        toolName: 'read',
        toolInput: { path: 'a.json' },
      },
    },
    {
      id: 'set-tool-0-result',
      type: 'tool_result',
      content: 'Output for settled history 0',
      timestamp: 3003,
      metadata: { toolUseId: 'settled-history-tool-0' },
    },
  ],
  latest: [
    {
      id: 'set-think-1',
      type: 'assistant',
      content: 'Later thinking for the settled task.',
      timestamp: 3010,
      metadata: { isThinking: true, isFinal: true },
    },
    {
      id: 'set-tool-1-use',
      type: 'tool_use',
      content: '',
      timestamp: 3011,
      metadata: {
        toolUseId: 'settled-history-tool-1',
        toolName: 'read',
        toolInput: { path: 'b.json' },
      },
    },
    {
      id: 'set-tool-1-result',
      type: 'tool_result',
      content: 'Output for settled history 1',
      timestamp: 3012,
      metadata: { toolUseId: 'settled-history-tool-1' },
    },
    {
      id: 'set-mid',
      type: 'assistant',
      content: 'Intermediate progress for the settled task.',
      timestamp: 3013,
    },
    {
      id: 'set-final',
      type: 'assistant',
      content: [
        'The settled task is complete.',
        ...Array.from({ length: 32 }, (_, index) => `Final report paragraph ${index + 1}.`),
      ].join('\n\n'),
      timestamp: 3014,
      metadata: { isFinalAnswer: true, metrics: { completedAt: 45_000 } },
    },
  ],
};
