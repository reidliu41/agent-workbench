import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import Database from 'better-sqlite3';
import { WebSocket } from 'ws';
import { createWorkbenchServer } from '../apps/server/src/index.ts';
import { findOpenCodeSession, listOpenCodeSessions, listOpenCodeSessionQuestions } from '../packages/core/src/integrations/opencodeSessions.ts';

const root = await mkdtemp(join(tmpdir(), 'aw-opencode-smoke-')), project = join(root, 'original project'), second = join(root, 'second project');
const dbPath = join(root, 'opencode.db'), logPath = join(root, 'events.jsonl'), controlPath = join(root, 'control.json');
const envKeys = ['OPENCODE_DB','OPENCODE_CLI_COMMAND','OPENCODE_CONFIG_DIR','AGENT_WORKBENCH_TEST_MODULE_ROOT','AGENT_WORKBENCH_TEST_OPENCODE_LOG','AGENT_WORKBENCH_TEST_OPENCODE_CONTROL','CODEX_HOME','CLAUDE_CONFIG_DIR','CODEX_CLI_COMMAND','CLAUDE_CODE_COMMAND'];
const beforeEnv = Object.fromEntries(envKeys.map(key => [key, process.env[key]]));
const id = n => 'ses_' + String(n).padStart(26, '0');
let db, server; const sockets = [];
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
async function wait(check, label) { for (let i=0;i<200;i++) { if (await check()) return; await delay(30); } throw new Error('Timed out: '+label); }
try {
  await mkdir(project); await mkdir(second); await writeFile(join(project,'preserve.txt'),'Keep this project file.');
  const command = join(root,'fake opencode'); await writeFile(command, await readFile(new URL('./fixtures/opencode-cli.mjs',import.meta.url)),{mode:0o755});
  await writeFile(logPath,''); await writeFile(controlPath,'{}');
  Object.assign(process.env, { OPENCODE_DB:dbPath, OPENCODE_CLI_COMMAND:command, OPENCODE_CONFIG_DIR:join(root,'opencode-profile'), AGENT_WORKBENCH_TEST_MODULE_ROOT:dirname(dirname(fileURLToPath(import.meta.url))),
    AGENT_WORKBENCH_TEST_OPENCODE_LOG:logPath, AGENT_WORKBENCH_TEST_OPENCODE_CONTROL:controlPath, CODEX_HOME:join(root,'codex-profile'), CLAUDE_CONFIG_DIR:join(root,'claude-profile'), CODEX_CLI_COMMAND:join(root,'unavailable-codex'), CLAUDE_CODE_COMMAND:join(root,'unavailable-claude') });
  db = new Database(dbPath); db.pragma('journal_mode=WAL');
  db.exec('CREATE TABLE session_v2(id TEXT PRIMARY KEY,parent_id TEXT,directory TEXT,title TEXT,time_created INTEGER,time_updated INTEGER,time_archived INTEGER,time_busy INTEGER,time_idle INTEGER); CREATE INDEX session_parent_updated ON session_v2(parent_id,time_updated); CREATE TABLE session_message(id TEXT PRIMARY KEY,session_id TEXT,type TEXT,seq INTEGER,time_created INTEGER,data TEXT); CREATE INDEX message_session_type ON session_message(session_id,type,seq);');
  const insert = db.prepare('INSERT INTO session_v2(id,parent_id,directory,title,time_created,time_updated,time_archived) VALUES(?,?,?,?,?,?,?)');
  for (const [n,parent,archived] of [[1,null,null],[2,null,null],[3,null,null],[4,id(1),null],[5,null,123]]) insert.run(id(n),parent,n===2?second:project,`Native sample ${n}`,1700000000000,1700000000000+n,archived);
  db.prepare('INSERT INTO session_message VALUES(?,?,?,?,?,?)').run('msg_question',id(1),'user',1,1700000000000,JSON.stringify({text:'A fictional question\n第二行',credential:'PRIVATE_TEST_SENTINEL'}));
  db.prepare('INSERT INTO session_message VALUES(?,?,?,?,?,?)').run('msg_private',id(1),'assistant',2,1700000000001,JSON.stringify({text:'PRIVATE_PROVIDER_BODY'}));
  const signature = async () => createHash('sha256').update(await readFile(dbPath)).update(await readFile(dbPath+'-wal')).digest('hex');
  const untouched = await signature();
  assert.equal((await listOpenCodeSessions()).length,3); assert.equal(findOpenCodeSession(id(2)).cwd,second);
  assert.throws(()=>findOpenCodeSession('../outside'),/Invalid/);
  assert.deepEqual(listOpenCodeSessionQuestions(id(1)),[{id:'msg_question',text:'A fictional question\n第二行',createdAt:new Date(1700000000000).toISOString()}]);
  assert.equal(await signature(),untouched,'discovery is read-only');
  db.prepare('UPDATE session_v2 SET title=? WHERE id=?').run('Updated native title',id(1));
  assert.equal((await listOpenCodeSessions()).find(item=>item.id===id(1)).displayName,'Updated native title','WAL changes invalidate metadata cache');
  // Metadata-only scaling benchmark. Remove synthetic rows before the browser run.
  db.transaction(()=>{for(let n=100;n<5100;n++) insert.run(id(n),null,project,'Scale sample',1700000000000,1700000000000+n,null);})();
  let now=performance.now(); assert.equal((await listOpenCodeSessions(true)).length,5003);const cold=performance.now()-now;
  now=performance.now();for(let n=0;n<20;n++) await listOpenCodeSessions();const cached=performance.now()-now;
  assert.ok(cold<1500 && cached<1500,'metadata discovery remains bounded');
  db.prepare('DELETE FROM session_v2 WHERE id>=?').run(id(100));
  console.log(`OpenCode catalog: 5,003 sessions, cold ${cold.toFixed(1)}ms, 20 cached reads ${cached.toFixed(1)}ms; no transcript scan or CLI starts.`);
  server = await createWorkbenchServer({host:'127.0.0.1',port:0,token:'opencode-test-token',storePath:join(root,'store.json'),worktreeRoot:join(root,'worktrees'),skillHome:join(root,'skills-home')});
  const base=`http://127.0.0.1:${server.app.server.address().port}`, token='opencode-test-token';
  const api=async(path,body,method=body?'POST':'GET')=>{const response=await fetch(`${base}${path}${path.includes('?')?'&':'?'}token=${token}`,{method,...(body?{headers:{'content-type':'application/json'},body:JSON.stringify(body)}:{})});assert.equal(response.status,200,await response.clone().text());return response.json();};
  assert.equal((await fetch(base+'/api/native-sessions?backendId=opencode')).status,401);
  const events=async()=>(await readFile(logPath,'utf8')).split('\n').filter(Boolean).map(JSON.parse);
  const doctor=await api('/api/system/doctor');assert.ok(doctor.checks.some(check=>check.name===command&&check.ok));
  const catalog=await api('/api/native-sessions?backendId=opencode'); assert.equal(catalog.sessions.length,3);
  assert.equal(JSON.stringify(catalog).includes('PRIVATE_'),false);assert.deepEqual(await events(),[]);
  const [task,same]=await Promise.all([1,2].map(()=>api('/api/native-sessions/open',{backendId:'opencode',sessionId:id(1),cwd:second})));
  assert.equal(task.id,same.id); assert.equal(task.worktreePath,project); assert.equal(task.agentSessionId,id(1)); assert.deepEqual(await events(),[],'opening metadata is lazy');
  async function attach(task) {
    const ws=new WebSocket(base.replace('http:','ws:')+'/ws?token='+token);sockets.push(ws);const view={ws,output:'',messages:[]};
    ws.on('message',raw=>{const m=JSON.parse(raw);view.messages.push(m);if(m.type==='terminal.output'&&m.taskId===task.id)view.output+=m.data;});
    await new Promise((resolve,reject)=>{ws.once('open',resolve);ws.once('error',reject);});ws.send(JSON.stringify({type:'terminal.open',taskId:task.id,cols:100,rows:30}));
    await wait(()=>view.output.includes('OPENCODE SESSION '+task.agentSessionId),'native terminal');return view;
  }
  const a=await attach(task),b=await attach(task);
  let starts=(await events()).filter(event=>event.kind==='start');assert.equal(starts.length,1);assert.deepEqual(starts[0].args,['-s',id(1)]);assert.equal(starts[0].cwd,project);
  const activity = new WebSocket(base.replace('http:', 'ws:') + '/ws?activity=1&token=' + token);
  sockets.push(activity);
  const feed = [];
  activity.on('message', raw => feed.push(JSON.parse(raw)));
  await new Promise(resolve => activity.once('open', resolve));
  activity.send(JSON.stringify({type:'subscribe.activity', backendId:'codex', center:'open'}));
  await wait(() => feed.some(m => m.center?.reset), 'activity snapshot');
  const input = state => a.ws.send(JSON.stringify({type:'terminal.input', taskId:task.id, data:'AW_ACTIVITY ' + state + '\r'}));
  for (const state of ['working', 'approval']) {
    input(state);
    await wait(() => feed.some(m => m.center?.entries?.some(item =>
      item.state === state && item.backendId === 'opencode' && item.sessionId === id(1))), state);
  }
  input('idle');
  await wait(() => feed.at(-1)?.center?.unread === 0, 'OpenCode idle');
  assert.equal(feed.filter(m => m.type === 'session.activity').length, 1, 'Codex icons do not subscribe to OpenCode');
  assert.equal(feed.some(m => m.center?.entries?.some(item => item.state === 'finished')), false, 'idle alone never implies success');
  activity.close();
  assert.equal(a.output.includes('\u001b[32m'),true);
  a.ws.send(JSON.stringify({type:'terminal.input',taskId:task.id,data:'A new sample question\r'})); await wait(()=>b.output.includes('OPENCODE_REPLY A new sample question'),'shared live output');
  assert.equal((await api(`/api/sessions/${task.id}/questions`)).questions.length,2);
  await api('/api/native-sessions/customization',{backendId:'opencode',sessionId:id(1),name:'Workbench alias',pinned:true},'PATCH');
  assert.equal((await api('/api/native-sessions?backendId=opencode')).sessions.find(s=>s.id===id(1)).displayName,'Workbench alias');assert.equal(findOpenCodeSession(id(1)).displayName,'Updated native title');
  await api('/api/session-board',{backendId:'opencode',sessionId:id(1),column:'doing'},'PATCH');assert.deepEqual((await api('/api/session-board?backendId=opencode')).doing,[id(1)]);
  const graph=await api('/api/session-graph?backendId=opencode'); await api('/api/session-graph',{backendId:'opencode',revision:graph.revision,operation:{type:'stack.create',name:'OpenCode sample',sessionIds:[id(1),id(2)]}},'PATCH');
  const created=await api('/api/native-sessions/open',{backendId:'opencode',cwd:second});assert.match(created.agentSessionId,/^ses_[a-zA-Z0-9]+$/);assert.equal(findOpenCodeSession(created.agentSessionId),undefined);
  assert.ok((await api('/api/native-sessions?backendId=opencode')).sessions.some(s=>s.id===created.agentSessionId));
  await attach(created);assert.equal(findOpenCodeSession(created.agentSessionId).cwd,second);
  const resumed=await api('/api/native-sessions/open',{backendId:'opencode',sessionId:created.agentSessionId});assert.equal(resumed.id,created.id);assert.equal(resumed.agentSessionResumeMode,'resume');
  // Catalog discovery must mark a once-pending ID durable. External deletion
  // must not later turn it back into a brand-new conversation.
  const external=await api('/api/native-sessions/open',{backendId:'opencode',cwd:second,launch:{network:'direct',model:'fixture/example'}});await attach(external);
  const standalone=(await events()).find(e=>e.kind==='start' && e.id===external.agentSessionId);
  assert.deepEqual(standalone.args,['--standalone','-s',external.agentSessionId]);
  assert.equal(standalone.exampleModel,true);
  assert.ok((await api('/api/native-sessions?backendId=opencode')).sessions.some(s=>s.id===external.agentSessionId));
  db.prepare('DELETE FROM session_v2 WHERE id=?').run(external.agentSessionId);
  assert.equal((await api('/api/native-sessions?backendId=opencode')).sessions.some(s=>s.id===external.agentSessionId),false);
  const missing=await fetch(`${base}/api/native-sessions/open?token=${token}`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({backendId:'opencode',sessionId:external.agentSessionId})});
  assert.notEqual(missing.status,200,'externally deleted saved sessions cannot be recreated by resume');
  const skills=await api(`/api/sessions/${task.id}/skills`);assert.equal(skills.locations.length,1);assert.equal(skills.locations[0].directory,join(root,'opencode-profile','skills'));
  const skill=await api(`/api/sessions/${task.id}/skills`,{locationId:skills.locations[0].id,name:'sample-learning',content:'---\nname: sample-learning\ndescription: Explain a sample change.\n---\n# Sample learning\n\nExplain carefully.\n'});
  assert.equal(skill.title,'Sample learning'); assert.equal((await readFile(skill.path,'utf8')).includes('Explain carefully.'),true);
  if(process.env.AGENT_WORKBENCH_BROWSER_CHECK){await promisify(execFile)(process.execPath,[process.env.AGENT_WORKBENCH_BROWSER_CHECK,JSON.stringify({base,token,root,project,second,dbPath,logPath,task,created})],{timeout:90000,maxBuffer:1000000});console.log('OpenCode browser checks passed');}
  const wrong=await fetch(`${base}/api/native-sessions/opencode/${id(2)}?token=${token}`,{method:'DELETE',headers:{'content-type':'application/json'},body:JSON.stringify({confirmedSessionId:id(1)})});assert.equal(wrong.status,400);
  await writeFile(controlPath,JSON.stringify({refuseDelete:[id(2)]}));
  const refused=await fetch(`${base}/api/native-sessions/opencode/${id(2)}?token=${token}`,{method:'DELETE',headers:{'content-type':'application/json'},body:JSON.stringify({confirmedSessionId:id(2)})});assert.notEqual(refused.status,200);assert.ok(findOpenCodeSession(id(2)));
  const child=await api('/api/native-sessions/open',{backendId:'opencode',sessionId:id(4)});
  const removed=await api(`/api/native-sessions/opencode/${id(1)}`,{confirmedSessionId:id(1)},'DELETE');assert.deepEqual(new Set(removed.deletedSessionIds),new Set([id(1),id(4)]));assert.ok(removed.deletedTaskIds.includes(child.id));
  assert.equal(findOpenCodeSession(id(1)),undefined);assert.ok(findOpenCodeSession(id(2)));assert.equal(await readFile(join(project,'preserve.txt'),'utf8'),'Keep this project file.');await stat(second);
  console.log('OpenCode smoke passed: authenticated discovery, private metadata, WAL invalidation, exact IDs/cwd, lazy shared PTY, ANSI/live output, new/resumed sessions, Board/Graph/customization isolation, personal Skills and confirmed native deletion with refusal preservation. No model calls.');
} finally {
  if(server){const tasks=(await server.app.inject({url:'/api/tasks?token=opencode-test-token'})).json();for(const task of tasks){const ws=sockets.find(ws=>ws.readyState===WebSocket.OPEN);for(const type of ['terminal.stop','shell.stop'])ws?.send(JSON.stringify({type,taskId:task.id}));}await delay(150);}
  for(const ws of sockets)ws.close();await server?.app.close();db?.close();
  for(const [key,value]of Object.entries(beforeEnv)){if(value===undefined)delete process.env[key];else process.env[key]=value;}
  await rm(root,{recursive:true,force:true});
}
