const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const html = fs.readFileSync(path.join(root, 'android-app/src/main/assets/index.html'), 'utf8');
const scripts = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)];
test('all inline application scripts parse and OTA mirror is identical', () => {
  for (const [, attributes, source] of scripts) if (!/application\/json|src=/.test(attributes)) new vm.Script(source);
  assert.equal(html, fs.readFileSync(path.join(root, 'ota/index.html'), 'utf8'));
  assert.doesNotMatch(html, /api\.groq\.com|unpkg\.com|generatePartWithGroq|callGroqChat/);
  assert.match(html, /frame-src 'none'/);
});
function setup() {
  const storage = new Map(); let session = {id:'a',token:'a-token'};
  const context = {
    localStorage:{ getItem:k=>storage.get(k)??null, setItem:(k,v)=>storage.set(k,v) },
    getPlAuthSession:()=>session, AbortSignal, console, setTimeout, clearTimeout,
  };
  context.window=context;
  vm.createContext(context);
  vm.runInContext(scripts.find(([, ,s])=>s.includes("/* PL_NETWORK_V1"))[2], context);
  const source=scripts.find(([, ,s])=>s.includes('/* PL_TRAINER_STORE_V1 */'))[2];
  vm.runInContext(source,context);
  return {ctx:context,store:context.PLTrainerStore,setSession:s=>{session=s;}};
}
const progress=(status='reading',scrollPct=20,readingSecondsDelta=10)=>({lessonId:'cat_01_u01_p01',categoryId:'cat_01',status,scrollPct,paragraphIdx:0,readingSecondsDelta});
test('progress coalesces unsent updates and preserves completion',()=>{
  const {store}=setup();
  store.saveLessonProgress(progress('completed',100));
  store.saveLessonProgress(progress());
  const state=store.getState();
  assert.equal(state.lessonProgress.cat_01_u01_p01.status,'completed');
  assert.equal(state.lessonProgress.cat_01_u01_p01.scrollPct,100);
  assert.equal(state.dirtyQueue.length,1);
  assert.equal(state.dirtyQueue[0].payload.readingSecondsDelta,20);
});
test('trainer records are isolated by authenticated account',()=>{
  const {store,setSession}=setup();
  store.saveLessonProgress(progress());
  setSession({id:'b',token:'b-token'});
  assert.equal(Object.keys(store.getState().lessonProgress).length,0);
  setSession({id:'a',token:'a-token'});
  assert.equal(Object.keys(store.getState().lessonProgress).length,1);
});
test('flush uses Render learner path and keeps updates created while awaiting response',async()=>{
  const {ctx,store}=setup();
  store.saveLessonProgress(progress());
  let release; const gate=new Promise(resolve=>release=resolve);
  ctx.fetch=async(url,options)=>{
    assert.equal(url,'https://test.example/api/v1/learner/learning/progress');
    assert.equal(options.headers.Authorization,'Bearer a-token');
    await gate; return {ok:true};
  };
  const flushing=store.flushSync('https://test.example/api/v1/learner','a-token');
  store.saveLessonProgress(progress());
  release();
  assert.equal((await flushing).synced,1);
  assert.equal(store.getState().dirtyQueue.length,1);
  assert.equal(store.getState().lessonProgress.cat_01_u01_p01.readingSeconds,20);
});
test('pull maps snake_case server arrays to keyed progress and revisions',async()=>{
  const {ctx,store}=setup();
  ctx.fetch=async()=>({ok:true,json:async()=>({
    lessonProgress:[{lesson_id:'cat_01_u01_p01',category_id:'cat_01',status:'completed',scroll_pct:100,reading_seconds:25}],
    conceptMastery:[{concept_id:'c1',lesson_id:'cat_01_u01_p01',state:'understood',total_attempts:2}],
    revisionQueue:[{item_id:'c1',lesson_id:'cat_01_u01_p01',source_type:'concept',due_at:'2026-12-20T00:00:00Z'}]
  })});
  assert.equal((await store.pullState('https://test.example/api/v1/learner','a-token')).ok,true);
  const state=store.getState();
  assert.equal(state.lessonProgress.cat_01_u01_p01.status,'completed');
  assert.equal(state.conceptMastery.c1.state,'understood');
  assert.equal(state.revisionQueue['c1::concept'].itemId,'c1');
});

test('Android network wrapper sends registration and login through the native bridge', async()=>{
  const {ctx}=setup();
  const seen=[];
  ctx.PsycholexiconSync={requestHttps:(id,url,method,authorization,body)=>{
    seen.push({url,method,authorization,body:JSON.parse(body)});
    queueMicrotask(()=>ctx.__plNetworkResult(id,{status:url.endsWith('/register')?201:200,body:'{"ok":true,"requiresOtp":true}'}));
  }};
  ctx.fetch=()=>{throw Error('file-origin fetch must not be used');};
  const base='https://psycholexicon-sync-api.onrender.com/api/v1/learner';
  const body=JSON.stringify({email:'test@example.invalid',password:'example-password'});
  for(const route of ['/register','/login']){
    const res=await ctx.plNetworkFetch(base+route,{method:'POST',body});
    assert.equal(res.ok,true);
    assert.equal((await res.json()).requiresOtp,true);
  }
  assert.equal(seen.length,2);
  assert.equal(seen[0].url,base+'/register');
  assert.equal(seen[1].method,'POST');
  assert.equal(seen[1].authorization,'');
});
test('native sync forwards Bearer auth and retains unsent progress on Render failure',async()=>{
  const {ctx,store}=setup();
  const base='https://psycholexicon-sync-api.onrender.com/api/v1/learner';
  store.saveLessonProgress(progress());
  ctx.PsycholexiconSync={requestHttps:(id,url,method,authorization,body)=>{
    assert.equal(url,base+'/learning/progress');
    assert.equal(authorization,'Bearer a-token');
    assert.equal(method,'POST');
    assert.equal(JSON.parse(body).lessonId,'cat_01_u01_p01');
    queueMicrotask(()=>ctx.__plNetworkResult(id,{status:502,body:'<html>gateway</html>'}));
  }};
  assert.equal((await store.flushSync(base,'a-token')).remaining,1);
  ctx.PsycholexiconSync.requestHttps=(id)=>queueMicrotask(()=>ctx.__plNetworkResult(id,{status:200,body:'{}'}));
  assert.equal((await store.flushSync(base,'a-token')).synced,1);
  assert.equal(store.getState().dirtyQueue.length,0);
});
test('native HTTP errors preserve status and transport failures are understandable',async()=>{
  const {ctx}=setup();
  ctx.PsycholexiconSync={requestHttps:(id)=>queueMicrotask(()=>ctx.__plNetworkResult(id,{status:502,body:''}))};
  await assert.rejects(ctx.plNetworkFetch('https://example.test'),/temporarily unavailable \(502\)/);
  ctx.PsycholexiconSync.requestHttps=id=>queueMicrotask(()=>ctx.__plNetworkResult(id,{status:401,body:'{"error":"Invalid email or password"}'}));
  const res=await ctx.plNetworkFetch('https://example.test');
  assert.equal(res.status,401);
  assert.equal((await res.json()).error,'Invalid email or password');
});
test('abort cancels the native call without replaying the request',async()=>{
  const {ctx}=setup();
  let requested, cancelled;
  ctx.PsycholexiconSync={requestHttps:id=>{requested=id;},cancelHttps:id=>{cancelled=id;}};
  const controller=new AbortController();
  const p=ctx.plNetworkFetch('https://example.test',{signal:controller.signal});
  controller.abort();
  await assert.rejects(p,/cancelled/);
  assert.equal(requested,cancelled);
});

test('drawer routes preserve study lock and guard post creation', () => {
  const source = html.slice(html.indexOf("panel.querySelectorAll('[data-drw-social]')"),html.indexOf("panel.querySelector('#pl-drw-close')?.addEventListener"));
  for (const route of ['feed','videos','compose','inbox']) {
    const events = [];
    let click;
    const button = {dataset:{drwSocial:route}, addEventListener:(_,fn)=>{click=fn}};
    const ctx = {
      panel:{querySelectorAll:()=>[button]}, appState:{studyLocked:true}, plV34:{},
      closePlRightDrawer:()=>events.push('close'), promptUnlockStudyLock:()=>events.push('unlock'),
      openPlInbox:()=>events.push('inbox'), openPlCommunity:()=>events.push('open'),
      requireSignIn:()=>false, document:{getElementById:()=>null}
    };
    vm.runInNewContext(source,ctx);
    click();
    assert.deepEqual(events.splice(0),['close','unlock']);
    ctx.appState.studyLocked=false;
    if (route==='compose') {
      click();
      assert.deepEqual(events.splice(0),['close']);
      ctx.requireSignIn=()=>true;
    }
    click();
    assert.deepEqual(events,['close',route==='inbox'?'inbox':'open']);
    if (route!=='inbox') {
      assert.equal(ctx.plV34.postFilter,route==='videos'?'video':'all');
      assert.equal(ctx.plV34.composerOpen,route==='compose');
    }
  }
});

test('academic home and reader use the same saved percentage and lesson titles', () => {
  const start = html.indexOf('const padLesson =');
  const ctx = {};
  vm.runInNewContext(html.slice(start,html.indexOf('function renderHome(body)',start)),ctx);
  assert.equal(ctx.lessonPercent({state:'not_started'}),0);
  assert.equal(ctx.lessonPercent({state:'in_progress',scrollPct:38}),38);
  assert.equal(ctx.lessonPercent({state:'in_progress',scrollPct:100}),99);
  for (const state of ['mastered','reading_completed']) assert.equal(ctx.lessonPercent({state}),100);
  const unit = {title:'Unit 1: Introduction to Psychology'};
  assert.equal(ctx.unitHeading(unit),'Introduction to Psychology');
  assert.equal(ctx.lessonTopic({title:'Part 01: Lesson 1: Definition of Introduction to Psychology'},unit),'Definition');
  assert.equal(ctx.lessonTopic({title:'A different topic'},unit),'A different topic');
});
