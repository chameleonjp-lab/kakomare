import {createKakomareStartCapture} from '../../src/app/start-capture.mjs';
import {test} from 'vitest';
import assert from 'node:assert/strict';
import {makeStartHandoff} from '../../src/app/start-handoff.mjs';

const host={location:{origin:'https://chameleonjp-lab.github.io'},navigator:{onLine:true}};
const id='12345678-1234-4123-8123-123456789abc';
const time=Date.parse('2026-12-06T14:59:59Z');
function fixture(){
  const local=new Map(), committed=new Map();
  let fail=true;
  const storage={
    get length(){return local.size},key:i=>[...local.keys()][i],getItem:k=>local.get(k)??null,
    setItem(k,v){if(fail)throw new DOMException('full','QuotaExceededError');local.set(k,v)},
    removeItem:k=>local.delete(k),
  };
  const backup={
    async put(k,v){committed.set(k,v)},
    async list(p){return [...committed].filter(([k])=>k.startsWith(p)).map(([key,raw])=>({key,raw}));},
    async removeIfEqual(k,v){if(committed.get(k)===v)committed.delete(k);},
  };
  return {storage,backup,local,committed,recover:()=>{fail=false}};
}
const success=(seen,ack=true)=>({recordPlayStart:Object.assign((slug,o)=>{seen.push({slug,...o});return ack},{batchOnlyProtocol:1})});
const open=(f,load)=>makeStartHandoff({slug:'kakomare',host,newId:()=>id,now:()=>time,enabled:true,load,...f});
test('quota and first import failure preserve the start in durable fallback until after close and collector acknowledgement',async()=>{
 const f=fixture(), seen=[];let imports=0;
 const first=open(f,()=>{imports++;throw Error('503')});
 await first.resume(); assert.equal(imports,0);
 first.recordStart(); await first.resume();
 assert.equal(imports,1); assert.equal(f.local.size,0); assert.equal(f.committed.size,1);
 const reopened=open(f,()=>success(seen,false));await reopened.resume();
 assert.equal(f.committed.size,1); assert.equal(seen.length,1);
 const later=open(f,()=>success(seen));await later.resume();await later.resume();
 assert.equal(f.committed.size,0);
 assert.deepEqual(seen,[{slug:'kakomare',id,startedAt:time,legacyOwned:true},{slug:'kakomare',id,startedAt:time,legacyOwned:true}]);
});
test('if both writes fail, the open tab holds one ID but does not claim durable storage',async()=>{
 const f=fixture(), seen=[];
 f.backup.put=async()=>{throw Error('unavailable')};
 const tab=open(f,()=>success(seen));
 assert.equal(tab.recordStart(),null); await tab.resume();
 assert.equal(f.local.size,0); assert.equal(f.committed.size,0); assert.equal(seen.length,0);
 f.recover(); await tab.resume(); await tab.resume();
 assert.deepEqual(seen,[{slug:'kakomare',id,startedAt:time,legacyOwned:true}]);
});

for (const delayAt of ['empty snapshot', 'module import', 'second snapshot']) {
  test('new starts do not miss handoff during ' + delayAt, async () => {
    const latch = () => {
      let open;
      const promise = new Promise(resolve => { open = resolve; });
      return { promise, open };
    };
    const paused = latch(), entered = latch();
    const rows = new Map(), seen = [];
    const storage = {
      get length() { return rows.size; },
      key(index) { return [...rows.keys()][index]; },
      getItem(key) { return rows.get(key) ?? null; },
      setItem(key, raw) { rows.set(key, raw); },
      removeItem(key) { rows.delete(key); },
    };
    const ids = Array.from({length: 3}, (_, i) => '11111111-1111-4111-8111-00000000000' + (i + 1));
    let issued = 0, reads = 0;
    const backup = {
      async put() { throw Error('unexpected backup write'); },
      async removeIfEqual() {},
      async list() {
        reads++;
        if ((delayAt === 'empty snapshot' && reads === 1) || (delayAt === 'second snapshot' && reads === 2)) {
          entered.open(); await paused.promise;
        }
        return [];
      },
    };
    const ready = {recordPlayStart: Object.assign((slug, opts) => {
      seen.push(opts.id);
      if (delayAt === 'second snapshot' && seen.length === 1) client.recordStart();
      return true;
    }, { batchOnlyProtocol: 1 })};
    const client = makeStartHandoff({
      slug: 'wake_fixture', host, storage, backup, enabled:true,
      newId: () => ids[issued++], now: () => time,
      load: async () => { if (delayAt === 'module import') { entered.open(); await paused.promise; } return ready; },
    });
    let done;
    if (delayAt === 'empty snapshot') done = client.resume();
    else { client.recordStart(); done = client.resume(); }
    await entered.promise;
    client.recordStart();
    paused.open();
    await done; // No fresh lifecycle event or explicit resume.
    const expected = delayAt === 'empty snapshot' ? 1 : delayAt === 'module import' ? 2 : 3;
    assert.deepEqual(seen, ids.slice(0, expected));
    assert.equal(rows.size, 0);
  });
}


test('storage getter failure does not switch off staged capture or mint a second ID',()=>{
 const host=new EventTarget();
 Object.assign(host,{
  location:{origin:'https://chameleonjp-lab.github.io'},
  navigator:{onLine:false},CustomEvent,crypto:{randomUUID:()=>id},
 });
 Object.defineProperty(host,'localStorage',{get(){throw new DOMException('blocked','SecurityError');}});
 const capture=createKakomareStartCapture({host:host as unknown as typeof globalThis,enabled:true});
 let warnings=0;
 host.addEventListener('lab-play-count-warning',()=>{warnings++;});
 assert.equal(capture.enabled,true);
 capture.recordStart();
 assert.equal(warnings,1);
 capture.dispose();
});

test('async collector confirmation survives rejected acknowledgement without a fresh ID',async()=>{
 const f=fixture(), seen=[];
 let acknowledge=false, syncCalls=0;
 const seed=success(seen,false).recordPlayStart;
 const durable=async (slug='',o={id:'',startedAt:0,legacyOwned:false})=>{
   seen.push({slug,...o}); return acknowledge;
 };
 const recordPlayStart=Object.assign(()=>{syncCalls++;return false;},{batchOnlyProtocol:seed.batchOnlyProtocol,durable});
 const game=open(f,()=>({recordPlayStart}));
 game.recordStart();await game.resume();
 assert.equal(syncCalls,0);
 assert.equal(f.committed.size,1);
 acknowledge=true;
 await game.resume();
 assert.equal(f.committed.size,0);
 assert.deepEqual(seen,[
   {slug:'kakomare',id,startedAt:time,legacyOwned:true},
   {slug:'kakomare',id,startedAt:time,legacyOwned:true},
 ]);
});

test('same-tab recovery escapes repeated cached import failures', async()=>{
 const f=fixture(), handed=[], seen=new Set();
 const client=open(f,(attempt)=>{
   if(seen.has(attempt))throw Error('cached failure');
   seen.add(attempt);
   if(seen.size===1)return {recordPlayStart(){throw Error('obsolete receiver must not be called');}};
   if(seen.size<=7)throw Error('temporary outage');
   return success(handed);
 });
 client.recordStart();
 for(let i=0;i<8;i++)await client.resume();
 assert.equal(seen.size,8);
 await Promise.all([client.resume(),client.resume(),client.resume()]);
 assert.equal(seen.size,8);
 assert.equal(f.local.size+f.committed.size,0);
 assert.deepEqual(handed,[{slug:'kakomare',id,startedAt:time,legacyOwned:true}]);
});

test('staged mode survives a legacy receiver and an OFF reopen without changing start identity',async()=>{
 const f=fixture(), seen=[];
 const old=success(seen);
 const pending=open({...f,batchMode:'default'},()=>old);
 pending.recordStart();await pending.resume();
 assert.deepEqual(seen,[]);
 assert.equal(f.committed.size,1);
 assert.match([...f.committed.keys()][0],/pre-client-start:v2:kakomare:/);
 const modern=success(seen);
 Object.assign(modern.recordPlayStart,{durable:async (slug='', opts={})=>{seen.push({slug,...opts});return true;}});
 const reopened=open(f,()=>modern);
 await reopened.resume();await reopened.resume();
 assert.deepEqual(seen,[{slug:'kakomare',id,startedAt:time,mode:'default',requireBatch:true}]);
 assert.equal(f.committed.size,0);
});

test('a partial storage read does not hand a possibly duplicated start to either route',async()=>{
 const f=fixture(), seen=[];
 const prefix='chameleonjp-lab:pre-client-start:';
 const legacy=prefix+'v1:kakomare:'+id, staged=prefix+'v2:kakomare:'+id;
 f.committed.set(legacy,JSON.stringify({id,slug:'kakomare',startedAt:time}));
 f.committed.set(staged,JSON.stringify({id,slug:'kakomare',startedAt:time,mode:'default'}));
 const list=f.backup.list;
 let denied=true;
 f.backup.list=async key=>{
   if(denied&&key.startsWith(prefix+'v1:'))throw Error('temporary read failure');
   return list(key);
 };
 const receiver=success(seen);
 Object.assign(receiver.recordPlayStart,{durable:async (slug='', opts={})=>{seen.push({slug,...opts});return true;}});
 const game=open(f,()=>receiver);
 await game.resume();
 assert.equal(f.committed.size,2);
 assert.deepEqual(seen,[]);
 denied=false;
 await game.resume();
 assert.equal(f.committed.size,2);
 assert.deepEqual(seen,[]);
});

for (const existing of ['v1', 'v2']) {
  test('an existing ' + existing + ' receipt prevents a second local copy on the other route', async () => {
    const current = new Map();
    const uuid = 'abcdef01-1234-4123-8123-123456789abc';
    const slug = 'kakomare';
    const priorTime = 1765056000000;
    const key = 'chameleonjp-lab:pre-client-start:' + existing + ':' + slug + ':' + uuid;
    const raw = JSON.stringify({id:uuid,slug,startedAt:priorTime,...(existing==='v2' ? {mode:'default'} : {})});
    current.set(key, raw);
    const store = {
      get length(){return current.size;}, key:(index=0)=>[...current.keys()][index] ?? null,
      getItem:(k='')=>current.get(k)??null, setItem:(k='',v='')=>{current.set(k,v);}, removeItem:(k='')=>{current.delete(k);},
    };
    const handed: object[] = [];
    const receiver=Object.assign(()=>assert.fail('expected durable handoff'),{
      batchOnlyProtocol:1,durable:async (_slug='',payload={})=>{handed.push(payload);return false;},
    });
    const client=makeStartHandoff({slug,host,storage:store,newId:()=>uuid,now:()=>priorTime+3000,
      enabled:true,batchMode:existing==='v1'?'default':undefined,load:()=>({recordPlayStart:receiver})});
    assert.equal(client.recordStart(),null);
    await client.resume();
    assert.deepEqual([...current.entries()],[[key,raw]]);
    const options=existing==='v1'?{legacyOwned:true}:{mode:'default',requireBatch:true};
    assert.deepEqual(handed,[{id:uuid,startedAt:priorTime,...options}]);
  });
}

test('an import outage recovers on the open screen while retaining the original start',async()=>{
  const f=fixture(), seen=[], scheduled=[], imports=[];
  const client=open({...f,scheduleRetry:(run,ms)=>{
    const task={run,ms,cancelled:false};scheduled.push(task);return()=>{task.cancelled=true};
  }},attempt=>{
    imports.push(attempt);
    if(attempt===0)throw Error('fixture first import unavailable');
    return success(seen);
  });
  await client.resume();
  assert.deepEqual([imports.length,scheduled.length],[0,0]);
  client.recordStart();
  await client.resume();
  assert.equal(f.committed.size,1);
  assert.deepEqual(scheduled.map(item=>item.ms),[15000]);
  await client.resume(); // A lifecycle signal may not bypass the outstanding wait.
  assert.deepEqual(imports,[0]);
  scheduled[0].run();
  await client.resume(); // Await the already-running work; the timer started it.
  assert.deepEqual(imports,[0,1]);
  assert.deepEqual(seen,[{slug:'kakomare',id,startedAt:time,legacyOwned:true}]);
  assert.equal(f.committed.size,0);
  assert.equal(scheduled.length,1);
});

test('automatic module retries are bounded and dispose leaves the durable receipt intact',async()=>{
  for(const stop of [false,true]){
    const f=fixture(), scheduled=[];
    let loads=0;
    const client=open({...f,scheduleRetry:(run,ms)=>{
      const slot={run,ms,cancelled:false};scheduled.push(slot);return()=>{slot.cancelled=true};
    }},()=>{loads++;throw Error('fixture repeated import failure')});
    client.recordStart();
    await client.resume();
    if(stop){
      client.dispose();
      assert.equal(scheduled[0].cancelled,true);
      scheduled[0].run();
      await client.resume();
      assert.equal(loads,1);
    }else{
      for(let i=0;i<3;i++){scheduled[i].run();await client.resume();}
      assert.deepEqual(scheduled.map(item=>item.ms),[15000,30000,60000]);
      assert.equal(loads,4);
    }
    assert.equal(f.committed.size,1);
  }
});

test('legacy anonymous recovery retains a v2 receipt without asking any receiver to handle it',async()=>{
  const f=fixture(), seen=[];
  let imports=0;
  const key='chameleonjp-lab:pre-client-start:v2:kakomare:'+id;
  const raw=JSON.stringify({id,slug:'kakomare',startedAt:time,mode:'default'});
  f.committed.set(key,raw);
  const client=open({...f,legacyOnly:true},()=>{imports++;return success(seen);});
  await client.resume();
  assert.equal(imports,0);
  assert.deepEqual(seen,[]);
  assert.equal(f.committed.get(key),raw);
});

for (const changed of [false, true]) {
  test('a late second legacy tab does not reissue a ' + (changed ? 'replaced' : 'deleted') + ' IndexedDB receipt', async () => {
    const f=fixture(), seen=[];
    const key='chameleonjp-lab:pre-client-start:v1:kakomare:'+id;
    f.committed.set(key,JSON.stringify({id,slug:'kakomare',startedAt:time}));
    let release!:()=>void, atImport!:()=>void;
    const gate=new Promise<void>(resolve=>{release=resolve});
    const entered=new Promise<void>(resolve=>{atImport=resolve});
    const lockCalls=[];
    const denied={
      get length():number{throw Error('LocalStorage unavailable');},
      key(){return null;},getItem(){throw Error('LocalStorage unavailable');},
      setItem(){throw Error('LocalStorage unavailable');},removeItem(){throw Error('LocalStorage unavailable');},
    };
    const create=(load)=>makeStartHandoff({
      slug:'kakomare',host:{...host,navigator:{...host.navigator,locks:{
        async request(name,options,run){lockCalls.push(name);return run({name});},
      }}},storage:denied,backup:f.backup,now:()=>time,newId:()=>id,
      enabled:true,legacyOnly:true,load,
    });
    const rec=success(seen).recordPlayStart;
    const module={recordPlayStart:Object.assign(rec,{durable:async (slug,options)=>rec(slug,options)})};
    const slow=create(async()=>{atImport();await gate;return module;});
    const slowWork=slow.resume();
    await entered;
    try {
      await create(()=>module).resume();
      assert.equal(f.committed.has(key),false);
      if(changed)f.committed.set(key,JSON.stringify({id,slug:'kakomare',startedAt:time+1000}));
    } finally { release(); }
    await slowWork;
    assert.deepEqual(lockCalls,[key,key]);
    assert.deepEqual(seen,[{slug:'kakomare',id,startedAt:time,legacyOwned:true}]);
    assert.equal(f.committed.has(key),changed);
    if(changed)assert.equal(JSON.parse(f.committed.get(key)).startedAt,time+1000);
  });
}

for (const phase of ['prefix scan', 'under lock'] as const) {
  test('transient backup read is retried without user activity: ' + phase, async () => {
    const f = fixture(), seen: unknown[] = [];
    const prefix = 'chameleonjp-lab:pre-client-start:v1:kakomare:';
    const staged = 'chameleonjp-lab:pre-client-start:v2:kakomare:';
    const key = prefix + id;
    const raw = JSON.stringify({ id, slug: 'kakomare', startedAt: time });
    f.committed.set(key, raw);
    const list = f.backup.list.bind(f.backup);
    let unavailable = true;
    f.backup.list = async p => {
      if (unavailable && p === (phase === 'prefix scan' ? staged : staged + id)) throw Error('temporary read failure');
      return list(p);
    };
    const timers: Array<{ fn: () => void; ms: number }> = [];
    const tab = makeStartHandoff({
      ...f, slug: 'kakomare', host, enabled: true, legacyOnly: true,
      newId: () => { throw Error('must not allocate a new ID'); },
      now: () => time, load: () => success(seen),
      scheduleRetry(fn, ms) { timers.push({ fn, ms }); return () => {}; },
    });
    await tab.resume();
    await tab.resume(); // Events before the retry deadline cannot run an extra scan.
    assert.deepEqual(seen, []);
    assert.equal(f.committed.get(key), raw);
    assert.deepEqual(timers.map(t => t.ms), [15_000]);
    unavailable = false;
    timers.shift()!.fn();
    await tab.resume(); // Join the in-flight retry.
    assert.deepEqual(seen, [{ slug: 'kakomare', id, startedAt: time, legacyOwned: true }]);
    assert.equal(f.committed.size, 0);
    assert.equal(timers.length, 0);
    tab.dispose();
  });
}

test('backoff is bounded and recovery does not select either of two conflicting routes', async () => {
  const f = fixture(), seen: unknown[] = [];
  const prefix = 'chameleonjp-lab:pre-client-start:v1:kakomare:';
  const staged = 'chameleonjp-lab:pre-client-start:v2:kakomare:';
  f.committed.set(prefix + id, JSON.stringify({ id, slug: 'kakomare', startedAt: time }));
  f.committed.set(staged + id, JSON.stringify({ id, slug: 'kakomare', startedAt: time, mode: 'standard' }));
  const list = f.backup.list.bind(f.backup);
  let blocked = true, attempts = 0;
  f.backup.list = async p => {
    if (p === staged) {
      attempts++;
      if (blocked) throw Error('temporary read failure');
    }
    return list(p);
  };
  const timers: Array<{ fn: () => void; ms: number }> = [];
  const tab = makeStartHandoff({
    ...f, slug: 'kakomare', host, enabled: true, legacyOnly: true,
    newId: () => id, now: () => time, load: () => success(seen),
    scheduleRetry(fn, ms) { timers.push({ fn, ms }); return () => {}; },
  });
  await tab.resume();
  for (const ms of [15_000, 30_000, 60_000]) {
    assert.deepEqual(timers.map(t => t.ms), [ms]);
    timers.shift()!.fn();
    await tab.resume();
  }
  assert.equal(attempts, 4);
  assert.equal(timers.length, 0);
  assert.deepEqual(seen, []);
  blocked = false;
  await tab.resume();
  assert.deepEqual(seen, []);
  assert.equal(f.committed.size, 2);
  assert.equal(timers.length, 0);
  tab.dispose();
});
