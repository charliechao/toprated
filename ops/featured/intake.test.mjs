import test from 'node:test';
import assert from 'node:assert/strict';
import {createHmac} from 'node:crypto';
import worker from './intake.mjs';
const origin='https://toprated.nz', prefix=origin+'/featured-listing/';
const form={business_name:'Test Plumbing Firm',website:'https://firm.example.nz/services',industry:'Construction',city:'Auckland',name:'Test Owner',email:'owner@example.nz',message:'Residential repairs',terms:'accepted'};
function setup(){
 const apps=new Map(), pays=new Map();
 const db={prepare(sql){return {bind(...params){return {params,sql,async run(){apps.set(params[0],params);},async first(){return apps.has(params[0])?{id:params[0]}:null;}};}};},async batch([p]){if(!pays.has(p.params[0]))pays.set(p.params[0],p.params);}};
 return {apps,pays,CHECKOUT_ENABLED:'yes',STRIPE_MODE:'live',INTAKE_DB:db,INTAKE_LIMIT:{limit:async()=>({success:true})},PAYMENT_URL:'https://buy.stripe.com/fake',PAYMENT_LINK:'plink_fake',STRIPE_SIGNING_SECRET:'whsec_fake'};
}
function apply(env, fields=form, site=origin){
 return worker.fetch(new Request(prefix+'apply',{method:'POST',headers:{origin:site,'CF-Connecting-IP':'192.0.2.4'},body:new URLSearchParams(fields)}),env);
}
function post(env,event,{valid=true,seconds=0}={}){
 const body=JSON.stringify(event), t=Math.floor(Date.now()/1000)+seconds;
 const sig=createHmac('sha256',valid?env.STRIPE_SIGNING_SECRET:'wrong').update(t+'.'+body).digest('hex');
 return worker.fetch(new Request(prefix+'stripe-webhook',{method:'POST',headers:{'stripe-signature':'t='+t+',v1='+sig},body}),env);
}
function paid(app, extra={}){
 return {livemode:true,type:'checkout.session.completed',data:{object:{id:'cs_live_fixture',status:'complete',mode:'subscription',subscription:'sub_fixture',payment_link:'plink_fake',payment_status:'paid',amount_total:1900,currency:'nzd',automatic_tax:{status:'complete'},total_details:{amount_tax:248},customer_details:{address:{country:'NZ'}},client_reference_id:app,metadata:{project:'toprated',offer:'featured-self-serve'},...extra}}};
}
test('new application saves once and goes to Stripe without customer details in the URL',async()=>{
 const env=setup(),r=await apply(env);assert.equal(r.status,303);const u=new URL(r.headers.get('location'));
 assert.equal(u.origin,'https://buy.stripe.com');assert.equal(u.searchParams.size,1);assert.ok(env.apps.has(u.searchParams.get('client_reference_id')));
 assert.equal(env.pays.size,0);
});
test('missing terms, cross-origin, closed checkout and rate limiting fail closed',async()=>{
 const env=setup();assert.equal((await apply(env,{...form,terms:'no'})).status,422);
 assert.equal((await apply(env,form,'https://unrelated.example')).status,403);
 assert.equal((await apply({...env,CHECKOUT_ENABLED:'no'})).status,503);
 assert.equal((await apply({...env,INTAKE_LIMIT:{limit:async()=>({success:false})}})).status,429);
 assert.equal(env.apps.size,0);
});
test('payment requires fresh valid signature, correct link, mode, matching amount and GST; duplicate events stay idempotent',async()=>{
 const env=setup();await apply(env);const id=[...env.apps.keys()][0];
 assert.equal((await post(env,paid(id),{valid:false})).status,400);
 assert.equal((await post(env,paid(id),{seconds:-360})).status,400);
 await post(env,paid(id,{payment_link:'plink_tradeconnect'}));
 await post(env,paid(id,{payment_status:'unpaid'}));
 await post(env,{...paid(id),livemode:false});assert.equal(env.pays.size,0);
 await post(env,paid(id));await post(env,paid(id));assert.equal(env.pays.size,1);
 assert.equal(env.pays.get('cs_live_fixture').at(-1),'paid_pending');
 await post(env,paid(id,{id:'cs_live_bad_tax',total_details:{amount_tax:0}}));
 assert.equal(env.pays.get('cs_live_bad_tax').at(-1),'verify_payment');
 await post(env,paid('someone-else',{id:'cs_live_unmatched'}));
 assert.equal(env.pays.get('cs_live_unmatched').at(-1),'unmatched');
});
