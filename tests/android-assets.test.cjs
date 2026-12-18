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
    getPlAuthSession:()=>session, AbortSignal, console,
  };
  context.window=context;
  vm.createContext(context);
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
