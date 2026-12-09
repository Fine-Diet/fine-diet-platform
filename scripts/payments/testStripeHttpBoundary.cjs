'use strict';
/**
 * Disposable application/HTTP integration test. This is NOT a Stripe purchase.
 * Real: route, micro raw body, Stripe SDK/signatures, Supabase JS, PostgREST, SQL.
 * Simulated: Stripe service responses on a loopback HTTP fixture. No hosted Auth.
 * No production secrets, connections, account changes, or remote payments.
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const Module = require('node:module');
const { randomUUID, randomBytes, createHmac } = require('node:crypto');
const { execFileSync, spawn } = require('node:child_process');
const { Pool } = require('pg');
const { createClient } = require('@supabase/supabase-js');
const Stripe = require('stripe');
const ts = require('typescript');

if (process.env.FD_STRIPE_LOCAL_DB_TEST !== '1' || process.env.PGHOST !== '127.0.0.1' ||
    process.env.PGUSER !== 'postgres' || process.env.PGDATABASE !== 'postgres' ||
    process.env.PGPASSWORD !== 'isolated_fixture_only' || process.env.PGPORT !== '5432') {
  throw new Error('Only the explicitly enabled disposable loopback database is accepted');
}
for (const name of ['STRIPE_SECRET_KEY','STRIPE_WEBHOOK_SECRET','SUPABASE_SERVICE_ROLE_KEY','NEXT_PUBLIC_SUPABASE_URL']) {
  if (process.env[name]) throw new Error(`Refusing pre-existing credential/config variable: ${name}`);
}
if (process.env.NODE_ENV === 'production' || process.env.VERCEL_ENV || process.env.VERCEL_PROJECT_ID || process.env.VERCEL_URL) {
  throw new Error('Disposable ledger proof refuses a hosted or production process');
}
process.env.NODE_ENV = 'test';
const POSTGREST_PORT = 3300;
const POSTGREST_IMAGE = 'postgrest/postgrest:v12.2.12';
const pool = new Pool({ host:'127.0.0.1', port:5432, user:'postgres',
  password:'isolated_fixture_only', database:'postgres', ssl:false, max:16,
  connectionTimeoutMillis:5000, statement_timeout:10000 });
const tmp = fs.mkdtempSync(path.join(os.tmpdir(),'fd-stripe-http-'));
const containerName = `fd-stripe-http-${process.pid}`;
const jwtSecret = randomBytes(48).toString('hex');
const webhookSecret = `whsec_${randomBytes(32).toString('hex')}`;
const account = 'acct_LocalHttpFixture';
let startedContainer = false;
let startedPostgrest = null;
let gateway, provider, app;
let serviceClient, stripe, handler;
let droppedRpcResponse = false;
let passed = 0;
const dbTraffic = [], providerTraffic = [], snapshots = new Map();
const pass = label => { passed++; console.log(`PASS ${label}`); };
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const b64 = value => Buffer.from(JSON.stringify(value)).toString('base64url');
function jwt(role) {
  const now = Math.floor(Date.now()/1000);
  const payload = `${b64({alg:'HS256',typ:'JWT'})}.${b64({role,iat:now,exp:now+1800})}`;
  return `${payload}.${createHmac('sha256',jwtSecret).update(payload).digest('base64url')}`;
}
async function listen(server) {
  await new Promise((resolve,reject) => { server.once('error',reject); server.listen(0,'127.0.0.1',resolve); });
  return `http://127.0.0.1:${server.address().port}`;
}
const json = (res, status, data) => { res.writeHead(status,{'Content-Type':'application/json'}); res.end(JSON.stringify(data)); };
const authOptions = { persistSession:false, autoRefreshToken:false, detectSessionInUrl:false };
let gatewayUrl, appUrl;
function client(role) {
  const key = jwt(role);
  return createClient(gatewayUrl,key,{auth:authOptions,global:{fetch:async(input,init)=>{
    const url = new URL(typeof input==='string'?input:input.url || input.toString());
    assert.equal(url.origin,gatewayUrl,'Supabase request left the disposable gateway');
    assert(url.pathname.startsWith('/rest/v1/'),'Unexpected Supabase service request');
    return fetch(input,{...init,redirect:'error',signal:AbortSignal.timeout(12000)});
  }}});
}

// Compile actual checked-out source; replace only service configuration and the
// forbidden legacy program writer. All business/receipt/RPC code is real.
const loaded = new Map();
function loadSource(relative) {
  const filename = path.resolve(relative);
  if (loaded.has(filename)) return loaded.get(filename).exports;
  const source = fs.readFileSync(filename,'utf8');
  const compiled = ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,
    target:ts.ScriptTarget.ES2022,esModuleInterop:true}}).outputText;
  const result = new Module(filename,module);
  result.filename=filename; result.paths=Module._nodeModulePaths(path.dirname(filename)); loaded.set(filename,result);
  result.require = name => {
    if (name==='@/lib/supabaseServerClient') return {
      supabaseAdmin:serviceClient,
      createSupabaseAdmin:()=>serviceClient,
    };
    if (name==='@/lib/stripe/stripeServer' || (name==='./stripeServer' && filename.includes('/lib/stripe/'))) return {stripe};
    if (name==='@/lib/plans/programAssignmentAutomationServerService') return {
      handleStripeCheckoutCompleted:()=>{
        if (process.env.FD_STRIPE_HTTP_LEGACY_STUB==='allow') return {action:'stubbed'};
        throw new Error('Legacy program writer must never run in this test');
      },
    };
    let target;
    if (name.startsWith('@/lib/stripe/') || name==='@/lib/access/offerEntitlementMappings' ||
        name==='@/lib/commercial/sourceEventWrite' || name==='@/lib/commercial/store/operationalTarget' ||
        name==='@/lib/commercial/store/safety') target=path.resolve(name.slice(2)+'.ts');
    else if (name.startsWith('./') && filename.includes('/lib/stripe/')) target=path.resolve(path.dirname(filename),name+'.ts');
    if (target) return loadSource(target);
    if (['micro','stripe','node:crypto','pg','fs','path'].includes(name)) return require(name);
    throw new Error(`Unexpected dependency in isolated application test: ${name}`);
  };
  result._compile(compiled,filename);
  return result.exports;
}
async function start() {
  const envFile=path.join(tmp,'postgrest.env');
  fs.writeFileSync(envFile,[
    'PGRST_DB_URI=postgresql://postgres:isolated_fixture_only@127.0.0.1:5432/postgres',
    'PGRST_DB_SCHEMAS=public','PGRST_DB_ANON_ROLE=anon',`PGRST_JWT_SECRET=${jwtSecret}`,
    'PGRST_SERVER_HOST=127.0.0.1',`PGRST_SERVER_PORT=${POSTGREST_PORT}`,
    'PGRST_DB_POOL=16','PGRST_LOG_LEVEL=error',
  ].join('\n')+'\n',{mode:0o600});
  if (process.env.FD_POSTGREST_BIN) {
    startedPostgrest = spawn(process.env.FD_POSTGREST_BIN, [], {
      env: { ...process.env, ...Object.fromEntries(fs.readFileSync(envFile,'utf8').trim().split('\n').map(line => {
        const index = line.indexOf('=');
        return [line.slice(0, index), line.slice(index + 1)];
      })), ...(process.env.FD_POSTGREST_LIB ? { DYLD_LIBRARY_PATH: process.env.FD_POSTGREST_LIB } : {}) },
      stdio: 'ignore',
    });
  } else {
    execFileSync('docker',['run','--rm','-d','--name',containerName,'--network','host',
      '--env-file',envFile,POSTGREST_IMAGE],{stdio:'pipe',timeout:120000});
    startedContainer=true;
  }
  for(let i=0;i<60;i++) {
    try { const response=await fetch(`http://127.0.0.1:${POSTGREST_PORT}/`,{signal:AbortSignal.timeout(1000)});
      if(response.ok) break; if(i===59) throw new Error('PostgREST did not initialize');
    } catch(error) { if(i===59) throw error; }
    await sleep(250);
  }
  gateway=http.createServer((req,res)=>{
    if(!req.url.startsWith('/rest/v1/')) return json(res,404,{error:'Unknown fixture gateway path'});
    const route=req.url.slice('/rest/v1'.length);
    dbTraffic.push({method:req.method,path:route.split('?')[0]});
    const outgoing=http.request({host:'127.0.0.1',port:POSTGREST_PORT,path:route,
      method:req.method,headers:{...req.headers,host:`127.0.0.1:${POSTGREST_PORT}`}},incoming=>{
      if(droppedRpcResponse && req.method==='POST' && route==='/rpc/fd_commit_stripe_fulfillment' && incoming.statusCode===200) {
        droppedRpcResponse=false; incoming.resume(); incoming.on('end',()=>json(res,502,{message:'Simulated lost RPC response'})); return;
      }
      res.writeHead(incoming.statusCode,incoming.headers);incoming.pipe(res);
    });
    outgoing.on('error',()=>json(res,502,{error:'Fixture database transport unavailable'}));
    req.pipe(outgoing);
  });
  gatewayUrl=await listen(gateway); serviceClient=client('service_role');
  const findCharge=(id)=>{
    for(const fixture of snapshots.values()) {
      if(fixture.charge&&fixture.charge.id===id) return {fixture,charge:fixture.charge};
      if(fixture.charges&&fixture.charges[id]) return {fixture,charge:fixture.charges[id]};
    }
    return null;
  };
  const findInvoice=(id)=>{
    for(const fixture of snapshots.values()) {
      if(fixture.invoice&&fixture.invoice.id===id) return {fixture,invoice:fixture.invoice};
      const extra=(fixture.extraInvoices||[]).find(invoice=>invoice.id===id);
      if(extra) return {fixture,invoice:extra};
    }
    return null;
  };
  provider=http.createServer((req,res)=>{
    const url=new URL(req.url,'http://127.0.0.1');providerTraffic.push(url.pathname);
    if(req.method!=='GET') return json(res,405,{error:{type:'invalid_request_error',message:'No fixture mutations'}});
    const segments=url.pathname.split('/').filter(Boolean);
    if(segments[0]==='v1' && segments[1]==='invoices' && segments.length===3) {
      const found=findInvoice(segments[2]);
      if(!found) return json(res,404,{error:{type:'invalid_request_error',message:'Unknown fixture'}});
      if(found.fixture.invoiceFailure||found.fixture.providerFailure) return json(res,503,{error:{type:'api_error',message:'Simulated invoice outage'}});
      return json(res,200,found.invoice);
    }
    if(url.pathname==='/v1/invoice_payments') {
      const found=findInvoice(url.searchParams.get('invoice'));
      if(!found) return json(res,404,{error:{type:'invalid_request_error',message:'Unknown fixture'}});
      const payments=found.invoice.payments||{data:[],has_more:false};
      return json(res,200,{object:'list',data:payments.data||[],has_more:payments.has_more===true,url:'/v1/invoice_payments'});
    }
    let fixture;
    if(url.pathname.startsWith('/v1/checkout/sessions/')) fixture=[...snapshots.values()].find(f=>f.session&&f.session.id===segments.at(-1));
    else if(url.pathname.startsWith('/v1/subscriptions/')) fixture=snapshots.get(segments.at(-1));
    else if(url.pathname.startsWith('/v1/payment_intents/')) {
      const intentId=segments.at(-1);
      const owner=[...snapshots.values()].find(f=>(f.paymentIntent&&f.paymentIntent.id===intentId)||(f.paymentIntents&&f.paymentIntents[intentId]));
      if(!owner) return json(res,404,{error:{type:'invalid_request_error',message:'Unknown fixture'}});
      if(owner.providerFailure) return json(res,503,{error:{type:'api_error',message:'Simulated provider outage'}});
      return json(res,200,owner.paymentIntent&&owner.paymentIntent.id===intentId?owner.paymentIntent:owner.paymentIntents[intentId]);
    }
    else if(url.pathname.startsWith('/v1/charges/')) {
      const found=findCharge(segments.at(-1));
      if(!found) return json(res,404,{error:{type:'invalid_request_error',message:'Unknown fixture'}});
      if(found.fixture.providerFailure) return json(res,503,{error:{type:'api_error',message:'Simulated provider outage'}});
      if(found.fixture.chargeFailure) return json(res,503,{error:{type:'api_error',message:'Simulated charge outage'}});
      if(found.fixture.failedChargeIds&&found.fixture.failedChargeIds.includes(found.charge.id)) return json(res,503,{error:{type:'api_error',message:'Simulated charge outage'}});
      return json(res,200,found.charge);
    }
    else if(url.pathname==='/v1/invoices') fixture=snapshots.get(url.searchParams.get('subscription'));
    if(!fixture) return json(res,404,{error:{type:'invalid_request_error',message:'Unknown fixture'}});
    if(fixture.providerFailure) return json(res,503,{error:{type:'api_error',message:'Simulated provider outage'}});
    if(url.pathname.startsWith('/v1/checkout/sessions/')) return json(res,200,fixture.session);
    if(url.pathname.startsWith('/v1/subscriptions/')) return json(res,200,fixture.subscription);
    return json(res,200,{object:'list',data:fixture.paidInvoices||[],has_more:fixture.invoiceListHasMore===true,url:'/v1/invoices'});
  });
  const providerUrl=new URL(await listen(provider));
  stripe=new Stripe('sk_test_local_fixture_only',{host:providerUrl.hostname,port:Number(providerUrl.port),
    protocol:'http',maxNetworkRetries:0,timeout:5000});
  process.env.STRIPE_ACCOUNT_ID=account;process.env.STRIPE_SECRET_KEY='sk_test_local_fixture_only';
  process.env.STRIPE_WEBHOOK_SECRET=webhookSecret;process.env.STRIPE_ATOMIC_FULFILLMENT='1';
  handler=loadSource('pages/api/webhooks/stripe.ts').default;
  app=http.createServer(async(req,res)=>{
    if(req.url!=='/api/webhooks/stripe') return json(res,404,{error:'Unknown fixture route'});
    res.status=code=>{res.statusCode=code;return res;};
    res.json=value=>{res.setHeader('Content-Type','application/json');res.end(JSON.stringify(value));return res;};
    try { await handler(req,res); } catch { json(res,500,{error:'Unhandled route exception'}); }
  });
  appUrl=await listen(app);
}
async function seed(options={}) {
  const id=randomUUID(),person=randomUUID(),suffix=id.replace(/-/g,'');
  const f={id,person,offer:`http-${suffix}`,customer:`cus_${suffix}`,sub:`sub_${suffix}`,sessionId:`cs_${suffix}`,
    providerFailure:false,paidInvoices:[]};
  await pool.query('INSERT INTO public.people(id) VALUES($1)',[person]);
  await pool.query('INSERT INTO public.offers(offer_key,assigns_program_slug,billing_model) VALUES($1,$2,$3)',[f.offer,'baseline','subscription']);
  await pool.query('INSERT INTO public.offer_entitlements(offer_key,entitlement_key,duration_days) VALUES($1,$2,$3)',[f.offer,'journal',null]);
  await pool.query('INSERT INTO public.stripe_customer_accounts(person_id,stripe_account_id,livemode,stripe_customer_id) VALUES($1,$2,false,$3)',[person,account,f.customer]);
  await pool.query('INSERT INTO public.stripe_offer_instances(id,person_id,offer_key,stripe_customer_id,stripe_checkout_session_id) VALUES($1,$2,$3,$4,$5)',[id,person,f.offer,f.customer,f.sessionId]);
  const now=Math.floor(Date.now()/1000),meta={person_id:person,offer_key:f.offer,billing_model:'subscription'};
  f.invoice={id:`in_${suffix}`,object:'invoice',customer:f.customer,livemode:false,currency:'usd',status:'paid',
    amount_remaining:0,post_payment_credit_notes_amount:0,status_transitions:{paid_at:now-50},
    parent:{type:'subscription_details',subscription_details:{subscription:f.sub}},
    lines:{object:'list',has_more:false,data:[{id:`il_${suffix}`,object:'line_item',invoice:`in_${suffix}`,
      livemode:false,currency:'usd',quantity:1,amount:2499,period:{start:now-100,end:now+86400},
      parent:{type:'subscription_item_details',subscription_item_details:{subscription:f.sub,subscription_item:`si_${suffix}`,proration:false}},
      pricing:{type:'price_details',price_details:{price:`price_${suffix}`}}}]}};
  f.subscription={id:f.sub,object:'subscription',livemode:false,customer:f.customer,status:'active',metadata:meta,
    latest_invoice:f.invoice,items:{object:'list',has_more:false,data:[{id:`si_${suffix}`,quantity:1,
      price:{id:`price_${suffix}`,currency:'usd',recurring:{usage_type:'licensed'}}}]}};
  f.session={id:f.sessionId,object:'checkout.session',livemode:false,customer:f.customer,mode:'subscription',
    status:'complete',payment_status:options.unpaid?'unpaid':'paid',subscription:f.sub,payment_intent:null,metadata:meta};
  snapshots.set(f.sub,f);return f;
}
function eventFor(f,type='checkout.session.completed') {
  const object=type.startsWith('checkout.')?structuredClone(f.session)
    :type.startsWith('invoice.')?structuredClone(f.invoice)
    :type==='charge.succeeded'?structuredClone(f.charge)
    :structuredClone(f.subscription);
  return {id:`evt_${randomUUID().replace(/-/g,'')}`,object:'event',type,created:Math.floor(Date.now()/1000),livemode:false,
    data:{object}};
}
async function deliver(event,options={}) {
  const payload=JSON.stringify(event);
  const signature=stripe.webhooks.generateTestHeaderString({payload,secret:webhookSecret,
    ...(options.old?{timestamp:Math.floor(Date.now()/1000)-600}:{})});
  const response=await fetch(`${appUrl}/api/webhooks/stripe`,{method:'POST',
    headers:{'Content-Type':'application/json',...(options.missing?{}:{'stripe-signature':signature})},
    body:options.tampered?payload+' ':payload,signal:AbortSignal.timeout(15000)});
  return {status:response.status,body:await response.json()};
}
async function readState(f) {
  const instance=(await pool.query('SELECT status,fulfillment_revision::text AS revision FROM public.stripe_offer_instances WHERE id=$1',[f.id])).rows[0];
  const grants=(await pool.query('SELECT id,is_active,starts_at,ends_at FROM public.person_entitlements WHERE person_id=$1',[f.person])).rows;
  const programs=(await pool.query('SELECT id,status FROM public.program_assignments WHERE person_id=$1',[f.person])).rows;
  const checkout=(await pool.query("SELECT count(*)::int n FROM public.checkout_events WHERE event_type='checkout_completed' AND person_id=$1",[f.person])).rows[0].n;
  return {instance,grants,programs,checkout};
}
async function receipt(event) {return (await pool.query('SELECT * FROM public.stripe_events WHERE stripe_event_id=$1',[event.id])).rows[0];}
function assertActive(state) {
  assert.equal(state.instance.status,'active');assert.equal(state.grants.length,1);assert.equal(state.grants[0].is_active,true);
  assert.equal(state.programs.length,1);assert.equal(state.programs[0].status,'active');
}
async function main() {
  await start();
  for(const role of ['anon','authenticated']) {
    const denied=client(role);
    for(const table of ['stripe_customer_accounts','person_entitlements','stripe_events','stripe_offer_instances']) {
      const result=await denied.from(table).select('*').limit(1);assert(result.error,`${role} could read ${table}`);
    }
    const result=await denied.rpc('fd_commit_stripe_fulfillment',{p_input:{}});
    assert(result.error && ['42501','PGRST202'].includes(result.error.code),'RPC must be inaccessible to client roles');
  }
  pass('real JWT roles deny client reads and fulfillment RPC over PostgREST HTTP');

  const f=await seed(),first=eventFor(f);
  for(const options of [{missing:true},{tampered:true},{old:true}]) {
    const before=dbTraffic.length,providerBefore=providerTraffic.length;
    assert.equal((await deliver(first,options)).status,400);assert.equal(dbTraffic.length,before);assert.equal(providerTraffic.length,providerBefore);
  }
  pass('real Stripe SDK rejects missing, altered and stale signatures before database/provider calls');
  for(const patch of [{livemode:true},{account:'acct_WrongFixture'}]) {
    const wrong={...first,...patch},before=dbTraffic.length;
    assert.equal((await deliver(wrong)).status,400);assert.equal(dbTraffic.length,before);
  }
  pass('signed wrong-account and live-mode events fail before persistence');

  assert.equal((await deliver(first)).status,200);
  const active=await readState(f);assertActive(active);assert.equal(active.checkout,1);assert((await receipt(first)).processed_at);
  assert(dbTraffic.some(r=>r.method==='POST'&&r.path==='/rpc/fd_commit_stripe_fulfillment'));
  pass('raw HTTP webhook traverses real SDKs and commits purchase, access, program and receipt');
  assert.equal((await deliver(first)).body.duplicate,true);assert.deepEqual(await readState(f),active);
  pass('redelivered signed event returns duplicate without new grants or revision changes');

  f.paidInvoices=[structuredClone(f.invoice)];
  f.subscription.latest_invoice={...structuredClone(f.invoice),id:`in_draft_${f.id}`,status:'draft',amount_remaining:2499};
  assert.equal((await deliver(eventFor(f,'customer.subscription.updated'))).status,200);assertActive(await readState(f));
  pass('actual HTTP invoice history preserves already-paid access during draft renewal');
  f.paidInvoices=[];f.subscription.status='past_due';f.subscription.latest_invoice.status='open';
  assert.equal((await deliver(eventFor(f,'invoice.payment_failed'))).status,200);
  const suspended=await readState(f);assert.equal(suspended.instance.status,'canceled');assert.equal(suspended.grants[0].is_active,false);assert.equal(suspended.programs[0].status,'inactive');
  pass('verified loss of paid coverage suspends purchase-specific grants and program atomically');
  f.subscription.status='active';f.subscription.latest_invoice=f.invoice;
  assert.equal((await deliver(eventFor(f,'invoice.paid'))).status,200);
  const recovered=await readState(f);assertActive(recovered);assert.equal(recovered.grants[0].id,active.grants[0].id);
  assert.deepEqual(recovered.grants[0].starts_at,active.grants[0].starts_at);
  pass('payment recovery over real HTTP restores the same grant and original start date');
  f.subscription.status='canceled';
  assert.equal((await deliver(eventFor(f,'customer.subscription.deleted'))).status,200);
  assert.equal((await deliver(eventFor(f,'invoice.paid'))).status,200);
  const ended=await readState(f);assert.equal(ended.instance.status,'ended');assert.equal(ended.grants[0].is_active,false);
  pass('late paid invoice after terminal cancellation cannot reopen access');

  const unpaid=await seed({unpaid:true});assert.equal((await deliver(eventFor(unpaid))).status,200);
  assert.equal((await readState(unpaid)).grants.length,0);
  unpaid.session.payment_status='paid';assert.equal((await deliver(eventFor(unpaid,'checkout.session.async_payment_succeeded'))).status,200);assertActive(await readState(unpaid));
  pass('unpaid checkout creates no access until signed asynchronous payment confirmation');
  const trial=await seed();trial.session.payment_status='no_payment_required';trial.subscription.status='trialing';trial.subscription.trial_end=Math.floor(Date.now()/1000)+86400;
  assert.equal((await deliver(eventFor(trial))).status,200);assertActive(await readState(trial));
  pass('valid no-payment-required trial is fulfilled through the same atomic HTTP path');

  const outage=await seed(),retryEvent=eventFor(outage);outage.providerFailure=true;
  assert.equal((await deliver(retryEvent)).status,500);assert.equal((await readState(outage)).grants.length,0);
  const failedReceipt=await receipt(retryEvent);assert.equal(failedReceipt.processed_at,null);assert.equal(failedReceipt.processing_token,null);
  outage.providerFailure=false;assert.equal((await deliver(retryEvent)).status,200);assertActive(await readState(outage));
  pass('real provider HTTP failure releases the receipt and redelivery recovers without partial grants');

  const rollback=await seed(),rollbackEvent=eventFor(rollback);
  await pool.query('INSERT INTO public.offer_entitlements(offer_key,entitlement_key,duration_days) VALUES($1,$2,$3)',[rollback.offer,'zz-invalid',-1]);
  assert.equal((await deliver(rollbackEvent)).status,500);
  const untouched=await readState(rollback);assert.equal(untouched.grants.length,0);assert.equal(untouched.programs.length,0);assert.equal(untouched.instance.revision,'0');assert.equal(untouched.checkout,0);
  assert.equal((await receipt(rollbackEvent)).processed_at,null);
  await pool.query('DELETE FROM public.offer_entitlements WHERE offer_key=$1 AND entitlement_key=$2',[rollback.offer,'zz-invalid']);
  assert.equal((await deliver(rollbackEvent)).status,200);assertActive(await readState(rollback));
  pass('PostgREST SQL failure rolls back the earlier grant and remains replayable');

  const lost=await seed(),lostEvent=eventFor(lost);droppedRpcResponse=true;
  assert.equal((await deliver(lostEvent)).status,500);const committed=await readState(lost);assertActive(committed);assert((await receipt(lostEvent)).processed_at);
  assert.equal((await deliver(lostEvent)).body.duplicate,true);assert.deepEqual(await readState(lost),committed);
  pass('lost HTTP response after commit is recovered from the durable receipt without double fulfillment');

  const racing=await seed(),raceEvent=eventFor(racing);
  const responses=await Promise.all(Array.from({length:8},()=>deliver(raceEvent)));
  assert(responses.some(r=>r.status===200));assert(responses.every(r=>[200,503].includes(r.status)));
  assert.equal((await deliver(raceEvent)).status,200);
  const raced=await readState(racing);assertActive(raced);assert.equal(raced.instance.revision,'1');assert.equal(raced.checkout,1);
  pass('eight concurrent signed HTTP deliveries commit one purchase revision');

  // Test both reclaim predicates over actual HTTP. Keep the winner pending
  // until every competitor finishes, then verify stale-token fencing.
  const store=loadSource('lib/stripe/stripeWebhookEventStore.ts');
  for(const kind of ['released','expired']) {
    const identity={id:`evt_claim_${randomUUID().replace(/-/g,'')}`,type:'checkout.session.completed',created:Math.floor(Date.now()/1000)};
    const expiry=kind==='expired'?new Date(Date.now()-10000).toISOString():null;
    await pool.query('INSERT INTO public.stripe_events(stripe_event_id,type,processing_token,processing_lease_expires_at) VALUES($1,$2,$3,$4)',[identity.id,identity.type,'old_fixture_token',expiry]);
    const attempts=await Promise.allSettled(Array.from({length:8},()=>store.claimStripeEvent(identity)));
    const winners=attempts.filter(result=>result.status==='fulfilled');
    assert.equal(winners.length,1);assert.equal(winners[0].value.status,'claimed');
    for(const result of attempts.filter(result=>result.status==='rejected')) assert.match(String(result.reason),/already being processed/);
    const winningToken=winners[0].value.token;
    await assert.rejects(store.completeStripeEvent(identity.id,'old_fixture_token'),/exclusive claim/);
    await store.releaseStripeEvent(identity.id,'old_fixture_token');
    assert.equal((await receipt(identity)).processing_token,winningToken);
    await store.completeStripeEvent(identity.id,winningToken);
    assert.equal((await store.claimStripeEvent(identity)).status,'processed');
    pass(`eight concurrent ${kind}-lease HTTP reclaims choose one owner and reject the stale token`);
  }
  const expiredPurchase=await seed(),expiredEvent=eventFor(expiredPurchase);
  await pool.query("INSERT INTO public.stripe_events(stripe_event_id,type,processing_token,processing_lease_expires_at) VALUES($1,$2,$3,now()-interval '1 second')",[expiredEvent.id,expiredEvent.type,'crashed_fixture_token']);
  assert.equal((await deliver(expiredEvent)).status,200);assertActive(await readState(expiredPurchase));
  assert((await receipt(expiredEvent)).processed_at);
  pass('signed event reclaims an expired lease and completes fulfillment over HTTP');

  await pool.query(`CREATE TABLE IF NOT EXISTS public.commercial_amount_facts (
    id TEXT PRIMARY KEY,
    stripe_object_id TEXT NOT NULL,
    checkout_session_id TEXT,
    kind TEXT NOT NULL CHECK (kind IN ('charge', 'refund', 'dispute')),
    amount_cents INTEGER NOT NULL,
    currency TEXT NOT NULL CHECK (currency = 'usd'),
    occurred_at TIMESTAMPTZ NOT NULL,
    source TEXT NOT NULL CHECK (source = 'stripe_amount_ledger'),
    payment_role TEXT,
    CONSTRAINT commercial_amount_facts_payment_role_check CHECK (
      payment_role IS NULL
      OR (
        kind = 'charge'
        AND source = 'stripe_amount_ledger'
        AND (
          (payment_role IN ('checkout_payment', 'subscription_initial', 'subscription_first_after_trial') AND checkout_session_id IS NOT NULL)
          OR (payment_role = 'subscription_renewal' AND checkout_session_id IS NULL)
        )
      )
    )
  )`);
  await pool.query('ALTER TABLE public.commercial_amount_facts ENABLE ROW LEVEL SECURITY');
  await pool.query(`DO $$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'commercial_runtime') THEN
      CREATE ROLE commercial_runtime LOGIN PASSWORD 'isolated_fixture_only' NOSUPERUSER NOBYPASSRLS NOINHERIT;
    ELSE
      ALTER ROLE commercial_runtime LOGIN PASSWORD 'isolated_fixture_only' NOSUPERUSER NOBYPASSRLS NOINHERIT;
    END IF;
  END $$`);
  await pool.query('GRANT CONNECT ON DATABASE postgres TO commercial_runtime');
  await pool.query('GRANT USAGE ON SCHEMA public TO commercial_runtime');
  await pool.query('REVOKE ALL ON TABLE public.commercial_amount_facts FROM PUBLIC, anon, authenticated, service_role, commercial_runtime');
  await pool.query(`DO $$ BEGIN
    IF NOT EXISTS (
      SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'commercial_amount_facts' AND policyname = 'commercial_runtime_all'
    ) THEN
      CREATE POLICY commercial_runtime_all ON public.commercial_amount_facts FOR ALL TO commercial_runtime USING (true) WITH CHECK (true);
    END IF;
  END $$`);
  const denied = await pool.connect();
  try {
    await denied.query('BEGIN');
    await denied.query('SET LOCAL ROLE service_role');
    await assert.rejects(denied.query(`INSERT INTO public.commercial_amount_facts (
      id, stripe_object_id, checkout_session_id, kind, amount_cents, currency, occurred_at, source
    ) VALUES ('ch_denied', 'ch_denied', NULL, 'charge', 100, 'usd', now(), 'stripe_amount_ledger')`), /permission denied/);
    await denied.query('ROLLBACK');
  } finally {
    denied.release();
  }
  pass('service_role cannot insert a charge fact');
  await pool.query('GRANT SELECT, INSERT, UPDATE ON TABLE public.commercial_amount_facts TO commercial_runtime');
  process.env.COMMERCIAL_PGHOST='127.0.0.1';
  process.env.COMMERCIAL_PGPORT='5432';
  process.env.COMMERCIAL_PGUSER='commercial_runtime';
  process.env.COMMERCIAL_PGPASSWORD='isolated_fixture_only';
  process.env.COMMERCIAL_PGDATABASE='postgres';
  delete process.env.FD_VERIFIED_CHARGE_LEDGER;
  const disabledCharge=await seedCapturedPayment();
  const disabledEvent=eventFor(disabledCharge);
  assert.equal((await deliver(disabledEvent)).status,200);
  assertActive(await readState(disabledCharge));
  assert.equal((await pool.query('SELECT count(*)::int AS n FROM public.commercial_amount_facts WHERE id=$1',[disabledCharge.charge.id])).rows[0].n,0);
  const disabledProvider=providerTraffic.length, disabledDb=dbTraffic.length;
  assert.equal((await deliver(disabledEvent)).body.duplicate,true);
  assert.equal(providerTraffic.length,disabledProvider);
  assert(dbTraffic.slice(disabledDb).every(row=>row.path.startsWith('/stripe_events')));
  assert.equal((await readState(disabledCharge)).checkout,1);
  pass('disabled charge writer fulfills once and a duplicate does no provider or ledger work');
  process.env.FD_VERIFIED_CHARGE_LEDGER='on';
  const paidCharge=await seedCapturedPayment();
  const paidEvent=eventFor(paidCharge);
  assert.equal((await deliver(paidEvent)).status,200);
  const stored=async()=> (await pool.query('SELECT count(*)::int AS n, coalesce(max(amount_cents),0)::int AS amount, max(checkout_session_id) AS session FROM public.commercial_amount_facts WHERE id=$1',[paidCharge.charge.id])).rows[0];
  let row=await stored();
  assert.equal(row.n,1);assert.equal(row.amount,2499);assert.equal(row.session,paidCharge.sessionId);
  assert.equal((await pool.query('SELECT payment_role FROM public.commercial_amount_facts WHERE id=$1',[paidCharge.charge.id])).rows[0].payment_role,'checkout_payment');
  const paidState=await readState(paidCharge);
  assert.equal((await deliver(paidEvent)).body.duplicate,true);
  assert.deepEqual(await readState(paidCharge),paidState);
  assert.equal((await deliver(eventFor(paidCharge,'charge.succeeded'))).status,200);
  assert.equal((await deliver(eventFor(paidCharge,'invoice.paid'))).status,200);
  row=await stored();
  assert.equal(row.n,1);assert.equal(row.amount,2499);assert.equal(row.session,paidCharge.sessionId);
  pass('captured charge is stored once across checkout, charge, and invoice retries');
  const partial=await seedCapturedPayment({amountCaptured:1200});
  assert.equal((await deliver(eventFor(partial))).status,200);
  const partialRow=(await pool.query('SELECT count(*)::int AS n, max(amount_cents)::int AS amount FROM public.commercial_amount_facts WHERE id=$1',[partial.charge.id])).rows[0];
  assert.equal(partialRow.n,1);assert.equal(partialRow.amount,1200);
  pass('partial capture stores captured cents once');
  const trialCharge=await seedCapturedPayment({paymentStatus:'no_payment_required',intent:false});
  const trialPaths=providerTraffic.length;
  assert.equal((await deliver(eventFor(trialCharge))).status,200);
  assert.equal((await pool.query('SELECT count(*)::int AS n FROM public.commercial_amount_facts WHERE checkout_session_id=$1',[trialCharge.sessionId])).rows[0].n,0);
  assert(!providerTraffic.slice(trialPaths).some(route=>route.startsWith('/v1/charges/')||route.startsWith('/v1/invoices')));
  pass('no-payment-required session does not store a paid charge');
  const uncaptured=await seedCapturedPayment({captured:false});
  assert.equal((await deliver(eventFor(uncaptured))).status,200);
  assert.equal((await pool.query('SELECT count(*)::int AS n FROM public.commercial_amount_facts WHERE id=$1',[uncaptured.charge.id])).rows[0].n,0);
  pass('uncaptured charge is not a verified payment');
  const renewal = await seedCapturedPayment();
  assert.equal((await deliver(eventFor(renewal, 'invoice.paid'))).status, 200);
  assert.equal((await deliver(eventFor(renewal, 'charge.succeeded'))).status, 200);
  assert.equal((await pool.query('SELECT count(*)::int AS n FROM public.commercial_amount_facts WHERE id=$1', [renewal.charge.id])).rows[0].n, 0);
  pass('a charge without its checkout session is not stored as a paid acquisition');
  const mismatch=await seedCapturedPayment({chargeCustomer:'cus_OtherFixture'});
  const mismatchEvent=eventFor(mismatch);
  assert.equal((await deliver(mismatchEvent)).status,200);
  assertActive(await readState(mismatch));
  assert.equal((await pool.query('SELECT count(*)::int AS n FROM public.commercial_amount_facts WHERE id=$1',[mismatch.charge.id])).rows[0].n,0);
  assert.equal((await deliver(mismatchEvent)).body.duplicate,true);
  assert.equal((await readState(mismatch)).grants.length,1);
  pass('charge customer mismatch stores nothing and does not grant again');
  const intentMismatch=await seedCapturedPayment({intentCustomer:'cus_OtherFixture'});
  assert.equal((await deliver(eventFor(intentMismatch))).status,200);
  assert.equal((await pool.query('SELECT count(*)::int AS n FROM public.commercial_amount_facts WHERE checkout_session_id=$1',[intentMismatch.sessionId])).rows[0].n,0);
  pass('payment intent customer mismatch stores nothing');
  const asyncPay=await seedCapturedPayment({paymentStatus:'unpaid'});
  const asyncStarted=eventFor(asyncPay);
  assert.equal((await deliver(asyncStarted)).status,200);
  assert.equal((await readState(asyncPay)).grants.length,0);
  assert.equal((await pool.query('SELECT count(*)::int AS n FROM public.commercial_amount_facts WHERE id=$1',[asyncPay.charge.id])).rows[0].n,0);
  asyncPay.session.payment_status='paid';
  const asyncEvent=eventFor(asyncPay,'checkout.session.async_payment_succeeded');
  assert.equal((await deliver(asyncEvent)).status,200);
  assertActive(await readState(asyncPay));
  const asyncRow=(await pool.query('SELECT count(*)::int AS n, max(amount_cents)::int AS amount, max(checkout_session_id) AS session FROM public.commercial_amount_facts WHERE id=$1',[asyncPay.charge.id])).rows[0];
  assert.equal(asyncRow.n,1);assert.equal(asyncRow.amount,2499);assert.equal(asyncRow.session,asyncPay.sessionId);
  const asyncState=await readState(asyncPay);
  assert.equal((await deliver(asyncEvent)).body.duplicate,true);
  assert.deepEqual(await readState(asyncPay),asyncState);
  pass('async payment stores one charge and redelivery does not grant or record again');
  const subBlocked=await seed();
  const subPaths=providerTraffic.length;
  assert.equal((await deliver(eventFor(subBlocked))).status,200);
  assertActive(await readState(subBlocked));
  assert.equal((await pool.query('SELECT count(*)::int AS n FROM public.commercial_amount_facts WHERE checkout_session_id=$1',[subBlocked.sessionId])).rows[0].n,0);
  const subRoutes=providerTraffic.slice(subPaths);
  assert(!subRoutes.some(route=>route.startsWith('/v1/charges/')||route.startsWith('/v1/payment_intents/')||route.startsWith('/v1/invoices')));
  pass('subscription checkout without a payment intent does not invent a charge from an invoice');
  const subPaid=await seed();
  const subSuffix=subPaid.id.replace(/-/g,'');
  subPaid.paymentIntent={id:`pi_${subSuffix}`,object:'payment_intent',livemode:false,customer:subPaid.customer,latest_charge:`ch_${subSuffix}`};
  subPaid.charge={id:`ch_${subSuffix}`,object:'charge',livemode:false,customer:subPaid.customer,payment_intent:`pi_${subSuffix}`,status:'succeeded',captured:true,paid:true,amount:2499,amount_captured:2499,currency:'usd',created:Math.floor(Date.now()/1000)};
  subPaid.session.payment_intent=subPaid.paymentIntent.id;
  const subEvent=eventFor(subPaid);
  assert.equal((await deliver(subEvent)).status,200);
  const subRow=(await pool.query('SELECT count(*)::int AS n, max(amount_cents)::int AS amount, max(checkout_session_id) AS session FROM public.commercial_amount_facts WHERE id=$1',[subPaid.charge.id])).rows[0];
  assert.equal(subRow.n,1);assert.equal(subRow.amount,2499);assert.equal(subRow.session,subPaid.sessionId);
  assert.equal((await deliver(subEvent)).body.duplicate,true);
  assert.equal((await pool.query('SELECT count(*)::int AS n FROM public.commercial_amount_facts WHERE id=$1',[subPaid.charge.id])).rows[0].n,1);
  pass('subscription checkout stores a charge only when the session exposes that payment intent');
  const trialSub=await seed();
  trialSub.session.payment_status='no_payment_required';
  trialSub.subscription.status='trialing';
  trialSub.subscription.trial_end=Math.floor(Date.now()/1000)+86400;
  trialSub.subscription.latest_invoice={...trialSub.invoice,id:`in_trial_${trialSub.id}`,charge:`ch_trial_${trialSub.id}`};
  assert.equal((await deliver(eventFor(trialSub))).status,200);
  assertActive(await readState(trialSub));
  assert.equal((await pool.query(`SELECT count(*)::int AS n FROM public.commercial_amount_facts WHERE checkout_session_id=$1 OR id=$2`,[trialSub.sessionId,`ch_trial_${trialSub.id}`])).rows[0].n,0);
  pass('trial subscription access is not stored as a captured charge');
  const tamperBefore=providerTraffic.length;
  assert.equal((await deliver(paidEvent,{tampered:true})).status,400);
  assert.equal(providerTraffic.length,tamperBefore);
  row=await stored();
  assert.equal(row.n,1);assert.equal(row.session,paidCharge.sessionId);
  pass('a bad signature does not repair or replace a stored charge');
  const firstChargeId=paidCharge.charge.id;
  paidCharge.charge=null;
  const conflict=await seedCapturedPayment({chargeId:firstChargeId});
  assert.equal((await deliver(eventFor(conflict))).status,200);
  assertActive(await readState(conflict));
  row=(await pool.query('SELECT count(*)::int AS n, coalesce(max(amount_cents),0)::int AS amount, max(checkout_session_id) AS session FROM public.commercial_amount_facts WHERE id=$1',[firstChargeId])).rows[0];
  assert.equal(row.n,1);assert.equal(row.amount,2499);assert.equal(row.session,paidCharge.sessionId);
  assert.equal((await pool.query('SELECT count(*)::int AS n FROM public.commercial_amount_facts WHERE checkout_session_id=$1',[conflict.sessionId])).rows[0].n,0);
  const ledger=loadSource('lib/stripe/verifiedChargeLedger.ts');
  await assert.rejects(
    ledger.insertVerifiedChargeFact({id:firstChargeId,checkoutSessionId:paidCharge.sessionId,amountCents:100,occurredAt:new Date().toISOString()},false),
    error=>error instanceof ledger.VerifiedChargeConflict,
  );
  row=(await pool.query('SELECT count(*)::int AS n, max(amount_cents)::int AS amount, max(checkout_session_id) AS session FROM public.commercial_amount_facts WHERE id=$1',[firstChargeId])).rows[0];
  assert.equal(row.n,1);assert.equal(row.amount,2499);assert.equal(row.session,paidCharge.sessionId);
  pass('a charge already linked to another checkout keeps the first fact');
  const outageCharge=await seedCapturedPayment();
  outageCharge.chargeFailure=true;
  const outageEvent=eventFor(outageCharge);
  assert.equal((await deliver(outageEvent)).status,500);
  assertActive(await readState(outageCharge));
  assert((await receipt(outageEvent)).processed_at);
  assert.equal((await pool.query('SELECT count(*)::int AS n FROM public.commercial_amount_facts WHERE id=$1',[outageCharge.charge.id])).rows[0].n,0);
  const outageState=await readState(outageCharge);
  assert.equal((await deliver(outageEvent)).status,500);
  assert.deepEqual(await readState(outageCharge),outageState);
  outageCharge.chargeFailure=false;
  assert.equal((await deliver(outageEvent)).status,200);
  const recoveredCharge=(await pool.query('SELECT count(*)::int AS n, max(amount_cents)::int AS amount FROM public.commercial_amount_facts WHERE id=$1',[outageCharge.charge.id])).rows[0];
  assert.equal(recoveredCharge.n,1);assert.equal(recoveredCharge.amount,2499);
  assert.deepEqual(await readState(outageCharge),outageState);
  pass('provider charge outage after fulfillment retries the charge without another grant');
  await pool.query('REVOKE INSERT, UPDATE ON TABLE public.commercial_amount_facts FROM commercial_runtime');
  const blocked = await seedCapturedPayment();
  const blockedEvent = eventFor(blocked);
  assert.equal((await deliver(blockedEvent)).status, 500);
  assertActive(await readState(blocked));
  assert((await receipt(blockedEvent)).processed_at);
  assert.equal((await pool.query('SELECT count(*)::int AS n FROM public.commercial_amount_facts WHERE id=$1', [blocked.charge.id])).rows[0].n, 0);
  const blockedState = await readState(blocked);
  assert.equal((await deliver(blockedEvent)).status, 500);
  assert.deepEqual(await readState(blocked), blockedState);
  await pool.query('GRANT SELECT, INSERT, UPDATE ON TABLE public.commercial_amount_facts TO commercial_runtime');
  assert.equal((await deliver(blockedEvent)).status, 200);
  const repaired=(await pool.query('SELECT count(*)::int AS n, max(amount_cents)::int AS amount, max(checkout_session_id) AS session FROM public.commercial_amount_facts WHERE id=$1',[blocked.charge.id])).rows[0];
  assert.equal(repaired.n,1);assert.equal(repaired.amount,2499);assert.equal(repaired.session,blocked.sessionId);
  assert.deepEqual(await readState(blocked), blockedState);
  assert.equal((await deliver(blockedEvent)).body.duplicate,true);
  assert.equal((await pool.query('SELECT count(*)::int AS n FROM public.commercial_amount_facts WHERE id=$1',[blocked.charge.id])).rows[0].n,1);
  pass('a failed charge write stays retryable and the recovered redelivery stores it once');
  process.env.FD_STRIPE_HTTP_LEGACY_STUB='allow';
  process.env.STRIPE_ATOMIC_FULFILLMENT='0';
  try {
    await pool.query('REVOKE INSERT, UPDATE ON TABLE public.commercial_amount_facts FROM commercial_runtime');
    const legacy=await seedCapturedPayment();
    const legacyEvent=eventFor(legacy);
    assert.equal((await deliver(legacyEvent)).status,500);
    const legacyState=await readState(legacy);
    assert.equal(legacyState.instance.status,'active');
    assert.equal(legacyState.grants.length,1);
    assert.equal(legacyState.programs.length,0);
    assert.equal(legacyState.checkout,1);
    assert((await receipt(legacyEvent)).processed_at);
    assert.equal((await pool.query('SELECT count(*)::int AS n FROM public.commercial_amount_facts WHERE id=$1',[legacy.charge.id])).rows[0].n,0);
    assert.equal((await deliver(legacyEvent)).status,500);
    assert.deepEqual(await readState(legacy),legacyState);
    await pool.query('GRANT SELECT, INSERT, UPDATE ON TABLE public.commercial_amount_facts TO commercial_runtime');
    assert.equal((await deliver(legacyEvent)).status,200);
    const legacyFact=(await pool.query('SELECT count(*)::int AS n, max(amount_cents)::int AS amount FROM public.commercial_amount_facts WHERE id=$1',[legacy.charge.id])).rows[0];
    assert.equal(legacyFact.n,1);assert.equal(legacyFact.amount,2499);
    assert.deepEqual(await readState(legacy),legacyState);
    pass('non-atomic receipt stays processed while the charge is retried without a second grant');
  } finally {
    delete process.env.FD_STRIPE_HTTP_LEGACY_STUB;
    process.env.STRIPE_ATOMIC_FULFILLMENT='1';
    await pool.query('GRANT SELECT, INSERT, UPDATE ON TABLE public.commercial_amount_facts TO commercial_runtime');
  }
  const immediate=await seed();
  assert.equal((await deliver(eventFor(immediate))).status,200);
  assertActive(await readState(immediate));
  assert.equal((await pool.query('SELECT count(*)::int AS n FROM public.commercial_amount_facts WHERE checkout_session_id=$1',[immediate.sessionId])).rows[0].n,0);
  const armed=armInvoice(immediate,{amountCaptured:2499});
  const decoyCharge=coverWithDecoy(immediate);
  const immediateEvent=eventFor(immediate,'invoice.paid');
  const immediateRoutes=providerTraffic.length;
  assert.equal((await deliver(immediateEvent)).status,200);
  const immediateRow=(await pool.query('SELECT count(*)::int AS n, max(amount_cents)::int AS amount, max(checkout_session_id) AS session FROM public.commercial_amount_facts WHERE id=$1',[armed.ch])).rows[0];
  assert.equal(immediateRow.n,1);assert.equal(immediateRow.amount,2499);assert.equal(immediateRow.session,immediate.sessionId);
  assert.equal((await pool.query('SELECT payment_role FROM public.commercial_amount_facts WHERE id=$1',[armed.ch])).rows[0].payment_role,'subscription_initial');
  assert.equal((await pool.query('SELECT count(*)::int AS n FROM public.commercial_amount_facts WHERE id=$1',[decoyCharge])).rows[0].n,0);
  const immediateTraffic=providerTraffic.slice(immediateRoutes);
  assert(immediateTraffic.includes(`/v1/invoices/${armed.invoiceId}`));
  assert(immediateTraffic.includes(`/v1/charges/${armed.ch}`));
  assert(!immediateTraffic.includes(`/v1/charges/${decoyCharge}`));
  const immediateState=await readState(immediate);
  assert.equal(immediateState.grants.length,1);assert.equal(immediateState.checkout,1);
  assert.equal((await deliver(immediateEvent)).body.duplicate,true);
  assert.deepEqual(await readState(immediate),immediateState);
  assert.equal((await pool.query('SELECT count(*)::int AS n FROM public.commercial_amount_facts WHERE id=$1',[armed.ch])).rows[0].n,1);
  pass('immediate subscription invoice stores captured cents on the original checkout and redelivery does not grant again');

  const trialFirst=await seed();
  trialFirst.session.payment_status='no_payment_required';
  trialFirst.subscription.status='trialing';
  trialFirst.subscription.trial_end=Math.floor(Date.now()/1000)+86400;
  assert.equal((await deliver(eventFor(trialFirst))).status,200);
  assert.equal((await pool.query('SELECT count(*)::int AS n FROM public.commercial_amount_facts WHERE checkout_session_id=$1',[trialFirst.sessionId])).rows[0].n,0);
  trialFirst.subscription.status='active';
  const zeroInvoice={id:`in_zero_${trialFirst.id.replace(/-/g,'')}`,object:'invoice',status:'paid',amount_paid:0,livemode:false,customer:trialFirst.customer,created:Math.floor(Date.now()/1000)-86400,currency:'usd',billing_reason:'subscription_create',parent:trialFirst.invoice.parent,payments:{object:'list',has_more:false,data:[]}};
  const firstPaid=armInvoice(trialFirst,{billingReason:'subscription_cycle',invoiceId:`in_first_${trialFirst.id.replace(/-/g,'')}`,extraInvoices:[zeroInvoice]});
  const trialEvent=eventFor(trialFirst,'invoice.paid');
  assert.equal((await deliver(trialEvent)).status,200);
  const trialRow=(await pool.query('SELECT count(*)::int AS n, max(amount_cents)::int AS amount, max(checkout_session_id) AS session FROM public.commercial_amount_facts WHERE id=$1',[firstPaid.ch])).rows[0];
  assert.equal(trialRow.n,1);assert.equal(trialRow.amount,2499);assert.equal(trialRow.session,trialFirst.sessionId);
  assert.equal((await pool.query('SELECT payment_role FROM public.commercial_amount_facts WHERE id=$1',[firstPaid.ch])).rows[0].payment_role,'subscription_first_after_trial');
  assert.equal((await readState(trialFirst)).grants.length,1);
  const firstInvoice=structuredClone(trialFirst.invoice);
  const firstCharge=structuredClone(trialFirst.charge);
  const firstIntent=structuredClone(trialFirst.paymentIntent);
  const cycleArm=armInvoice(trialFirst,{billingReason:'subscription_cycle',suffix:`${trialFirst.id}renew`,invoiceId:`in_renew_${trialFirst.id.replace(/-/g,'')}`,created:Math.floor(Date.now()/1000)+3600,extraInvoices:[firstInvoice],earlierCharge:firstCharge,earlierIntent:firstIntent});
  const renewalEvent=eventFor(trialFirst,'invoice.paid');
  assert.equal((await deliver(renewalEvent)).status,200);
  const renewalRow=(await pool.query('SELECT count(*)::int AS n, max(amount_cents)::int AS amount, max(checkout_session_id) AS session FROM public.commercial_amount_facts WHERE id=$1',[cycleArm.ch])).rows[0];
  assert.equal(renewalRow.n,1);assert.equal(renewalRow.amount,2499);assert.equal(renewalRow.session,null);
  assert.equal((await pool.query('SELECT payment_role FROM public.commercial_amount_facts WHERE id=$1',[cycleArm.ch])).rows[0].payment_role,'subscription_renewal');
  assert.equal((await pool.query('SELECT count(*)::int AS n FROM public.commercial_amount_facts WHERE checkout_session_id=$1',[trialFirst.sessionId])).rows[0].n,1);
  assert.equal((await readState(trialFirst)).grants.length,1);
  assert.equal((await deliver(renewalEvent)).body.duplicate,true);
  assert.equal((await pool.query('SELECT count(*)::int AS n FROM public.commercial_amount_facts WHERE id=$1',[cycleArm.ch])).rows[0].n,1);
  pass('first payment after a zero trial stays on the checkout, and the next cycle is renewal cash without a second grant');

  const delayed=await seed();
  assert.equal((await deliver(eventFor(delayed))).status,200);
  const earlierChargeId=`ch_earlier_${delayed.id.replace(/-/g,'')}`;
  const earlierIntentId=`pi_earlier_${delayed.id.replace(/-/g,'')}`;
  const earlierInvoice={id:`in_earlier_${delayed.id.replace(/-/g,'')}`,object:'invoice',status:'paid',amount_paid:2499,livemode:false,customer:delayed.customer,created:Math.floor(Date.now()/1000)-86400,currency:'usd',billing_reason:'subscription_create',parent:delayed.invoice.parent,payments:{object:'list',has_more:false,data:[{id:`inpay_earlier_${delayed.id.replace(/-/g,'')}`,object:'invoice_payment',status:'paid',payment:{type:'payment_intent',payment_intent:earlierIntentId}}]}};
  const delayedArm=armInvoice(delayed,{billingReason:'subscription_cycle',suffix:`${delayed.id}late`,invoiceId:`in_late_${delayed.id.replace(/-/g,'')}`,extraInvoices:[earlierInvoice],earlierCharge:{id:earlierChargeId,object:'charge',livemode:false,customer:delayed.customer,payment_intent:earlierIntentId,status:'succeeded',captured:true,paid:true,amount:2499,amount_captured:2499,currency:'usd',created:Math.floor(Date.now()/1000)-86400},earlierIntent:{id:earlierIntentId,object:'payment_intent',livemode:false,customer:delayed.customer,latest_charge:earlierChargeId},failedChargeIds:[earlierChargeId]});
  const delayedEvent=eventFor(delayed,'invoice.paid');
  assert.equal((await deliver(delayedEvent)).status,500);
  assert.equal((await readState(delayed)).grants.length,1);
  assert.equal((await pool.query('SELECT count(*)::int AS n FROM public.commercial_amount_facts WHERE id=$1',[delayedArm.ch])).rows[0].n,0);
  delayed.failedChargeIds=[];
  assert.equal((await deliver(delayedEvent)).status,200);
  const delayedRow=(await pool.query('SELECT count(*)::int AS n, max(checkout_session_id) AS session FROM public.commercial_amount_facts WHERE id=$1',[delayedArm.ch])).rows[0];
  assert.equal(delayedRow.n,1);assert.equal(delayedRow.session,null);
  assert.equal((await readState(delayed)).grants.length,1);
  pass('an unproven earlier invoice retries, then the recovered cycle is stored as renewal cash');

  await pool.query('REVOKE INSERT, UPDATE ON TABLE public.commercial_amount_facts FROM commercial_runtime');
  const blockedInvoice=await seed();
  assert.equal((await deliver(eventFor(blockedInvoice))).status,200);
  const blockedArm=armInvoice(blockedInvoice,{billingReason:'subscription_create'});
  const blockedInvoiceEvent=eventFor(blockedInvoice,'invoice.paid');
  assert.equal((await deliver(blockedInvoiceEvent)).status,500);
  const blockedInvoiceState=await readState(blockedInvoice);
  assert.equal(blockedInvoiceState.grants.length,1);
  assert.equal((await pool.query('SELECT count(*)::int AS n FROM public.commercial_amount_facts WHERE id=$1',[blockedArm.ch])).rows[0].n,0);
  assert.equal((await deliver(blockedInvoiceEvent)).status,500);
  assert.deepEqual(await readState(blockedInvoice),blockedInvoiceState);
  await pool.query('GRANT SELECT, INSERT, UPDATE ON TABLE public.commercial_amount_facts TO commercial_runtime');
  assert.equal((await deliver(blockedInvoiceEvent)).status,200);
  const blockedInvoiceRow=(await pool.query('SELECT count(*)::int AS n, max(amount_cents)::int AS amount, max(checkout_session_id) AS session FROM public.commercial_amount_facts WHERE id=$1',[blockedArm.ch])).rows[0];
  assert.equal(blockedInvoiceRow.n,1);assert.equal(blockedInvoiceRow.amount,2499);assert.equal(blockedInvoiceRow.session,blockedInvoice.sessionId);
  assert.deepEqual(await readState(blockedInvoice),blockedInvoiceState);
  pass('a failed invoice write stays retryable and the recovered redelivery stores it once');

  const mismatchInvoice=await seed();
  assert.equal((await deliver(eventFor(mismatchInvoice))).status,200);
  armInvoice(mismatchInvoice,{invoiceCustomer:'cus_OtherFixture'});
  assert.equal((await deliver(eventFor(mismatchInvoice,'invoice.paid'))).status,200);
  assert.equal((await readState(mismatchInvoice)).grants.length,1);
  assert.equal((await pool.query('SELECT count(*)::int AS n FROM public.commercial_amount_facts WHERE checkout_session_id=$1',[mismatchInvoice.sessionId])).rows[0].n,0);
  pass('invoice customer mismatch stores nothing and does not grant again');

  const ambiguous=await seed();
  assert.equal((await deliver(eventFor(ambiguous))).status,200);
  const ambiguousArm=armInvoice(ambiguous);
  ambiguous.invoice.payments={object:'list',has_more:false,data:[
    {id:'inpay_one',object:'invoice_payment',status:'paid',payment:{type:'payment_intent',payment_intent:ambiguousArm.pi}},
    {id:'inpay_two',object:'invoice_payment',status:'paid',payment:{type:'payment_intent',payment_intent:'pi_other_fixture'}},
  ]};
  ambiguous.paidInvoices=[ambiguous.invoice];
  assert.equal((await deliver(eventFor(ambiguous,'invoice.paid'))).status,200);
  assert.equal((await pool.query('SELECT count(*)::int AS n FROM public.commercial_amount_facts WHERE id=$1',[ambiguousArm.ch])).rows[0].n,0);
  assert.equal((await readState(ambiguous)).grants.length,1);
  pass('two paid invoice payment intents are not guessed into one charge');

  delete process.env.FD_VERIFIED_CHARGE_LEDGER;
  const quiet=await seed();
  assert.equal((await deliver(eventFor(quiet))).status,200);
  armInvoice(quiet);
  const quietEvent=eventFor(quiet,'invoice.paid');
  const quietMark=providerTraffic.length;
  assert.equal((await deliver(quietEvent)).status,200);
  const quietRoutes=providerTraffic.slice(quietMark);
  assert(!quietRoutes.some(route=>route===`/v1/invoices/${quiet.invoice.id}`||route==='/v1/invoice_payments'||route.startsWith('/v1/charges/')||route.startsWith('/v1/payment_intents/')));
  assert.equal((await pool.query('SELECT count(*)::int AS n FROM public.commercial_amount_facts WHERE checkout_session_id=$1',[quiet.sessionId])).rows[0].n,0);
  const quietAgain=providerTraffic.length;
  assert.equal((await deliver(quietEvent)).body.duplicate,true);
  assert.equal(providerTraffic.length,quietAgain);
  process.env.FD_VERIFIED_CHARGE_LEDGER='on';
  assert.equal((await pool.query('SELECT count(*)::int AS n FROM public.commercial_amount_facts WHERE checkout_session_id=$1',[quiet.sessionId])).rows[0].n,0);
  pass('flag-off invoice work does not read a payment, and enabling the flag does not replay it');

  const bare=await seed();
  assert.equal((await deliver(eventFor(bare))).status,200);
  const bareArm=armInvoice(bare,{bare:true,billingReason:'subscription_create'});
  assert.equal((await deliver(eventFor(bare,'invoice.paid'))).status,200);
  const bareRow=(await pool.query('SELECT count(*)::int AS n, max(checkout_session_id) AS session FROM public.commercial_amount_facts WHERE id=$1',[bareArm.ch])).rows[0];
  assert.equal(bareRow.n,1);assert.equal(bareRow.session,bare.sessionId);
  pass('a legacy invoice charge with no payment intent is accepted only from the invoice payment');

  const loose=detachedPaidInvoice();
  assert.equal((await deliver(eventFor(loose,'invoice.paid'))).status,200);
  assert.equal((await pool.query('SELECT count(*)::int AS n FROM public.commercial_amount_facts WHERE id=$1',[loose.charge.id])).rows[0].n,0);
  pass('a subscription invoice with no durable purchase is not stored as collected cash');

  process.env.FD_STRIPE_HTTP_LEGACY_STUB='allow';
  process.env.STRIPE_ATOMIC_FULFILLMENT='0';
  try {
    await pool.query('REVOKE INSERT, UPDATE ON TABLE public.commercial_amount_facts FROM commercial_runtime');
    const legacyInvoice=await seed();
    assert.equal((await deliver(eventFor(legacyInvoice))).status,200);
    const beforeInvoice=await readState(legacyInvoice);
    const legacyArm=armInvoice(legacyInvoice,{billingReason:'subscription_create'});
    const legacyInvoiceEvent=eventFor(legacyInvoice,'invoice.paid');
    assert.equal((await deliver(legacyInvoiceEvent)).status,500);
    const afterFailure=await readState(legacyInvoice);
    assert.equal(afterFailure.grants.length,1);
    assert.equal(afterFailure.grants[0].id,beforeInvoice.grants[0].id);
    assert.equal(afterFailure.checkout,beforeInvoice.checkout);
    assert.equal((await pool.query('SELECT count(*)::int AS n FROM public.commercial_amount_facts WHERE id=$1',[legacyArm.ch])).rows[0].n,0);
    await pool.query('GRANT SELECT, INSERT, UPDATE ON TABLE public.commercial_amount_facts TO commercial_runtime');
    assert.equal((await deliver(legacyInvoiceEvent)).status,200);
    const legacyInvoiceRow=(await pool.query('SELECT count(*)::int AS n, max(amount_cents)::int AS amount, max(checkout_session_id) AS session FROM public.commercial_amount_facts WHERE id=$1',[legacyArm.ch])).rows[0];
    assert.equal(legacyInvoiceRow.n,1);assert.equal(legacyInvoiceRow.amount,2499);assert.equal(legacyInvoiceRow.session,legacyInvoice.sessionId);
    assert.deepEqual(await readState(legacyInvoice),afterFailure);
    assert.equal((await deliver(legacyInvoiceEvent)).body.duplicate,true);
    assert.deepEqual(await readState(legacyInvoice),afterFailure);
    pass('non-atomic invoice repair stores one charge and does not grant again');
  } finally {
    delete process.env.FD_STRIPE_HTTP_LEGACY_STUB;
    process.env.STRIPE_ATOMIC_FULFILLMENT='1';
    await pool.query('GRANT SELECT, INSERT, UPDATE ON TABLE public.commercial_amount_facts TO commercial_runtime');
  }

  const noTrial=await seed();
  assert.equal((await deliver(eventFor(noTrial))).status,200);
  const noTrialArm=armInvoice(noTrial,{billingReason:'subscription_cycle'});
  assert.equal((await deliver(eventFor(noTrial,'invoice.paid'))).status,200);
  assert.equal((await pool.query('SELECT count(*)::int AS n FROM public.commercial_amount_facts WHERE id=$1',[noTrialArm.ch])).rows[0].n,0);
  assert.equal((await readState(noTrial)).grants.length,1);
  pass('a cycle with no proven trial invoice is not labeled first-after-trial');

  const bounded=await seed();
  assert.equal((await deliver(eventFor(bounded))).status,200);
  const boundedArm=armInvoice(bounded,{billingReason:'subscription_create',listHasMore:true});
  assert.equal((await deliver(eventFor(bounded,'invoice.paid'))).status,200);
  assert.equal((await pool.query('SELECT count(*)::int AS n FROM public.commercial_amount_facts WHERE id=$1',[boundedArm.ch])).rows[0].n,0);
  pass('invoice history past the bound is not stored and is not retried');

  const ordered=await seed();
  assert.equal((await deliver(eventFor(ordered))).status,200);
  const earlyCreated=Math.floor(Date.now()/1000)-86400;
  const lateCreated=earlyCreated+3600;
  const suffix=ordered.id.replace(/-/g,'');
  const earlyChargeId=`ch_early_${suffix}`;
  const earlyIntentId=`pi_early_${suffix}`;
  const earlyInvoice={id:`in_early_${suffix}`,object:'invoice',status:'paid',amount_paid:2499,livemode:false,customer:ordered.customer,created:earlyCreated,currency:'usd',billing_reason:'subscription_create',parent:ordered.invoice.parent,payments:{object:'list',has_more:false,data:[{id:`inpay_early_${suffix}`,object:'invoice_payment',status:'paid',payment:{type:'payment_intent',payment_intent:earlyIntentId}}]}};
  const earlyCharge={id:earlyChargeId,object:'charge',livemode:false,customer:ordered.customer,payment_intent:earlyIntentId,status:'succeeded',captured:true,paid:true,amount:2499,amount_captured:2499,currency:'usd',created:earlyCreated};
  const earlyIntent={id:earlyIntentId,object:'payment_intent',livemode:false,customer:ordered.customer,latest_charge:earlyChargeId};
  const lateArm=armInvoice(ordered,{billingReason:'subscription_cycle',suffix:`${ordered.id}latepaid`,invoiceId:`in_latepaid_${suffix}`,created:lateCreated,extraInvoices:[earlyInvoice],earlierCharge:earlyCharge,earlierIntent:earlyIntent});
  const lateEvent=eventFor(ordered,'invoice.paid');
  assert.equal((await deliver(lateEvent)).status,200);
  const lateStored=(await pool.query('SELECT payment_role, checkout_session_id FROM public.commercial_amount_facts WHERE id=$1',[lateArm.ch])).rows[0];
  assert.equal(lateStored.payment_role,'subscription_renewal');
  assert.equal(lateStored.checkout_session_id,null);
  const lateInvoice=structuredClone(ordered.invoice);
  ordered.invoice=earlyInvoice;
  ordered.charge=earlyCharge;
  ordered.paymentIntent=earlyIntent;
  ordered.paidInvoices=[earlyInvoice, lateInvoice];
  ordered.extraInvoices=[lateInvoice];
  assert.equal((await deliver(eventFor(ordered,'invoice.paid'))).status,200);
  const earlyStored=(await pool.query('SELECT payment_role, checkout_session_id FROM public.commercial_amount_facts WHERE id=$1',[earlyChargeId])).rows[0];
  assert.equal(earlyStored.payment_role,'subscription_initial');
  assert.equal(earlyStored.checkout_session_id,ordered.sessionId);
  const lateKept=(await pool.query('SELECT payment_role, checkout_session_id FROM public.commercial_amount_facts WHERE id=$1',[lateArm.ch])).rows[0];
  assert.deepEqual(lateKept,lateStored);
  ordered.invoice={...lateInvoice,billing_reason:'subscription_create'};
  ordered.charge=ordered.charges[lateArm.ch];
  ordered.paymentIntent={id:lateArm.pi,object:'payment_intent',livemode:false,customer:ordered.customer,latest_charge:lateArm.ch};
  ordered.paidInvoices=[ordered.invoice];
  ordered.extraInvoices=[];
  assert.equal((await deliver(lateEvent)).status,200);
  assert.deepEqual((await pool.query('SELECT payment_role, checkout_session_id FROM public.commercial_amount_facts WHERE id=$1',[lateArm.ch])).rows[0],lateStored);
  assert.equal((await readState(ordered)).grants.length,1);
  pass('a later invoice stored first stays a renewal when the earlier charge arrives, and its role is not overwritten');

  const legacyRole=await seed();
  assert.equal((await deliver(eventFor(legacyRole))).status,200);
  const legacyRoleArm=armInvoice(legacyRole,{billingReason:'subscription_create'});
  await pool.query(`INSERT INTO public.commercial_amount_facts (
    id, stripe_object_id, checkout_session_id, kind, amount_cents, currency, occurred_at, source, payment_role
  ) VALUES ($1,$1,NULL,'charge',2499,'usd',now(),'stripe_amount_ledger',NULL)`,[legacyRoleArm.ch]);
  assert.equal((await deliver(eventFor(legacyRole,'invoice.paid'))).status,200);
  const legacyRoleRow=(await pool.query('SELECT payment_role, checkout_session_id, amount_cents FROM public.commercial_amount_facts WHERE id=$1',[legacyRoleArm.ch])).rows[0];
  assert.equal(legacyRoleRow.payment_role,null);
  assert.equal(legacyRoleRow.checkout_session_id,legacyRole.sessionId);
  assert.equal(legacyRoleRow.amount_cents,2499);
  pass('a legacy unknown role is not classified on a later write');

  const groups=await pool.query(`SELECT checkout_session_id, count(*)::int AS n, sum(amount_cents)::int AS cents FROM public.commercial_amount_facts WHERE kind='charge' AND checkout_session_id IS NOT NULL GROUP BY checkout_session_id`);
  assert(groups.rows.length>0);
  assert(groups.rows.every(group=>group.n===1 && group.cents>0));
  const renewalCash=await pool.query(`SELECT count(*)::int AS n, coalesce(sum(amount_cents),0)::int AS cents FROM public.commercial_amount_facts WHERE kind='charge' AND checkout_session_id IS NULL`);
  assert(renewalCash.rows[0].n>=2);assert(renewalCash.rows[0].cents>0);
  pass('each linked checkout has one charge fact and renewal cash stays unlinked');

  assert(providerTraffic.every(route=>route.startsWith('/v1/')));
  console.log(`RESULT: ${passed} application/PostgREST HTTP scenarios passed`);
  console.log('BOUNDARY: Stripe service is loopback-simulated; no hosted Auth, Checkout UI or external webhook delivery tested.');
}
function armInvoice(f, options={}) {
  const now=Math.floor(Date.now()/1000);
  const suffix=String(options.suffix||f.id).replace(/-/g,'');
  const pi=options.paymentIntentId||`pi_${suffix}`;
  const ch=options.chargeId||`ch_${suffix}`;
  const amount=options.amount??2499;
  const amountCaptured=options.amountCaptured??amount;
  f.paymentIntent={id:pi,object:'payment_intent',livemode:false,customer:options.intentCustomer||f.customer,latest_charge:ch};
  f.charge={id:ch,object:'charge',livemode:false,customer:options.chargeCustomer||f.customer,payment_intent:options.bare?null:pi,status:'succeeded',captured:true,paid:true,amount,amount_captured:amountCaptured,currency:'usd',created:options.created||now};
  f.charges=f.charges||{};
  f.charges[ch]=f.charge;
  f.paymentIntents=f.paymentIntents||{};
  f.paymentIntents[pi]=f.paymentIntent;
  if(options.earlierCharge) f.charges[options.earlierCharge.id]=options.earlierCharge;
  if(options.earlierIntent) f.paymentIntents[options.earlierIntent.id]=options.earlierIntent;
  const invoiceId=options.invoiceId||f.invoice.id;
  f.invoice={
    ...f.invoice,
    id:invoiceId,
    status:'paid',
    amount_paid:options.amountPaid??amountCaptured,
    amount_remaining:0,
    billing_reason:options.billingReason||'subscription_create',
    created:options.created||now,
    customer:options.invoiceCustomer||f.customer,
    livemode:false,
    currency:'usd',
    payments:options.payments||{object:'list',has_more:false,data:[{
      id:`inpay_${suffix}`,object:'invoice_payment',status:'paid',
      payment:options.bare?{type:'charge',charge:ch}:{type:'payment_intent',payment_intent:pi},
    }]},
  };
  f.extraInvoices=options.extraInvoices||[];
  f.paidInvoices=[f.invoice, ...f.extraInvoices];
  f.invoiceListHasMore=options.listHasMore===true;
  f.failedChargeIds=options.failedChargeIds||[];
  return {pi,ch,invoiceId};
}
function coverWithDecoy(f) {
  const id=`in_decoy_${f.id.replace(/-/g,'')}`;
  const charge=`ch_decoy_${f.id.replace(/-/g,'')}`;
  const decoy=structuredClone(f.invoice);
  decoy.id=id;
  decoy.amount_paid=99999;
  decoy.payments={object:'list',has_more:false,data:[]};
  delete decoy.charge;
  if(decoy.lines&&Array.isArray(decoy.lines.data)) {
    for(const line of decoy.lines.data) line.invoice=id;
  }
  f.subscription.latest_invoice=decoy;
  return charge;
}
function detachedPaidInvoice() {
  const suffix=randomUUID().replace(/-/g,'');
  const sub=`sub_${suffix}`,customer=`cus_${suffix}`,pi=`pi_${suffix}`,ch=`ch_${suffix}`,now=Math.floor(Date.now()/1000);
  const invoice={id:`in_${suffix}`,object:'invoice',status:'paid',amount_paid:2499,billing_reason:'subscription_create',customer,livemode:false,created:now,currency:'usd',parent:{type:'subscription_details',subscription_details:{subscription:sub}},payments:{object:'list',has_more:false,data:[{id:`inpay_${suffix}`,object:'invoice_payment',status:'paid',payment:{type:'payment_intent',payment_intent:pi}}]}};
  const f={customer,sub,invoice,paidInvoices:[invoice],charge:{id:ch,object:'charge',livemode:false,customer,payment_intent:pi,status:'succeeded',captured:true,paid:true,amount:2499,amount_captured:2499,currency:'usd',created:now},paymentIntent:{id:pi,object:'payment_intent',livemode:false,customer,latest_charge:ch},subscription:{id:sub,object:'subscription',livemode:false,customer,status:'active',metadata:{},latest_invoice:{id:`in_latest_${suffix}`,status:'paid'},items:{object:'list',has_more:false,data:[]}}};
  snapshots.set(sub,f);
  return f;
}
async function seedCapturedPayment(options={}) {
  const id=randomUUID(),person=randomUUID(),suffix=id.replace(/-/g,'');
  const sessionId=`cs_${suffix}`,pi=`pi_${suffix}`,ch=`ch_${suffix}`;
  const f={id,person,offer:`pay-${suffix}`,customer:`cus_${suffix}`,sessionId,paidInvoices:[]};
  await pool.query('INSERT INTO public.people(id) VALUES($1)',[person]);
  await pool.query("INSERT INTO public.offers(offer_key,assigns_program_slug,billing_model) VALUES($1,'baseline','one_time')",[f.offer]);
  await pool.query('INSERT INTO public.offer_entitlements(offer_key,entitlement_key,duration_days) VALUES($1,$2,NULL)',[f.offer,'journal']);
  await pool.query('INSERT INTO public.stripe_customer_accounts(person_id,stripe_account_id,livemode,stripe_customer_id) VALUES($1,$2,false,$3)',[person,account,f.customer]);
  const intent=options.intent===false?null:pi;
  await pool.query('INSERT INTO public.stripe_offer_instances(id,person_id,offer_key,stripe_customer_id,stripe_checkout_session_id,stripe_payment_intent_id) VALUES($1,$2,$3,$4,$5,$6)',[id,person,f.offer,f.customer,sessionId,intent]);
  const meta={person_id:person,offer_key:f.offer,billing_model:'one_time'};
  const captured=options.captured!==false;
  const amount=options.amount??2499;
  const amountCaptured=options.amountCaptured??(captured?amount:0);
  const chargeId=options.chargeId||ch;
  const now=Math.floor(Date.now()/1000);
  f.session={id:sessionId,object:'checkout.session',livemode:false,customer:f.customer,mode:'payment',status:'complete',
    payment_status:options.paymentStatus||'paid',subscription:null,payment_intent:intent,metadata:meta};
  f.paymentIntent={id:pi,object:'payment_intent',livemode:false,customer:options.intentCustomer||f.customer,latest_charge:chargeId};
  f.charge={id:chargeId,object:'charge',livemode:false,customer:options.chargeCustomer||f.customer,payment_intent:pi,status:captured?'succeeded':'pending',captured,paid:captured,
    amount,amount_captured:amountCaptured,currency:'usd',created:now};
  f.invoice={id:`in_${suffix}`,object:'invoice',livemode:false,customer:f.customer,charge:ch};
  snapshots.set(sessionId,f);
  return f;
}
main().catch(error=>{console.error('HTTP integration failed:',error.message);process.exitCode=1;}).finally(async()=>{
  for(const server of [app,provider,gateway]) if(server) {server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
  await pool.end();
  if(startedPostgrest) startedPostgrest.kill('SIGTERM');
  if(startedContainer) {try{execFileSync('docker',['rm','-f',containerName],{stdio:'pipe',timeout:15000});}catch{process.exitCode=1;}}
  fs.rmSync(tmp,{recursive:true,force:true});
});
