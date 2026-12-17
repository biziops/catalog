// Run with node --test and jsdom 26 installed in the test environment.
const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { JSDOM } = require('jsdom');

async function load(tenant,role,mine={state:'none'}) {
  const {window:w}=new JSDOM(readFileSync('static/index.html','utf8'), {
    runScripts:'outside-only', url:'https://catalog.re8ch.com/#services'
  });
  const calls=[];
  w.$=q=>w.document.querySelector(q);
  w.token=()=> 'fixture';
  w.finishLogin=async()=>{};
  w.esc=String;
  w.confirm=()=>true;
  w.sessionRejected=()=>false;
  w.ledgerRpc=async(name,body)=>{
    if(name==='billing_wallets') return {
      context:{userId:'a',activeTenantRef:tenant,memberships:[{tenantRef:tenant,status:'active',role}]},
      wallets:[],journal:[],services:[],asOf:new Date()
    };
    assert.equal(name,'harbor_membership');
    calls.push(body);
    if(body.p_action==='mine')return mine;
    if(body.p_action==='inbox')return {pending:[{id:'rid',applicant:'b',harbor_user:'test-user',expires_at:new Date()}]};
    return {state:'pending',id:'rid'};
  };
  w.eval(readFileSync('static/books.js','utf8'));
  await new Promise(resolve=>setImmediate(resolve));
  return {w,calls};
}

test('Re8ch applicant cannot submit a project, role or subject',async t=>{
  const {w,calls}=await load('re8ch','member');
  t.after(()=>w.close());
  const form=w.$('#harbor-access form');
  form.elements.login.value='test-user';
  form.requestSubmit();
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(JSON.stringify(calls),JSON.stringify([{p_action:'mine'},{p_action:'request',p_user:'test-user'}]));
  assert.match(w.$('#harbor-access').textContent,/等待组织管理员/);
});

test('admin reviews a specific request',async t=>{
  const {w,calls}=await load('re8ch','admin');
  t.after(()=>w.close());
  w.$('.requests button').click();
  assert.ok(calls.some(c=>c.p_action==='approve'&&c.p_request==='rid'));
});

test('other organizations never query the inbox',async t=>{
  const {w,calls}=await load('admin','admin');
  t.after(()=>w.close());
  assert.equal(w.$('#harbor-access'),null);
  assert.equal(calls.length,0);
});

test('manager submits and approves with one RPC',async t=>{
  const {w,calls}=await load('re8ch','admin');
  t.after(()=>w.close());
  const form=w.$('#harbor-access form');
  form.elements.login.value='my-login';
  form.requestSubmit();
  assert.equal(calls.filter(c=>c.p_action==='confirm'&&c.p_user==='my-login').length,1);
  assert.ok(!calls.some(c=>c.p_action==='request'));
});

test('manager approves original pending id without resubmitting',async t=>{
  const {w,calls}=await load('re8ch','owner',{state:'pending',id:'old',harbor_user:'own'});
  t.after(()=>w.close());
  w.$('.confirm-own').click();
  assert.ok(calls.some(c=>c.p_action==='approve'&&c.p_request==='old'));
  assert.equal(w.$('#harbor-access form'),null);
});
