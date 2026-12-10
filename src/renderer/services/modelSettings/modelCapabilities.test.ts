// @vitest-environment jsdom
import { expect, test } from 'vitest';
import { AISphereModelRuntimeStatus } from '../../../shared/aisphere';
import { toModelPickerItem } from './modelCapabilities';

test('only models explicitly reported as running are selectable', () => {
  const model = { id: 'org/model', name: 'Model' };
  expect(
    toModelPickerItem({ ...model, runtimeStatus: AISphereModelRuntimeStatus.Running }).disabled,
  ).toBe(false);
  expect(
    toModelPickerItem({ ...model, runtimeStatus: AISphereModelRuntimeStatus.Stopped }),
  ).toMatchObject({ disabled: true, statusLabel: '未运行' });
  expect(
    toModelPickerItem({ ...model, runtimeStatus: AISphereModelRuntimeStatus.Unknown }).disabled,
  ).toBe(true);
  expect(toModelPickerItem(model).disabled).toBe(false);
});
