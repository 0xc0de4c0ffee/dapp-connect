import { expect, test } from 'bun:test';
import { DebugRecorder, emitDebug } from '../../src/common/debug.ts';

test('debug recorder is explicit, bounded, immutable, and isolated from handlers', () => {
  const recorder = new DebugRecorder(2);
  emitDebug(undefined, 'test', 'disabled', { secret: 'not recorded' });
  emitDebug(recorder.handler, 'test', 'first', { count: 1 });
  emitDebug(recorder.handler, 'test', 'second', { count: 2 }, 'info');
  emitDebug(recorder.handler, 'test', 'third');
  const snapshot = recorder.snapshot();
  expect(snapshot.map((event) => event.action)).toEqual(['second', 'third']);
  expect(snapshot[0]!.level).toBe('info');
  expect(Object.isFrozen(snapshot)).toBe(true);
  expect(Object.isFrozen(snapshot[0])).toBe(true);
  expect(Object.isFrozen(snapshot[0]!.details)).toBe(true);
  expect(() => new DebugRecorder(0)).toThrow('limit');
  expect(() => emitDebug(() => { throw new Error('debug failed'); }, 'test', 'safe')).not.toThrow();
  recorder.clear();
  expect(recorder.snapshot()).toEqual([]);
});
