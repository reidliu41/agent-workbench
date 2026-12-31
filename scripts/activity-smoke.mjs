import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import headless from '@xterm/headless';
import Database from 'better-sqlite3';
import { CodexTurnActivity } from '../packages/core/src/integrations/codexTurnActivity.ts';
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
const details = [], changes = [], activity = new AgentActivity(wrappedScreen, (working) => changes.push(working), undefined, state => details.push(state));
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
  assert.deepEqual(details, ['working', 'finished', 'working']);
  await write('\x1b[2J\x1b[H✻ Worked for 1s · done\r\n✻ Worked for 2s · done\r\n› ');
  activity.output(); await settle();
  await write('\r\n✻ Thinking… (esc to interrupt)');
  activity.output(); await settle();
  await write('\r\x1b[2K');
  activity.output(); await settle();
  assert.deepEqual(details.slice(-2), ['working', 'idle'], 'old visible footers never complete an interrupted turn');
  await write('\x1b[2J\x1b[H• Thinking (esc to interrupt)');
  activity.output(); await settle();
  await write('\x1b[2J\x1b[H▸ Worked for 2m 3s • 8:43 PM');
  activity.output(); await settle();
  assert.deepEqual(details.slice(-2), ['working', 'finished'], 'Codex without OSC can report a new explicit completion footer');
  await write('\r\n✻ Thinking… (esc to interrupt)');
  activity.output(); await settle();
  activity.output(); activity.dispose(); assert.equal(changes.at(-1), false, 'exit/reset clears activity immediately');
  const disposedReads = reads;
  await settle(); assert.equal(reads, disposedReads, 'dispose cancels pending work');
} finally { activity.dispose(); screen.dispose(); }

// A private parser and state per Codex PTY. The first real signal supersedes
// any previously scheduled screen read, including when a dialog hides activity.
const codex = new headless.Terminal({ cols: 90, rows: 12, allowProposedApi: true });
const phases = [], states = [], observed = new AgentActivity(codex, value => states.push(value), undefined, state => phases.push(state));
observed.watchCodex();
const draw = async text => {
  await new Promise(resolve => codex.write(text, resolve));
  observed.output();
};
const osc = state => '\x1b]7501;state=' + state + ':app=codex\x1b\\';
try {
  await draw('• Working (esc to interrupt)');
  await settle();
  assert.deepEqual(states, [true], 'older Codex without OSC uses the live status line');
  await draw(osc('idle') + '\x1b[2J\x1b[H\x1b]7501;state=work');
  await draw('ing:app=codex\x07');
  await draw('  >_ Session status\r\n  esc close' + osc('working'));
  await settle();
  assert.deepEqual(states, [true, false, true], 'split OSC and a status overlay preserve the active turn');
  await draw('state=done:app=codex\x1b]7501;state=done:app=other\x07');
  assert.equal(states.at(-1), true, 'unrelated text and other applications cannot clear a turn');
  await draw('\x1b]7501;state=blocked:app=codex:kind=permission\x07');
  await draw(osc('working') + osc('done') + '• Old status (esc to interrupt)');
  await settle();
  assert.deepEqual(states, [true, false, true, false, true, false], 'blocked and done clear activity despite stale text');
  assert.deepEqual(phases.slice(-3), ['approval', 'working', 'finished']);
  await draw(osc('working'));
  observed.dispose();
  await draw(osc('working'));
  assert.deepEqual(states.slice(-2), [true, false], 'disposing a PTY clears activity and unregisters its signals');
} finally { observed.dispose(); codex.dispose(); }

const history = new headless.Terminal({ cols: 80, rows: 10, scrollback: 1000, allowProposedApi: true });
const historyChanges = [], historyActivity = new AgentActivity(history, (working) => historyChanges.push(working));
try {
  await new Promise((resolve) => history.write('• Previous work (esc to interrupt)\r\n' + 'Completed output\r\n'.repeat(100) + 'Ask Codex to do anything', resolve));
  assert.ok(history.buffer.active.baseY > history.rows);
  historyActivity.output(); await settle();
  assert.deepEqual(historyChanges, [], 'old status lines in scrollback never mean current work');
} finally { historyActivity.dispose(); history.dispose(); }

const lines = Array.from({ length: 80 }, () => 'Normal output '.repeat(17).slice(0, 240));
const nativeScreen = new headless.Terminal({ cols: 80, rows: 10, allowProposedApi: true });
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

// Metadata-only delivery, protected decisions, cross-device state and persistence.
const { ActivityCenter } = await import('../apps/server/src/activityCenter.ts');
const { mkdtemp, readFile, rm, stat } = await import('node:fs/promises');
const { join } = await import('node:path');
const { tmpdir } = await import('node:os');
const dir = await mkdtemp(join(tmpdir(), 'aw-center-'));
const file = join(dir, 'store.json.activity.json');
try {
  const db = new Database(join(dir, 'thread_history_1.sqlite'));
  const tracked = new Set(['a', 'b']);
  const events = [];
  const watcher = new CodexTurnActivity(id => tracked.has(id), (id, state) => events.push([id, state]), dir);
  const pause = () => new Promise(resolve => setTimeout(resolve, 420));
  try {
    db.pragma('journal_mode = WAL');
    db.exec('CREATE TABLE thread_turns(thread_id TEXT, turn_id TEXT, status TEXT, started_at INTEGER, PRIMARY KEY(thread_id, turn_id))');
    const add = db.prepare('INSERT INTO thread_turns VALUES(?, ?, ?, unixepoch())');
    add.run('a', 'older', 'inProgress');
    add.run('a', 'old', 'completed');
    add.run('b', 'current', 'inProgress');
    db.exec("UPDATE thread_turns SET started_at=started_at-7200 WHERE thread_id='b'");
    add.run('unlisted', 'outside', 'inProgress');
    watcher.start();
    await pause();
    assert.deepEqual(events, [['b','working']], 'recover current work without replaying history or unknown threads');
    for (let i = 0; i < 30; i++) db.exec('UPDATE thread_turns SET status=status');
    await pause();
    assert.equal(events.length, 1, 'index changes without transitions do not notify');
    tracked.add('unlisted');
    watcher.start(true);
    await pause();
    assert.deepEqual(events.slice(1), [['unlisted','working']], 'newly catalogued live thread');
    db.exec("UPDATE thread_turns SET status='interrupted' WHERE thread_id='b'");
    db.exec("UPDATE thread_turns SET status='failed' WHERE thread_id='unlisted'");
    add.run('a', 'brief', 'completed');
    await pause();
    assert.deepEqual(events.slice(2), [['b','idle'], ['unlisted','failed'], ['a','finished']]);
    watcher.close();
    add.run('a', 'ignored', 'completed');
    await pause();
    assert.equal(events.length, 5);
    console.log('Codex turn activity passed: native index snapshot, new catalog entries, WAL events, deduplication, short replies, failure, interruption and shutdown.');
  } finally { watcher.close(); db.close(); }
} catch (error) { await rm(dir, {recursive: true, force: true}); throw error; }
try {
  const center = new ActivityCenter(file);
  await center.init();
  const badge = [], desktop = [], phone = [];
  const watch = (feed) => ({send: data => feed.push(JSON.parse(data).center)});
  const observer = watch(badge), reader = watch(desktop);
  center.watch(observer, 'badge');
  center.watch(reader, 'open');
  center.watch(watch(phone), 'open');
  const source = { backendId: 'codex', sessionId: 'same', title: 'Code', prompt: 'PRIVATE', command: 'PRIVATE' };
  const other = { ...source, backendId: 'claude', title: 'Review' };
  const mix = { ...source, backendId: 'brainstorm-mix', title: 'Group' };
  center.transition(source, 'working');
  for (let i = 0; i < 10_000; i++) center.transition(source, 'working');
  assert.equal(desktop.length, 2, 'unchanged activity produces no deltas');
  assert.equal(badge.length, 2, 'only one badge change for the whole turn');
  assert.deepEqual(badge.at(-1), { unread: 0, working: 1 }, 'working is visible without creating an unread item');
  center.transition(source, 'approval');
  const decision = desktop.at(-1).entries[0];
  center.transition(other, 'input');
  center.transition(mix, 'finished');
  const done = desktop.at(-1).entries[0];
  assert.deepEqual(badge.at(-1), { unread: 3, working: 0,
    codexApprovals: [{ id: decision.id, sessionId: source.sessionId }] });
  assert.ok(!JSON.stringify(badge).includes("PRIVATE"));
  center.transition(source, 'input');
  assert.deepEqual(badge.at(-1), { unread: 3, working: 0 }, 'clear a reminder even when the unread count is unchanged');
  center.transition(source, 'approval');
  const retry = desktop.at(-1).entries[0];
  assert.notEqual(retry.id, decision.id);
  assert.equal(badge.at(-1).codexApprovals[0].id, retry.id);
  center.apply({action: 'read', id: retry.id});
  center.apply({action: 'readAll'});
  assert.equal(badge.at(-1).unread, 2);
  center.apply({action: 'unread', id: done.id});
  center.apply({action: 'mute', id: retry.id});
  assert.equal(badge.at(-1).codexApprovals, undefined);
  assert.equal(badge.at(-1).unread, 2, 'same native id on a different agent remains audible');
  center.transition(source, 'working');
  assert.equal(badge.at(-1).working, 0, 'muted sessions do not pulse the global bell');
  center.transition(source, 'failed');
  assert.ok(desktop.at(-1).entries[0].muted);
  center.apply({action: 'unmute', id: decision.id});
  assert.equal(badge.at(-1).unread, 2, 'stale item does not affect replacement');
  assert.deepEqual(desktop, phone);
  assert.ok(!JSON.stringify(desktop).includes('PRIVATE'));
  center.detach(reader);
  const snapshot = () => { const feed = []; const socket = watch(feed); center.watch(socket, 'open'); center.detach(socket); return feed[0]; };
  const before = desktop.length;
  for (let i = 0; i < 120; i++) center.transition(mix, 'finished');
  assert.equal(desktop.length, before);
  assert.equal(snapshot().entries.length, 101, '100 historical entries plus an active decision');
  assert.equal(snapshot().entries[0].state, 'input');
  center.remove(mix.backendId, ['same']);
  assert.equal(snapshot().entries.length, 1);
  center.transition(source, 'failed');
  center.transition(mix, 'finished');
  center.apply({action: 'readAll'});
  await center.close();
  assert.equal((await stat(file)).mode & 0o777, 0o600);
  assert.ok(!(await readFile(file, 'utf8')).includes('PRIVATE'));
  const restored = new ActivityCenter(file);
  await restored.init();
  const entries = [];
  restored.watch(watch(entries), 'open');
  assert.deepEqual(entries[0].entries.map(e => [e.state, e.read, e.muted]), [['finished', true, false], ['failed', true, true]]);
  assert.equal(entries[0].unread, 0, 'restart drops old pending decisions');
  await restored.close();
  console.log('Activity center passed: transition-only deltas, badge isolation, device sync, mute, read state, retention, deletion and private restart recovery.');
} finally { await rm(dir, {recursive: true, force: true}); }
