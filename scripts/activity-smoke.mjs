import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import headless from '@xterm/headless';
import { AgentActivity, nativeAgentWorking } from '../apps/server/src/agentActivity.ts';

for (const line of [
  '• Implementing live busy detection (54s • esc to interrupt)',
  '✻ Thinking… (54s · esc to interrupt)',
  '✢ Running tests (esc to interrupt · 3 tools)',
]) assert.equal(nativeAgentWorking([line]), true, line);
for (const line of ['running', 'Ask Codex to do anything', '✻ Worked for 54s · done',
  '▸ Worked for 54s • 17:15', 'Use esc to interrupt', '> echo "• Thinking (esc to interrupt)"', '']) {
  assert.equal(nativeAgentWorking([line]), false, line);
}
assert.equal(nativeAgentWorking(['• Working (esc to interrupt)', 'Would you like to run the following command?']), false);
assert.equal(nativeAgentWorking(['✻ Thinking… (esc to interrupt)', 'Do you want to proceed?', '❯ 1. Yes']), false);

const screen = new headless.Terminal({ cols: 40, rows: 10, scrollback: 1000, allowProposedApi: true });
let reads = 0;
const wrappedScreen = { get rows() { return screen.rows; }, get buffer() {
  const buffer = screen.buffer.active;
  return { active: { baseY: buffer.baseY, getLine(row) { reads++; return buffer.getLine(row); } } };
} };
const changes = [], activity = new AgentActivity(wrappedScreen, (working) => changes.push(working));
const write = (data) => new Promise((resolve) => screen.write(data, resolve));
const settle = () => new Promise((resolve) => setTimeout(resolve, 310));
try {
  await write('\x1b[?1049h• Implementing a long sample change (54s • esc to interrupt)\r\n› ');
  for (let i = 0; i < 1000; i++) activity.output();
  await settle();
  assert.deepEqual(changes, [true], 'wrapped native status detected after ANSI parsing');
  assert.equal(reads, screen.rows, 'a burst of 1000 chunks reads one bounded screen');
  for (let i = 0; i < 1000; i++) activity.output();
  await settle();
  assert.deepEqual(changes, [true], 'steady output sends no repeated working event');
  const idleReads = reads;
  await settle(); assert.equal(reads, idleReads, 'no polling when there is no output');
  await write('\x1b[2J\x1b[H✻ Worked for 54s · done\r\n› ');
  activity.output(); await settle(); assert.deepEqual(changes, [true, false]);
  await write('\x1b[2J\x1b[H• Working (esc to interrupt)\r\n› ');
  activity.output(); await settle(); assert.equal(changes.at(-1), true);
  activity.output(); activity.dispose(); assert.equal(changes.at(-1), false, 'exit/reset clears activity immediately');
  const disposedReads = reads;
  await settle(); assert.equal(reads, disposedReads, 'dispose cancels pending work');
} finally { activity.dispose(); screen.dispose(); }

const history = new headless.Terminal({ cols: 80, rows: 10, scrollback: 1000, allowProposedApi: true });
const historyChanges = [], historyActivity = new AgentActivity(history, (working) => historyChanges.push(working));
try {
  await new Promise((resolve) => history.write('• Previous work (esc to interrupt)\r\n' + 'Completed output\r\n'.repeat(100) + 'Ask Codex to do anything', resolve));
  assert.ok(history.buffer.active.baseY > history.rows);
  historyActivity.output(); await settle();
  assert.deepEqual(historyChanges, [], 'old status lines in scrollback never mean current work');
} finally { historyActivity.dispose(); history.dispose(); }

const lines = Array.from({ length: 80 }, () => 'Normal output '.repeat(17).slice(0, 240));
const nativeScreen = new headless.Terminal({ cols: 80, rows: 10, scrollback: 1000, allowProposedApi: true });
let nativeReads = 0, nativeBusy = true;
const nativeChanges = [], nativeActivity = new AgentActivity(nativeScreen, (busy) => nativeChanges.push(busy), () => { nativeReads++; return nativeBusy; });
try {
  for (let i = 0; i < 1000; i++) nativeActivity.output();
  await settle(); assert.equal(nativeReads, 1); assert.deepEqual(nativeChanges, [true]);
  await settle(); assert.equal(nativeReads, 1, 'native metadata is never polled without output');
  nativeBusy = false; nativeActivity.output(); await settle(); assert.deepEqual(nativeChanges, [true, false]);
  nativeActivity.output(); nativeActivity.dispose(); await settle(); assert.equal(nativeReads, 2, 'dispose cancels pending native metadata reads');
} finally { nativeActivity.dispose(); nativeScreen.dispose(); }
lines[78] = '• Implementing sample changes (54s • esc to interrupt)';
const start = performance.now();
for (let i = 0; i < 10000; i++) assert.equal(nativeAgentWorking(lines), true);
console.log(`Activity detection passed: native working/idle/approval, wrapped ANSI screen, output coalescing, no idle polling, transition-only notifications and disposal. 10,000 maximum-size screen classifications: ${(performance.now() - start).toFixed(1)}ms. No model calls.`);
