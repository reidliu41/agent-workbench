import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import Database from 'better-sqlite3';
import headless from '@xterm/headless';
import { CodexTurnActivity } from '../packages/core/src/integrations/codexTurnActivity.ts';
import { ActivityCenter } from '../apps/server/src/activityCenter.ts';
import { AgentActivity, nativeAgentWorking } from '../apps/server/src/agentActivity.ts';
import { attachBrainstormActivity } from '../apps/server/src/brainstormActivity.ts';
import { EventBus } from '../packages/core/src/events/eventBus.ts';
import { WorkbenchOrchestrator } from '../packages/core/src/orchestrator/workbenchOrchestrator.ts';
import { LocalStore } from '../packages/core/src/storage/localStore.ts';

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

const codex = new headless.Terminal({ cols: 90, rows: 12, allowProposedApi: true });
const phases = [], states = [], observed = new AgentActivity(codex, value => states.push(value), undefined, state => phases.push(state));
observed.watchCodex();
const draw = async text => { await new Promise(resolve => codex.write(text, resolve)); };
const osc = state => `\x1b]7501;state=${state}:app=codex\x07`;
try {
  await draw(osc('working')); await settle();
  await draw('\x1b]7501;state=blocked:app=codex:kind=permission\x07'); await settle();
  await draw(osc('working')); await settle();
  await draw(osc('done')); await settle();
  await draw('\x1b]7501;state=blocked:app=codex:kind=question\x07'); await settle();
  await draw(osc('error')); await settle();
  assert.deepEqual(states, [true, false, true, false], 'Codex OSC transitions update working state only on boolean changes');
  assert.deepEqual(phases, ['working', 'approval', 'working', 'finished', 'input', 'failed']);
  observed.dispose();
  assert.equal(phases.at(-1), 'idle', 'dispose clears the live state');
} finally { observed.dispose(); codex.dispose(); }

const lines = Array.from({ length: 80 }, () => 'Normal output '.repeat(17).slice(0, 240));
lines[78] = '• Implementing sample changes (54s • esc to interrupt)';
const start = performance.now();
for (let i = 0; i < 10000; i++) assert.equal(nativeAgentWorking(lines), true);
console.log(`Activity detection passed: native working/idle/approval, wrapped ANSI screen, output coalescing, no idle polling, transition-only notifications and disposal. 10,000 maximum-size screen classifications: ${(performance.now() - start).toFixed(1)}ms. No model calls.`);

const { lstat, mkdir, mkdtemp, readFile, rm, stat, symlink } = await import('node:fs/promises');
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
    assert.deepEqual(events, [['b', 'working']], 'recover current work without replaying history or unknown threads');
    for (let i = 0; i < 30; i++) db.exec('UPDATE thread_turns SET status=status');
    await pause();
    assert.equal(events.length, 1, 'index changes without transitions do not notify');
    tracked.add('unlisted');
    watcher.start(true);
    await pause();
    assert.deepEqual(events.slice(1), [['unlisted', 'working']], 'newly catalogued live thread');
    db.exec("UPDATE thread_turns SET status='interrupted' WHERE thread_id='b'");
    db.exec("UPDATE thread_turns SET status='failed' WHERE thread_id='unlisted'");
    add.run('a', 'brief', 'completed');
    await pause();
    assert.deepEqual(events.slice(2), [['b', 'idle'], ['unlisted', 'failed'], ['a', 'finished']]);
    watcher.close();
    add.run('a', 'ignored', 'completed');
    await pause();
    assert.equal(events.length, 5);
    console.log('Codex turn activity passed: native index snapshot, new catalog entries, WAL events, deduplication, short replies, failure, interruption and shutdown.');
  } finally { watcher.close(); db.close(); }

  const symlinkDir = join(dir, 'codex-symlink');
  await mkdir(symlinkDir);
  const target = join(dir, 'codex-target.sqlite');
  const targetDb = new Database(target);
  try {
    targetDb.exec('CREATE TABLE thread_turns(thread_id TEXT, turn_id TEXT, status TEXT, started_at INTEGER, PRIMARY KEY(thread_id, turn_id))');
    targetDb.prepare('INSERT INTO thread_turns VALUES(?, ?, ?, unixepoch())').run('symlinked', 'turn', 'inProgress');
  } finally { targetDb.close(); }
  const linked = join(symlinkDir, 'thread_history_1.sqlite');
  const symlinkEvents = [];
  const symlinkWatcher = new CodexTurnActivity(
    id => id === 'symlinked',
    (id, state) => symlinkEvents.push([id, state]),
    symlinkDir,
  );
  try {
    symlinkWatcher.start();
    await symlink(target, linked);
    symlinkWatcher.start(true);
    await new Promise(resolve => setTimeout(resolve, 420));
    assert.deepEqual(symlinkEvents, [], 'a symlinked Codex index is refused without reading its target');
    assert.equal((await lstat(linked)).isSymbolicLink(), true, 'the refused index link is left untouched');
    console.log('Codex symlink activity passed: a linked index is refused fail-closed instead of following the target.');
  } finally { symlinkWatcher.close(); }
} catch (error) {
  await rm(dir, { recursive: true, force: true });
  throw error;
}

try {
  const center = new ActivityCenter(file);
  await center.init();
  const badge = [], desktop = [], phone = [];
  const watch = (feed) => ({ send: data => feed.push(JSON.parse(data).center) });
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
  assert.deepEqual(badge.at(-1), { unread: 3, working: 0 });
  center.apply({ action: 'read', id: decision.id });
  center.apply({ action: 'readAll' });
  assert.equal(badge.at(-1).unread, 2);
  center.apply({ action: 'unread', id: done.id });
  center.apply({ action: 'mute', id: decision.id });
  assert.equal(badge.at(-1).unread, 2, 'same native id on a different agent remains audible');
  center.transition(source, 'working');
  assert.equal(badge.at(-1).working, 0, 'muted sessions do not pulse the global bell');
  center.transition(source, 'failed');
  assert.ok(desktop.at(-1).entries[0].muted);
  center.apply({ action: 'unmute', id: decision.id });
  assert.equal(badge.at(-1).unread, 2, 'stale item does not affect replacement');
  assert.deepEqual(desktop, phone);
  assert.ok(!JSON.stringify(desktop).includes('PRIVATE'));
  center.detach(reader);
  const snapshot = () => {
    const feed = [];
    const socket = watch(feed);
    center.watch(socket, 'open');
    center.detach(socket);
    return feed[0];
  };
  const before = desktop.length;
  for (let i = 0; i < 120; i++) center.transition(mix, 'finished');
  assert.equal(desktop.length, before);
  assert.equal(snapshot().entries.length, 101, '100 historical entries plus an active decision');
  assert.equal(snapshot().entries[0].state, 'input');
  center.remove(mix.backendId, ['same']);
  assert.equal(snapshot().entries.length, 1);
  center.transition(source, 'failed');
  center.transition(mix, 'finished');
  center.apply({ action: 'readAll' });
  await center.close();
  assert.equal((await stat(file)).mode & 0o777, 0o600);
  assert.ok(!(await readFile(file, 'utf8')).includes('PRIVATE'));
  const restored = new ActivityCenter(file);
  await restored.init();
  const entries = [];
  restored.watch(watch(entries), 'open');
  assert.deepEqual(entries[0].entries.map(entry => [entry.state, entry.read, entry.muted]), [['finished', true, false], ['failed', true, true]]);
  assert.equal(entries[0].unread, 0, 'restart drops old pending decisions');
  await restored.close();
  console.log('Activity center passed: transition-only deltas, badge isolation, device sync, mute, read state, retention, deletion and private restart recovery.');

  const mixFile = join(dir, 'brainstorm.activity.json');
  const mixCenter = new ActivityCenter(mixFile);
  await mixCenter.init();
  const mixBadges = [], mixEntries = [];
  mixCenter.watch(watch(mixBadges), 'badge');
  mixCenter.watch(watch(mixEntries), 'open');
  const bus = new EventBus();
  const mixTask = {
    id: 'mix-1',
    projectId: 'project-1',
    backendId: 'brainstorm-mix',
    title: 'Seeded Brainstorm',
    prompt: '',
    status: 'running',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  };
  const mixActivity = attachBrainstormActivity({
    eventBus: bus,
    center: mixCenter,
    listTasks: async () => [mixTask],
  });
  const startMixRound = () => bus.publishEvent({
    type: 'brainstorm.round.started',
    taskId: mixTask.id,
    roundId: 'round-1',
    prompt: 'Compare approaches',
    participants: [],
    contextSummary: '',
    timestamp: new Date().toISOString(),
  });
  const mixSnapshot = () => {
    const feed = [];
    const socket = watch(feed);
    mixCenter.watch(socket, 'open');
    mixCenter.detach(socket);
    return feed[0];
  };
  try {
    await mixActivity.seed();
    startMixRound();
    assert.equal(mixBadges.at(-1).working, 1, 'a brainstorm round starts working activity');
    assert.equal(mixEntries.at(-1).entries[0].title, 'Seeded Brainstorm', 'startup seeding preserves the existing task title');
    bus.publishEvent({ type: 'task.finished', taskId: mixTask.id, status: 'cancelled', timestamp: new Date().toISOString() });
    assert.equal(mixBadges.at(-1).working, 0, 'a cancelled task.finished clears working activity');
    startMixRound();
    assert.equal(mixBadges.at(-1).working, 1);
    bus.publishTask({ ...mixTask, status: 'cancelled' });
    assert.equal(mixBadges.at(-1).working, 0, 'a cancelled task.updated clears working activity before task.finished');
    startMixRound();
    assert.equal(mixBadges.at(-1).working, 0, 'a stale round start after a cancelled task update never raises working activity');
    bus.publishEvent({ type: 'turn.finished', taskId: mixTask.id, status: 'completed', timestamp: new Date().toISOString() });
    assert.equal(mixBadges.at(-1).working, 0, 'a completed turn finishes working activity');
    bus.publishTask({ ...mixTask, status: 'running' });
    startMixRound();
    assert.equal(mixBadges.at(-1).working, 1, 'a fresh running task update lets a new round raise working activity');
    bus.publishEvent({ type: 'turn.finished', taskId: mixTask.id, status: 'completed', timestamp: new Date().toISOString() });
    assert.equal(mixBadges.at(-1).working, 0, 'a restarted round still finishes working activity');
    mixActivity.forget(mixTask.id);
    assert.equal(mixEntries.at(-1).removed.length, 2, 'deleting a brainstorm task clears all of its activity entries');
    assert.equal(mixSnapshot().entries.filter(entry => entry.sessionId === mixTask.id).length, 0, 'deleting a brainstorm task leaves zero entries in the center');
    startMixRound();
    assert.equal(mixBadges.at(-1).working, 0, 'a stale round start after deletion never resurrects working activity');
    assert.equal(mixSnapshot().entries.filter(entry => entry.sessionId === mixTask.id).length, 0, 'a stale round start after deletion never resurrects the activity entry');
  } finally {
    mixActivity.stop();
    await mixCenter.close();
  }
  console.log('Brainstorm activity passed: startup task seeding, round working state, cancelled task.finished and task.updated, stale round starts after cancellation or deletion, restarted rounds, completed turns and task deletion cleanup.');

  // Regression: a brainstorm round stopped or deleted while its project context
  // still loads must never emit a stale brainstorm.round.started. Participant
  // CLIs are stubbed so the live control round stays hermetic.
  process.env.CLAUDE_CODE_COMMAND = 'true';
  process.env.CODEX_CLI_COMMAND = 'true';
  process.env.GEMINI_CLI_COMMAND = 'true';
  const raceDir = join(dir, 'brainstorm-race');
  await mkdir(raceDir, { recursive: true });
  const raceBus = new EventBus();
  const raceEvents = [];
  raceBus.onMessage(message => {
    if (message.type === 'event' && message.event) raceEvents.push(message.event);
  });
  let releaseContext;
  const contextGate = new Promise(resolve => { releaseContext = resolve; });
  const raceStore = new LocalStore(join(raceDir, 'store.json'));
  const raceOrchestrator = new WorkbenchOrchestrator({
    store: raceStore,
    git: {
      currentBranch: async () => {
        await contextGate;
        return 'main';
      },
      statusPorcelain: async () => '',
    },
    eventBus: raceBus,
    backends: [],
    worktreeRoot: join(raceDir, 'worktrees'),
  });
  await raceOrchestrator.init();
  const raceCenter = new ActivityCenter(join(raceDir, 'brainstorm.activity.json'));
  await raceCenter.init();
  const raceBadges = [];
  raceCenter.watch(watch(raceBadges), 'badge');
  const raceActivity = attachBrainstormActivity({
    eventBus: raceBus,
    center: raceCenter,
    listTasks: () => raceStore.listTasks(),
  });
  const raceSnapshot = () => {
    const feed = [];
    const socket = watch(feed);
    raceCenter.watch(socket, 'open');
    raceCenter.detach(socket);
    return feed[0];
  };
  const waitFor = async (check, label) => {
    for (let attempt = 0; attempt < 100; attempt += 1) {
      if (await check()) return;
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    throw new Error(label);
  };
  try {
    await raceActivity.seed();
    const raceNow = new Date().toISOString();
    const raceProject = await raceStore.upsertProject({
      id: 'race-project',
      name: 'Race',
      path: raceDir,
      defaultBranch: 'main',
      createdAt: raceNow,
      updatedAt: raceNow,
    });
    const raceTask = (id, title) => raceStore.upsertTask({
      id,
      projectId: raceProject.id,
      backendId: 'brainstorm-mix',
      title,
      prompt: '',
      status: 'created',
      brainstorm: {
        contextPolicy: 'project_overview',
        participants: [{ enabled: true, id: 'claude', label: 'Claude Code', order: 10, role: 'Second opinion.' }],
        roundCount: 0,
        transcriptPath: join(raceDir, `${id}-transcript.md`),
      },
      createdAt: raceNow,
      updatedAt: raceNow,
    });
    const cancelledTask = await raceTask('race-cancelled', 'Race Cancelled');
    const deletedTask = await raceTask('race-deleted', 'Race Deleted');
    const controlTask = await raceTask('race-control', 'Race Control');

    await raceOrchestrator.sendSessionMessage(cancelledTask.id, 'first prompt');
    await raceOrchestrator.sendSessionMessage(deletedTask.id, 'second prompt');
    await raceOrchestrator.stopTask(cancelledTask.id);
    await raceOrchestrator.deleteSession(deletedTask.id);
    raceActivity.forget(deletedTask.id);
    releaseContext();
    await raceOrchestrator.sendSessionMessage(controlTask.id, 'control prompt');
    await waitFor(() => raceEvents.some(event => event.type === 'turn.finished' && event.taskId === controlTask.id && event.status === 'completed'), 'control round never finished');
    assert.ok(raceBadges.some(state => state.working === 1), 'a live brainstorm round still raises working activity');
    assert.equal(raceBadges.at(-1).working, 0, 'a finished brainstorm round clears working activity');
    assert.ok(raceBadges.every(state => state.working <= 1), 'only the live control round may raise working activity');
    assert.deepEqual(
      raceEvents.filter(event => event.type === 'brainstorm.round.started').map(event => event.taskId),
      [controlTask.id],
      'only the live control round emitted brainstorm.round.started',
    );
    assert.equal((await raceOrchestrator.listEvents(cancelledTask.id)).filter(event => event.type === 'brainstorm.round.started').length, 0, 'a round cancelled while loading project context never emits brainstorm.round.started');
    assert.equal((await raceOrchestrator.listEvents(deletedTask.id)).filter(event => event.type === 'brainstorm.round.started').length, 0, 'a round deleted while loading project context never emits brainstorm.round.started');
    assert.equal(raceSnapshot().entries.filter(entry => entry.sessionId === cancelledTask.id || entry.sessionId === deletedTask.id).length, 0, 'a round cancelled or deleted while loading project context never raises activity');
  } finally {
    raceActivity.stop();
    await raceCenter.close();
  }
  console.log('Brainstorm early-cancel race passed: cancelling or deleting a round while its project context loads never emits a stale round start or raises activity, while live rounds still work.');

  const hermesFile = join(dir, 'hermes.activity.json');
  const escapeControl = String.fromCharCode(27);
  const hermes = new ActivityCenter(hermesFile);
  await hermes.init();
  hermes.watch(watch([]), 'open');
  hermes.transition({ backendId: 'hermes', profile: 'work', sessionId: 'shared', title: 'Work profile' }, 'working');
  hermes.transition({ backendId: 'hermes', profile: 'personal', sessionId: 'shared', title: 'Personal profile' }, 'approval');
  hermes.transition({ backendId: 'hermes', profile: 'unsafe..profile', sessionId: 'shared', title: 'Invalid' }, 'working');
  hermes.transition({ backendId: 'hermes', profile: 'noisy', sessionId: 'unsafe', title: `A${escapeControl}[31m${'x'.repeat(500)}` }, 'finished');
  hermes.transition({ backendId: 'hermes', profile: 'work', sessionId: 'shared', title: 'Work profile' }, 'finished');
  hermes.transition({ backendId: 'hermes', profile: 'personal', sessionId: 'shared', title: 'Personal profile' }, 'finished');
  const hermesSnapshot = () => {
    const feed = [];
    const socket = watch(feed);
    hermes.watch(socket, 'open');
    hermes.detach(socket);
    return feed[0];
  };
  const hermesEntries = hermesSnapshot().entries;
  assert.equal(hermesEntries.length, 3, 'Hermes profile scopes are independent and invalid profiles are ignored');
  const noisy = hermesEntries.find(entry => entry.profile === 'noisy');
  assert.ok(noisy);
  assert.ok(noisy.title.length <= 200 && !noisy.title.includes(escapeControl), 'activity titles are bounded metadata, never terminal controls');
  await hermes.close();
  const restoredHermes = new ActivityCenter(hermesFile);
  await restoredHermes.init();
  const restoredFeed = [];
  restoredHermes.watch(watch(restoredFeed), 'open');
  assert.deepEqual(new Set(restoredFeed[0].entries.map(entry => entry.profile)), new Set(['work', 'personal', 'noisy']), 'Hermes profiles persist independently');
  restoredHermes.remove('hermes', ['shared'], 'work');
  const remaining = [];
  restoredHermes.watch(watch(remaining), 'open');
  assert.deepEqual(remaining[0].entries.map(entry => entry.profile), ['personal', 'noisy'], 'profile-aware deletion leaves other Hermes profiles');
  await restoredHermes.close();
  console.log('Activity center Hermes passed: profile-scoped identity, metadata bounds, control-character removal, persistence and profile-aware deletion.');
} finally {
  await rm(dir, { recursive: true, force: true });
}
