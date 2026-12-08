import { expect, test } from '@playwright/test';
import { attachConsoleGuards, home, previewSearch } from '../shared/harness.mjs';
import {
  historyMessages,
  installConversation,
  settledHistoryPages,
  settledTurnMessages,
} from '../shared/conversationFixture.mjs';

test('Email AI Diagnostics prefills and focuses after the first composer finishes loading', async ({
  page,
  baseURL,
}) => {
  const errors = [];
  attachConsoleGuards(page, errors, 'ask-ai');
  const composer = Promise.withResolvers();
  await page.route(
    '**/src/renderer/components/conversation/ConversationStage.tsx*',
    async route => {
      await composer.promise;
      await route.continue();
    },
  );

  const editor = page.locator('.cowork-prompt-editor');
  const failure = 'Fixture IMAP connection refused';
  const readDraft = () =>
    page.evaluate(async () => {
      const { store } = await import(
        new URL('/src/renderer/store/index.ts', window.location.href).href
      );
      const { PromptDraftKey } = await import(
        new URL('/src/renderer/components/cowork/promptInput/constants.ts', window.location.href)
          .href
      );
      const { draftPrompts, promptFocusRequest } = store.getState().cowork;
      return { stored: draftPrompts[PromptDraftKey.Home], request: promptFocusRequest };
    });
  try {
    await page.goto(`${baseURL}${previewSearch()}`, { waitUntil: 'domcontentloaded' });
    await expect(page).toHaveTitle('ZhiYuan Agent');
    await page
      .getByRole('button', { name: /^(Login|Zhiyuan Account)$/ })
      .first()
      .click();
    await page.getByRole('menuitem', { name: 'Settings', exact: true }).click();
    await page.getByRole('button', { name: 'Messaging', exact: true }).click();
    await page
      .getByText('Email Settings', { exact: true })
      .locator('xpath=ancestor::div[.//button][1]')
      .getByRole('button', { name: 'Configure', exact: true })
      .click();
    const email = page.getByRole('dialog', { name: 'Email Settings' });
    await expect(email).toBeVisible();
    await page.evaluate(message => {
      window.electron.skills.testEmailConnectivity = async () => ({
        success: true,
        result: {
          verdict: 'fail',
          testedAt: Date.now(),
          checks: [{ code: 'imap_connection', level: 'fail', message, durationMs: 20 }],
        },
      });
    }, failure);
    await email.getByRole('combobox', { name: /Email Provider/ }).click();
    await page.getByRole('option', { name: 'Gmail', exact: true }).click();
    await email.getByLabel(/Email Address/).fill('diagnostics@example.test');
    const password = 'preview-fixture-password';
    await email.getByLabel(/^Password/).fill(password);
    await email.getByRole('button', { name: 'Test Connection', exact: true }).click();
    await expect(email.getByText(failure, { exact: true })).toBeVisible();
    await expect(editor).toHaveCount(0);

    await page.clock.install();
    await email.getByRole('button', { name: 'AI Diagnostics', exact: true }).click();
    await page.clock.runFor(100);
    await expect(editor).toHaveCount(0);
    const { request } = await readDraft();
    expect(request.text).toContain(`IMAP connection failed: ${failure}`);
    expect(request.text).not.toContain(password);
    composer.resolve();
    await expect(editor).toContainText(failure);
    await expect(editor).toBeFocused();
    expect((await editor.innerText()).split(failure)).toHaveLength(2);
    await expect.poll(readDraft).toEqual({ stored: request.text, request: null });
    await expect(page.locator('[data-turn-id]')).toHaveCount(0);
    await expect(page.locator('vite-error-overlay')).toHaveCount(0);

    const original = await editor.elementHandle();
    await page.evaluate(async draftKey => {
      const { store } = await import(
        new URL('/src/renderer/store/index.ts', window.location.href).href
      );
      const { requestPromptFocus } = await import(
        new URL('/src/renderer/store/slices/coworkSlice.ts', window.location.href).href
      );
      store.dispatch(requestPromptFocus({ draftKey, text: 'Updated email diagnostics' }));
    }, request.draftKey);
    await expect(editor).toHaveText('Updated email diagnostics');
    await expect(editor).toBeFocused();
    await expect.poll(readDraft).toEqual({ stored: 'Updated email diagnostics', request: null });
    await editor.fill('Keep these diagnostic edits');
    await page.clock.runFor(1_000);
    await expect(editor).toHaveText('Keep these diagnostic edits');
    expect(await original.evaluate(node => node.isConnected)).toBe(true);
    expect(errors).toEqual([]);
  } finally {
    composer.resolve();
  }
});

test('a new task keeps the home draft when a prefill targeted the previous session', async ({
  page,
  baseURL,
}) => {
  await home(page, baseURL, previewSearch());
  const editor = page.locator('.cowork-prompt-editor');
  await editor.fill('Keep this home draft');
  await installConversation(page, historyMessages(1, 1));
  await editor.fill('Keep this session draft');

  await page.getByRole('button', { name: 'New Task', exact: true }).evaluate(async button => {
    const { store } = await import(
      new URL('/src/renderer/store/index.ts', window.location.href).href
    );
    const { requestPromptFocus } = await import(
      new URL('/src/renderer/store/slices/coworkSlice.ts', window.location.href).href
    );
    const draftKey = store.getState().cowork.currentSessionId;
    store.dispatch(requestPromptFocus({ draftKey, text: 'For the previous session' }));
    button.click();
  });
  await expect(editor).toHaveText('Keep this home draft');
  await expect(editor).toBeFocused();
  await installConversation(page, historyMessages(1, 1));
  await expect(editor).toHaveText('Keep this session draft');
});

test('mention Enter/Tab selects a skill; first submission preserves the editor and focus', async ({
  page,
  baseURL,
}) => {
  const errors = [];
  attachConsoleGuards(page, errors, 'composer');
  await home(page, baseURL, previewSearch());
  const editor = page.getByRole('textbox').last();
  const original = await editor.elementHandle();
  for (const key of ['Enter', 'Tab']) {
    await editor.fill('@');
    await expect(page.getByRole('listbox')).toBeVisible();
    await page.keyboard.press(key);
    await expect(page.getByRole('listbox')).toHaveCount(0);
    await expect(page.locator('[data-turn-id]')).toHaveCount(0);
    await expect(editor).toBeFocused();
  }
  await expect(page.locator('[data-skill-token]')).toHaveCount(2);
  await editor.fill('Create a report');
  await page.keyboard.press('Enter');
  await expect(page.getByText('Browser preview reply is ready', { exact: false })).toBeVisible();
  expect(await original.evaluate(node => node.isConnected)).toBe(true);
  await expect(editor).toBeFocused();
  await editor.fill('A new draft');
  await page.evaluate(async () => {
    const { themeService } = await import(
      new URL('/src/renderer/services/theme.ts', window.location.href).href
    );
    themeService.setTheme('dark');
  });
  await expect(editor).toHaveText('A new draft');
  await expect(editor).toBeFocused();
  expect(await original.evaluate(node => node.isConnected)).toBe(true);
  expect(errors).toEqual([]);
});

test('prepending history preserves the same visible turn at the same screen position', async ({
  page,
  baseURL,
}) => {
  await home(page, baseURL, previewSearch());
  await installConversation(page, historyMessages(100, 40));
  await page.locator('.cowork-conversation-scroll').evaluate(scroller => {
    scroller.scrollTop = Math.floor(scroller.scrollHeight * 0.25);
  });
  await page.waitForTimeout(300);
  await page.locator('.cowork-conversation-scroll').hover();
  await page.mouse.wheel(0, -100);
  await page.waitForTimeout(300);
  const anchor = await page.locator('.cowork-conversation-scroll').evaluate(scroller => {
    const bounds = scroller.getBoundingClientRect();
    const element = [...scroller.querySelectorAll('[data-turn-id]')].find(
      row => row.getBoundingClientRect().bottom > bounds.top + 8,
    );
    return { id: element.dataset.turnId, top: element.getBoundingClientRect().top };
  });
  await page.evaluate(
    async messages => {
      const { store } = await import(
        new URL('/src/renderer/store/index.ts', window.location.href).href
      );
      const { prependMessages } = await import(
        new URL('/src/renderer/store/slices/coworkSlice.ts', window.location.href).href
      );
      store.dispatch(
        prependMessages({ sessionId: 'conversation-regression', messages, newOffset: 0 }),
      );
    },
    historyMessages(80, 20),
  );
  await expect
    .poll(async () => {
      const box = await page.locator(`[data-turn-id="${anchor.id}"]`).boundingBox();
      return box ? Math.abs(box.y - anchor.top) : Number.POSITIVE_INFINITY;
    })
    .toBeLessThan(2);
  await page.waitForTimeout(300);
  const finalBox = await page.locator(`[data-turn-id="${anchor.id}"]`).boundingBox();
  expect(finalBox ? Math.abs(finalBox.y - anchor.top) : Number.POSITIVE_INFINITY).toBeLessThan(2);
});

for (const scenario of [
  'reopens at the latest reply',
  'preserves manual reading',
  'adds a separate earlier turn',
]) {
  test(`partial-turn history arriving late ${scenario}`, async ({ page, baseURL }) => {
    const readHistory = scenario !== 'reopens at the latest reply';
    const addsEarlierTurn = scenario === 'adds a separate earlier turn';
    await home(page, baseURL, previewSearch());
    await page.evaluate(() => {
      window.electron.cowork.getSessionMessages = async () => ({ success: false });
    });
    const older = [
      ...(addsEarlierTurn
        ? [
            { id: 'earlier-user', type: 'user', content: 'An earlier request.', timestamp: 0 },
            { id: 'earlier-reply', type: 'assistant', content: 'An earlier reply.', timestamp: 0 },
          ]
        : []),
      { id: 'single-user', type: 'user', content: 'Review the task history.', timestamp: 1 },
      ...Array.from({ length: 12 }, (_, index) => ({
        id: `earlier-${index}`,
        type: 'assistant',
        content: `Progress ${index}. [Review details](https://example.invalid/${'a'.repeat(3600)})`,
        timestamp: index + 2,
      })),
    ];
    const latest = Array.from({ length: 30 }, (_, index) => ({
      id: `latest-${index}`,
      type: 'assistant',
      content:
        index === 29
          ? 'The long task is complete.'
          : Array.from({ length: 5 }, (_, line) => `Step ${index}, paragraph ${line}.`).join(
              '\n\n',
            ),
      timestamp: 100 + index,
    }));
    const scroller = page.locator('.cowork-conversation-scroll');
    const finalReply = scroller.getByText('The long task is complete.', { exact: true });
    if (!readHistory) {
      await installConversation(page, [...older, ...latest]);
      await expect(finalReply).toBeInViewport();
      await scroller.hover();
      await page.mouse.wheel(0, -1100);
      await expect(finalReply).not.toBeInViewport();
      await installConversation(page, historyMessages(10, 1), [], { id: 'other-conversation' });
      await expect(scroller.getByText('Prompt 10')).toBeInViewport();
    }

    await page.clock.install();
    await installConversation(page, latest, [], { messagesOffset: older.length });
    await expect(finalReply).toBeInViewport();
    const originalReply = await finalReply.elementHandle();
    const readingAnchor = scroller.getByText('Step 21, paragraph 0.', { exact: true });
    if (readHistory) {
      await scroller.hover();
      await page.mouse.wheel(0, -1100);
      await expect(readingAnchor).toBeInViewport();
    }
    await page.clock.fastForward(5500);
    const readingTop = readHistory ? (await readingAnchor.boundingBox()).y : null;
    await page.evaluate(async messages => {
      const { store } = await import(
        new URL('/src/renderer/store/index.ts', window.location.href).href
      );
      const { prependMessages } = await import(
        new URL('/src/renderer/store/slices/coworkSlice.ts', window.location.href).href
      );
      store.dispatch(
        prependMessages({ sessionId: 'conversation-regression', messages, newOffset: 0 }),
      );
    }, older);
    await expect(scroller.locator('[data-turn-id="single-user"]')).toBeAttached();
    if (addsEarlierTurn) {
      await expect(scroller.locator('[data-turn-id="earlier-user"]')).toBeAttached();
      await expect(readingAnchor).toBeInViewport();
    }
    expect(await originalReply.evaluate(element => element.isConnected)).toBe(!addsEarlierTurn);
    if (readingTop !== null) {
      if (!addsEarlierTurn) {
        await expect
          .poll(async () => Math.abs((await readingAnchor.boundingBox()).y - readingTop))
          .toBeLessThan(4);
      }
      await expect(finalReply).not.toBeInViewport();
    } else {
      await expect(finalReply).toBeInViewport();
      await expect
        .poll(() => scroller.evaluate(el => el.scrollHeight - el.clientHeight - el.scrollTop))
        .toBeLessThanOrEqual(80);
    }
  });
}

test('scrolling up preserves the expanded tool and its position when history extends its group', async ({
  page,
  baseURL,
}) => {
  await home(page, baseURL, previewSearch());
  const tools = Array.from({ length: 50 }, (_, index) => [
    {
      id: `history-use-${index}`,
      type: 'tool_use',
      content: '',
      metadata: {
        toolUseId: `history-step-${index}`,
        toolName: 'read',
        toolInput: { path: `step-${index}.json` },
      },
      timestamp: index * 2 + 2,
    },
    {
      id: `history-result-${index}`,
      type: 'tool_result',
      content: '{}',
      metadata: { toolUseId: `history-step-${index}` },
      timestamp: index * 2 + 3,
    },
  ]).flat();
  await page.evaluate(tools => {
    const olderPage = Promise.withResolvers();
    window.releaseOlderToolHistory = olderPage.resolve;
    window.electron.cowork.getSessionMessages = async ({ offset }) => {
      if (offset === 51) return { success: true, messages: tools.slice(50) };
      if (offset === 1) {
        window.olderToolHistoryRequested = true;
        await olderPage.promise;
        return { success: true, messages: tools.slice(0, 50) };
      }
      return { success: false };
    };
  }, tools);
  const latest = Array.from({ length: 30 }, (_, index) => ({
    id: `latest-${index}`,
    type: 'assistant',
    content: Array.from({ length: 6 }, (_, line) => `Progress ${index} line ${line}.`).join('\n\n'),
    timestamp: 102 + index,
  }));
  await installConversation(page, latest, [], { messagesOffset: 101 });
  const scroller = page.locator('.cowork-conversation-scroll');
  await expect(scroller.locator('[data-turn-id="orphan:history-use-25"]')).toBeAttached();
  await expect(scroller.getByText('Progress 29 line 5.')).toBeInViewport();
  await scroller.hover();
  await page.mouse.wheel(0, -100_000);
  await page.waitForFunction(() => window.olderToolHistoryRequested);

  const group = scroller.locator('button[data-slot="tool"][aria-expanded]').first();
  await group.click();
  await expect(group).toHaveAttribute('aria-expanded', 'true');
  const groupTop = await scroller.evaluate(el => el.scrollTop);
  await page.mouse.wheel(0, 350);
  await expect
    .poll(() => scroller.evaluate(el => el.scrollTop))
    .toBeGreaterThanOrEqual(groupTop + 350);
  const step = scroller.locator('[data-conversation-anchor="tool:history-step-32"]');
  await expect(step).toBeInViewport();
  const top = (await step.boundingBox()).y;
  await page.evaluate(() => window.releaseOlderToolHistory());
  await expect(scroller.locator('[data-turn-id="orphan:history-use-0"]')).toBeAttached();
  await expect(group).toHaveAttribute('aria-expanded', 'true');
  await expect(step).toBeInViewport();
  await expect.poll(async () => Math.abs((await step.boundingBox()).y - top)).toBeLessThan(4);
});

for (const expanded of [true, false]) {
  test(`history grouping preserves the reading position of an initially ${expanded ? 'expanded' : 'collapsed'} tool`, async ({
    page,
    baseURL,
  }) => {
    await home(page, baseURL, previewSearch());
    const toolMessages = (toolUseId, timestamp) => [
      {
        id: `call-${toolUseId}`,
        type: 'tool_use',
        content: '',
        timestamp,
        metadata: { toolUseId, toolName: 'read', toolInput: { path: `${toolUseId}.txt` } },
      },
      {
        id: `result-${toolUseId}`,
        type: 'tool_result',
        content: `Output for ${toolUseId}`,
        timestamp: timestamp + 1,
        metadata: { toolUseId },
      },
    ];
    const progress = (start, count) =>
      Array.from({ length: count }, (_, index) => ({
        id: `progress-${start + index}`,
        type: 'assistant',
        content: Array.from(
          { length: 6 },
          (_, line) => `Progress ${start + index}, line ${line}.`,
        ).join('\n\n'),
        timestamp: start + index,
      }));
    const older = [
      { id: 'tool-reading-user', type: 'user', content: 'Run one long task.', timestamp: 1 },
      ...progress(10, 5),
      ...toolMessages('older-tool', 20),
    ];
    await page.evaluate(older => {
      const gate = Promise.withResolvers();
      let armed = false;
      window.armToolHistory = () => {
        armed = true;
      };
      window.releaseToolHistory = gate.resolve;
      window.electron.cowork.getSessionMessages = async () => {
        if (!armed) return { success: false };
        window.toolHistoryRequested = true;
        await gate.promise;
        return { success: true, messages: older };
      };
    }, older);
    await installConversation(
      page,
      [...toolMessages('reading-tool', 100), ...progress(102, 28)],
      [],
      {
        messagesOffset: older.length,
      },
    );
    const scroller = page.locator('.cowork-conversation-scroll');
    await expect(scroller.getByText('Progress 129, line 5.')).toBeInViewport();
    await page.evaluate(() => window.armToolHistory());
    await scroller.hover();
    await page.mouse.wheel(0, -100_000);
    await page.waitForFunction(() => window.toolHistoryRequested);
    await expect.poll(() => scroller.evaluate(el => el.scrollTop)).toBe(0);

    const step = scroller.locator('[data-conversation-anchor="tool:reading-tool"]');
    const output = scroller.getByText('Output for reading-tool', { exact: true });
    if (expanded) {
      await step.locator('button[aria-expanded]').first().click();
      await expect(output).toBeInViewport();
    }
    const top = (await step.boundingBox()).y;
    await page.evaluate(() => window.releaseToolHistory());
    await expect(scroller.locator('[data-turn-id="tool-reading-user"]')).toBeAttached();
    const group = scroller.locator('.theme-conversation-steps button[data-slot="tool"]').first();
    await expect(group).toHaveAttribute('aria-expanded', String(expanded));
    const restored = expanded ? step : group;
    await expect(restored).toBeInViewport();
    await expect.poll(async () => Math.abs((await restored.boundingBox()).y - top)).toBeLessThan(4);
    if (expanded) {
      await expect(output).toBeInViewport();
      await group.click();
      await expect(group).toHaveAttribute('aria-expanded', 'false');
      await expect(output).toHaveCount(0);
    }
  });
}

for (const theme of ['light', 'dark']) {
  test(`a settled turn shows its duration and expands in layers in ${theme} mode`, async ({
    page,
    baseURL,
  }) => {
    const errors = [];
    attachConsoleGuards(page, errors, 'settled-process');
    await page.emulateMedia({ reducedMotion: 'reduce', colorScheme: theme });
    if (theme === 'dark') await page.setViewportSize({ width: 760, height: 700 });
    await home(page, baseURL, previewSearch());
    await page.evaluate(async theme => {
      const { themeService } = await import(
        new URL('/src/renderer/services/theme.ts', window.location.href).href
      );
      themeService.setTheme(theme);
    }, theme);
    await expect
      .poll(() => page.locator('html').evaluate(root => root.classList.contains('dark')))
      .toBe(theme === 'dark');
    await installConversation(page, settledTurnMessages(1, 2));
    const scroller = page.locator('.cowork-conversation-scroll');
    const summaries = scroller.locator('button[data-conversation-anchor^="settled:"]');
    const turn = scroller.locator('[data-turn-id="su-1"]');
    const summary = summaries.first();
    const group = turn.locator('button[data-conversation-anchor^="group:"]');
    const reasoning = turn.locator('[data-conversation-anchor="message:sth-1"] button');
    const processText = turn.getByText('Intermediate progress for settled task 1.', {
      exact: true,
    });
    const thought = turn.getByText('Thinking through settled task 1.', { exact: true });

    await expect(summaries).toHaveCount(2);
    await expect(summary).toHaveText('Completed · Took 42s');
    await expect(summaries.last()).toHaveText('Completed');
    await expect(summary).toHaveAttribute('aria-expanded', 'false');
    await expect(turn.getByText('Final answer for settled task 1.', { exact: true })).toBeVisible();
    await expect(processText).toBeHidden();
    await expect(group).toBeHidden();

    await summary.click();
    await expect(summary).toHaveAttribute('aria-expanded', 'true');
    await expect(processText).toBeVisible();
    await expect(group).toHaveAttribute('aria-expanded', 'false');
    await expect(thought).toBeHidden();

    await group.click();
    await expect(reasoning).toHaveAttribute('aria-expanded', 'false');
    await expect(thought).toBeHidden();
    await reasoning.click();
    await expect(thought).toBeVisible();
    expect(errors).toEqual([]);
  });
}

for (const expanded of [false, true]) {
  test(`prepending history preserves a settled turn with the process ${expanded ? 'expanded' : 'collapsed'}`, async ({
    page,
    baseURL,
  }) => {
    await home(page, baseURL, previewSearch());
    const { older, latest } = settledHistoryPages;
    await installConversation(page, latest, [], { messagesOffset: older.length });
    const scroller = page.locator('.cowork-conversation-scroll');
    const summary = scroller.locator('button[data-conversation-anchor^="settled:"]').first();
    const group = scroller.locator('button[data-conversation-anchor^="group:"]');
    const step = scroller.locator('[data-conversation-anchor="tool:settled-history-tool-1"]');
    const anchor = expanded ? step : summary;
    await expect(summary).toHaveAttribute('aria-expanded', 'false');
    await expect(summary).toHaveText('Completed');
    await expect(
      scroller.getByText('Final report paragraph 32.', { exact: true }),
    ).toBeInViewport();

    await scroller.hover();
    await page.mouse.wheel(0, -100_000);
    await expect.poll(() => scroller.evaluate(element => element.scrollTop)).toBe(0);
    const summaryKey = await summary.getAttribute('data-conversation-anchor');
    let groupKey;
    if (expanded) {
      await summary.click();
      await group.click();
      groupKey = await group.getAttribute('data-conversation-anchor');
      await step.evaluate(element => {
        const viewport = element.closest('.cowork-conversation-scroll');
        viewport.scrollTop +=
          element.getBoundingClientRect().top - viewport.getBoundingClientRect().top;
      });
    }
    await expect(anchor).toBeInViewport();
    const anchorTop = (await anchor.boundingBox()).y;

    await page.evaluate(async messages => {
      const { store } = await import(
        new URL('/src/renderer/store/index.ts', window.location.href).href
      );
      const { prependMessages } = await import(
        new URL('/src/renderer/store/slices/coworkSlice.ts', window.location.href).href
      );
      store.dispatch(
        prependMessages({ sessionId: 'conversation-regression', messages, newOffset: 0 }),
      );
    }, older);
    await expect(scroller.locator('[data-turn-id]')).toHaveCount(1);
    await expect(scroller.getByText('Run the settled history task.')).toBeAttached();
    await expect(summary).toHaveCount(1);
    await expect(summary).toHaveAttribute('data-conversation-anchor', summaryKey);
    await expect(summary).toHaveAttribute('aria-expanded', String(expanded));
    await expect(summary).toHaveText('Completed · Took 42s');
    if (expanded) {
      await expect(group).toHaveAttribute('data-conversation-anchor', groupKey);
      await expect(group).toHaveAttribute('aria-expanded', 'true');
    }
    await expect(anchor).toBeInViewport();
    await expect
      .poll(async () => Math.abs((await anchor.boundingBox()).y - anchorTop))
      .toBeLessThan(4);
    await expect(
      scroller.getByText('The settled task is complete.', { exact: true }),
    ).toBeAttached();
  });
}

test('failed edit displays both the proposed diff and the actual error', async ({
  page,
  baseURL,
}) => {
  const errors = [];
  attachConsoleGuards(page, errors, 'failed-edit');
  await home(page, baseURL, previewSearch());
  await installConversation(page, [
    { id: 'u-error', type: 'user', content: 'Update report', timestamp: 1000 },
    {
      id: 't-error',
      type: 'tool_use',
      content: '',
      timestamp: 1001,
      metadata: {
        toolUseId: 'edit-1',
        toolName: 'edit',
        toolInput: { path: 'report.txt', oldText: 'before', newText: 'after' },
      },
    },
    {
      id: 'r-error',
      type: 'tool_result',
      content: 'EACCES: permission denied',
      timestamp: 1002,
      metadata: { toolUseId: 'edit-1', isError: true },
    },
  ]);
  await page.locator('[data-tool-name="edit"] button').first().click();
  await expect(page.getByText('EACCES: permission denied', { exact: true })).toBeVisible();
  await expect(page.locator('[data-tool-name="edit"] diffs-container')).toBeVisible();
  expect(errors).toEqual([]);
});

test('cold session loading retains the editor and saves the home draft before debounce', async ({
  page,
  baseURL,
}) => {
  await home(page, baseURL, previewSearch());
  const editor = page.getByRole('textbox').last();
  const original = await editor.elementHandle();
  await editor.fill('Un-debounced home draft');
  await page.evaluate(async () => {
    const { store } = await import(
      new URL('/src/renderer/store/index.ts', window.location.href).href
    );
    const { setLoadingSessionId } = await import(
      new URL('/src/renderer/store/slices/coworkSlice.ts', window.location.href).href
    );
    store.dispatch(setLoadingSessionId('conversation-regression'));
  });
  await expect(page.locator('[data-slot="session-loading-turn"]').first()).toBeVisible();
  expect(await original.evaluate(node => node.isConnected)).toBe(true);
  await installConversation(page, historyMessages(1, 1));
  expect(await original.evaluate(node => node.isConnected)).toBe(true);
  await page.evaluate(async () => {
    const { store } = await import(
      new URL('/src/renderer/store/index.ts', window.location.href).href
    );
    const { clearCurrentSession } = await import(
      new URL('/src/renderer/store/slices/coworkSlice.ts', window.location.href).href
    );
    store.dispatch(clearCurrentSession());
  });
  await expect(editor).toHaveText('Un-debounced home draft');
  expect(await original.evaluate(node => node.isConnected)).toBe(true);
});

test('inline approval exposes focus and pending states while preserving the disabled draft', async ({
  page,
  baseURL,
}) => {
  const errors = [];
  const missingTranslations = [];
  page.on('console', message => {
    if (message.text().includes('Translation missing for key:')) {
      missingTranslations.push(message.text());
    }
  });
  attachConsoleGuards(page, errors, 'approval');
  await home(page, baseURL, previewSearch());
  await installConversation(page, [
    { id: 'approval-user', type: 'user', content: 'Run build', timestamp: 1000 },
    {
      id: 'approval-tool',
      type: 'tool_use',
      content: '',
      timestamp: 1001,
      metadata: {
        toolName: 'bash',
        toolUseId: 'approval-call',
        toolInput: { command: 'bun run build' },
      },
    },
  ]);
  const editor = page.getByRole('textbox').last();
  await editor.fill('Keep this draft during approval');
  const label = await page.evaluate(async () => {
    const { store } = await import(
      new URL('/src/renderer/store/index.ts', window.location.href).href
    );
    const { enqueuePendingPermission } = await import(
      new URL('/src/renderer/store/slices/coworkSlice.ts', window.location.href).href
    );
    const { i18nService } = await import(
      new URL('/src/renderer/services/i18n.ts', window.location.href).href
    );
    window.electron.cowork.respondToPermission = () =>
      new Promise(resolve => {
        window.finishApprovalRegression = () => resolve({ success: true });
      });
    store.dispatch(
      enqueuePendingPermission({
        origin: 'pi-workbench',
        sessionId: 'conversation-regression',
        requestId: 'approval-request',
        toolName: 'bash',
        toolUseId: 'approval-call',
        toolInput: { command: 'bun run build' },
      }),
    );
    return i18nService.t('coworkApprove');
  });
  const approve = page.getByRole('button', { name: label, exact: true });
  await expect(approve).toBeFocused();
  await expect(editor).toHaveAttribute('contenteditable', 'false');
  await approve.click();
  await expect(approve).toBeDisabled();
  await page.evaluate(() => window.finishApprovalRegression());
  await expect(approve).toHaveCount(0);
  await expect(editor).toHaveAttribute('contenteditable', 'true');
  await expect(editor).toHaveText('Keep this draft during approval');
  expect(missingTranslations).toEqual([]);
  expect(errors).toEqual([]);
});

test('virtualizes 1200 turns, jumps via navigator, and avoids pull-back during streaming when scrolled up', async ({
  page,
  baseURL,
}) => {
  const errors = [];
  attachConsoleGuards(page, errors, 'virtualization');
  await home(page, baseURL, previewSearch());
  await installConversation(page, historyMessages(1, 1200));

  const initialDomTurns = await page.locator('[data-turn-id]').count();
  expect(initialDomTurns).toBeGreaterThan(0);
  expect(initialDomTurns).toBeLessThan(60);

  // Scrolled at bottom -> streaming append keeps viewport pinned at end
  await page.evaluate(async () => {
    const { store } = await import(
      new URL('/src/renderer/store/index.ts', window.location.href).href
    );
    const { addMessage, updateSessionStatus } = await import(
      new URL('/src/renderer/store/slices/coworkSlice.ts', window.location.href).href
    );
    store.dispatch(
      updateSessionStatus({ sessionId: 'conversation-regression', status: 'running' }),
    );
    store.dispatch(
      addMessage({
        sessionId: 'conversation-regression',
        message: {
          id: 'u-stream',
          type: 'user',
          content: 'Stream status check',
          timestamp: Date.now(),
        },
      }),
    );
    store.dispatch(
      addMessage({
        sessionId: 'conversation-regression',
        message: {
          id: 'a-stream',
          type: 'assistant',
          content: 'Streaming first chunk',
          timestamp: Date.now() + 1,
          metadata: { isStreaming: true },
        },
      }),
    );
  });

  await expect(page.getByText('Streaming first chunk')).toBeVisible();

  // Scroll away from bottom (> 80px threshold) -> scroll-to-bottom button appears & no pull-back on deltas
  await page.locator('.cowork-conversation-scroll').evaluate(scroller => {
    scroller.scrollTop = Math.floor(scroller.scrollHeight * 0.4);
  });
  await page.waitForTimeout(200);
  const pausedTop = await page
    .locator('.cowork-conversation-scroll')
    .evaluate(scroller => scroller.scrollTop);

  await expect(page.getByRole('button', { name: 'Scroll to bottom', exact: true })).toBeVisible();

  for (let step = 1; step <= 4; step += 1) {
    await page.evaluate(async step => {
      const { store } = await import(
        new URL('/src/renderer/store/index.ts', window.location.href).href
      );
      const { updateMessageContents } = await import(
        new URL('/src/renderer/store/slices/coworkSlice.ts', window.location.href).href
      );
      store.dispatch(
        updateMessageContents([
          {
            sessionId: 'conversation-regression',
            messageId: 'a-stream',
            content: Array.from({ length: step * 5 }, (_, i) => `Streaming line ${i + 1}`).join(
              '\n\n',
            ),
          },
        ]),
      );
    }, step);
    await page.waitForTimeout(50);
  }

  const afterStreamTop = await page
    .locator('.cowork-conversation-scroll')
    .evaluate(scroller => scroller.scrollTop);
  expect(Math.abs(afterStreamTop - pausedTop)).toBeLessThan(8);

  // Turn navigator jumps cleanly across virtualized turns
  const nav = page.getByRole('navigation', { name: 'Conversation turns' });
  await nav.locator('button').nth(1).click();
  await expect(page.locator('[data-turn-index="1"]')).toBeVisible();
  expect(errors).toEqual([]);
});

test('persists inline @file mention JSON doc across session switches', async ({
  page,
  baseURL,
}) => {
  const errors = [];
  attachConsoleGuards(page, errors, 'mention-json');
  await home(page, baseURL, previewSearch());

  await page.evaluate(async () => {
    const { store } = await import(
      new URL('/src/renderer/store/index.ts', window.location.href).href
    );
    const { addDraftAttachment } = await import(
      new URL('/src/renderer/store/slices/coworkSlice.ts', window.location.href).href
    );
    store.dispatch(
      addDraftAttachment({
        draftKey: '__home__',
        attachment: {
          id: 'att-1',
          name: 'quarterly-chart.png',
          path: '/workspace/reports/quarterly-chart.png',
          mimeType: 'image/png',
          size: 2048,
        },
      }),
    );
  });

  const editor = page.getByRole('textbox').last();
  await editor.click();
  await editor.fill('@quarter');
  await expect(page.getByRole('option', { name: /quarterly-chart\.png/ })).toBeVisible();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('listbox')).toHaveCount(0);

  const mention = editor.locator('[data-type="mention"][data-mention-kind="file"]');
  await expect(mention).toHaveCount(1);
  await expect(mention).toHaveAttribute('data-id', '/workspace/reports/quarterly-chart.png');
  await editor.press('End');
  await page.keyboard.type('inspect chart');

  // Switch into a session and back Home -> draft JSON doc restores mention attrs faithfully
  await installConversation(page, historyMessages(1, 3));
  await expect(page.locator('[data-type="mention"]')).toHaveCount(0);

  await page.evaluate(async () => {
    const { store } = await import(
      new URL('/src/renderer/store/index.ts', window.location.href).href
    );
    const { clearCurrentSession } = await import(
      new URL('/src/renderer/store/slices/coworkSlice.ts', window.location.href).href
    );
    store.dispatch(clearCurrentSession());
  });

  const restoredMention = page
    .getByRole('textbox')
    .last()
    .locator('[data-type="mention"][data-mention-kind="file"]');
  await expect(restoredMention).toHaveCount(1);
  await expect(restoredMention).toHaveAttribute(
    'data-id',
    '/workspace/reports/quarterly-chart.png',
  );
  await expect(page.getByRole('textbox').last()).toContainText('inspect chart');
  expect(errors).toEqual([]);
});

test('decodes markdown and artifact panel images cleanly and recovers on retry', async ({
  page,
  baseURL,
}) => {
  const errors = [];
  attachConsoleGuards(page, errors, 'images');
  const tinyPng = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAEklEQVR42mP8z8DwHwMhwAQAF3AE/eS1Q7cAAAAASUVORK5CYII=',
    'base64',
  );
  let allowInline = false;
  await page.route('**/preview-chart.png*', async route => {
    if (!allowInline) {
      await route.fulfill({ status: 404, contentType: 'text/plain', body: 'not found' });
      return;
    }
    await route.fulfill({ status: 200, contentType: 'image/png', body: tinyPng });
  });

  await home(page, baseURL, previewSearch());
  const artifactDataUrl = `data:image/png;base64,${tinyPng.toString('base64')}`;
  await installConversation(
    page,
    [
      { id: 'u-img', type: 'user', content: 'Generate chart', timestamp: 3000 },
      {
        id: 'a-img',
        type: 'assistant',
        content: 'Here is the chart:\n\n![Chart](https://preview.local/preview-chart.png)',
        timestamp: 3001,
      },
    ],
    [
      {
        id: 'art-img-1',
        type: 'image',
        title: 'chart.png',
        content: artifactDataUrl,
        messageId: 'a-img',
        createdAt: 3002,
      },
    ],
  );

  // First inline fetch fails -> retry button visible -> flip flag and recover image decode
  const retryButton = page
    .locator('[data-turn-id] button')
    .filter({ hasText: /Retry|重试/ })
    .first();
  await expect(retryButton).toBeVisible();
  errors.length = 0;
  allowInline = true;
  await retryButton.click();

  const inlineImg = page.locator('[data-turn-id] img').first();
  await expect
    .poll(() => inlineImg.evaluate(img => img.complete && img.naturalWidth))
    .toBeGreaterThan(0);

  // Artifact panel also decodes the generated image cleanly
  const artifactToggle = page
    .locator('button[aria-label]')
    .filter({ has: page.locator('svg') })
    .first();
  await page.evaluate(async () => {
    const { store } = await import(
      new URL('/src/renderer/store/index.ts', window.location.href).href
    );
    const { togglePanel } = await import(
      new URL('/src/renderer/store/slices/artifactSlice.ts', window.location.href).href
    );
    store.dispatch(togglePanel());
  });
  void artifactToggle;
  const panelImg = page
    .locator('aside img, [data-artifact-panel] img, img[alt="chart.png"]')
    .first();
  await expect
    .poll(() => panelImg.evaluate(img => img.complete && img.naturalWidth))
    .toBeGreaterThan(0);
  expect(errors).toEqual([]);
});
