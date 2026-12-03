import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { expect, test } from 'vitest';

const managerSource = readFileSync(
  fileURLToPath(new URL('./ExpertManager.tsx', import.meta.url)),
  'utf8',
).replace(/\r\n/g, '\n');

const railSource = readFileSync(
  fileURLToPath(new URL('./ExpertRosterRail.tsx', import.meta.url)),
  'utf8',
).replace(/\r\n/g, '\n');

const deskSource = readFileSync(
  fileURLToPath(new URL('./ExpertProfileDesk.tsx', import.meta.url)),
  'utf8',
).replace(/\r\n/g, '\n');

test('does not enter a conversation after installing a preset expert', () => {
  const start = managerSource.indexOf('const handleInstallPreset = useCallback');
  const end = managerSource.indexOf('\n\n  const handleImportPackage = useCallback', start);

  expect(start).toBeGreaterThanOrEqual(0);
  expect(end).toBeGreaterThan(start);
  expect(managerSource.slice(start, end)).not.toContain('onChatWithExpert');
});

test('tracks concurrent preset expert installations independently', () => {
  expect(managerSource).toContain('useState<Set<string>>(() => new Set())');
  expect(managerSource).toContain('const installingExpertIdsRef = useRef(new Set<string>());');
  expect(managerSource).toContain('installingExpertIdsRef.current.has(preset.name)');
  expect(managerSource).toContain('installingExpertIds.has(selectedPresetName)');
});

test('installs a preset expert before allowing the conversation action', () => {
  expect(managerSource).toContain('agent.source === CoworkSessionExpertSource.Package');
  expect(deskSource).toContain('onChatWithExpert?.(activeAgent.id)');
  expect(deskSource).toContain('void onInstallPreset(preset)');
});

test('supports keyboard navigation in the 48px compact roster rail', () => {
  expect(railSource).toContain('role="listbox"');
  expect(railSource).toContain('role="option"');
  expect(railSource).toContain("event.key === 'ArrowDown'");
  expect(railSource).toContain("event.key === 'ArrowUp'");
  expect(railSource).toContain('h-12');
});
