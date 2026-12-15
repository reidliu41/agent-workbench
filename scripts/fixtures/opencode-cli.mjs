#!/usr/bin/env node
// Fictional native CLI; never loads a provider, user config or authentication.
import { appendFileSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
const require = createRequire(join(process.env.AGENT_WORKBENCH_TEST_MODULE_ROOT, 'package.json'));
const Database = require('better-sqlite3');
const args = process.argv.slice(2), logPath = process.env.AGENT_WORKBENCH_TEST_OPENCODE_LOG;
const log = (event) => appendFileSync(logPath, JSON.stringify(event) + '\n');
if (args.includes('--version')) { console.log('opencode v2.5.1'); process.exit(0); }
const db = new Database(process.env.OPENCODE_DB);
if (args[0] === 'session' && args[1] === 'delete') {
  const id = args[2]; log({ kind: 'delete', id, args });
  const control = JSON.parse(readFileSync(process.env.AGENT_WORKBENCH_TEST_OPENCODE_CONTROL, 'utf8'));
  if (control.refuseDelete?.includes(id)) { console.error('Native deletion refused by fixture.'); process.exit(1); }
  const ids = db.prepare('WITH RECURSIVE items(id) AS (SELECT id FROM session_v2 WHERE id=? UNION SELECT s.id FROM session_v2 s JOIN items p ON s.parent_id=p.id) SELECT id FROM items').all(id).map(row => row.id);
  db.transaction(() => { for (const target of ids) { db.prepare('DELETE FROM session_message WHERE session_id=?').run(target); db.prepare('DELETE FROM session_v2 WHERE id=?').run(target); } })();
  db.close(); console.log('Session deleted.'); process.exit(0);
}
const id = args[args.indexOf('-s') + 1];
if (!/^ses_[a-zA-Z0-9]+$/.test(id) || !args.includes('-s')) process.exit(2);
if (!db.prepare('SELECT id FROM session_v2 WHERE id=?').get(id)) db.prepare('INSERT INTO session_v2(id,directory,title,time_created,time_updated) VALUES(?,?,?,?,?)').run(id, process.cwd(), 'New OpenCode session', Date.now(), Date.now());
log({ kind: 'start', id, args, cwd: process.cwd(), cols: process.stdout.columns, rows: process.stdout.rows,
  exampleModel: process.env.OPENCODE_CONFIG_CONTENT?.includes('"model":"fixture/example"') });
process.stdout.write(`\x1b[?2004h\x1b[32mOPENCODE SESSION ${id}\x1b[0m\r\nCWD ${process.cwd()}\r\n> `);
process.stdin.setRawMode?.(true); process.stdin.resume();
let sequence = 10;
process.stdin.on('data', (data) => {
  const value = data.toString('utf8'); log({ kind: 'input', id, data: value });
  if (value.includes('\x03')) process.exit(0);
  if (value.startsWith('AW_ACTIVITY ')) {
    const state = value.slice(12).trim();
    if (state === 'noise') { process.stdout.write('\x1b[HNative repaint'); return; }
    const now = Date.now(); db.prepare('UPDATE session_v2 SET time_busy=?,time_idle=? WHERE id=?').run(state === 'idle' ? now - 10 : now, state === 'idle' ? now : now - 10, id);
    process.stdout.write(`\x1b[2J\x1b[HOPENCODE SESSION ${id}\r\n${state === 'approval' ? 'Would you like to run the following command?' : state === 'idle' ? 'Done' : 'Working on a fictional task'}\r\n> `); return;
  }
  if (value.includes('\x1b[13;2u')) { process.stdout.write('SHIFT_ENTER\r\n'); return; }
  if (value.includes('\x1b[200~')) { process.stdout.write('PASTE_REVIEW\r\n'); return; }
  if (value.endsWith('\r')) {
    const text = value.slice(0, -1), now = Date.now();
    db.prepare('INSERT INTO session_message(id,session_id,type,seq,time_created,data) VALUES(?,?,?,?,?,?)').run(`msg_${id}_${sequence}`, id, 'user', sequence++, now, JSON.stringify({ text }));
    db.prepare('UPDATE session_v2 SET time_updated=? WHERE id=?').run(now, id);
    process.stdout.write(`OPENCODE_REPLY ${text}\r\n> `);
  }
});
