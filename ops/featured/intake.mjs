const PREFIX = '/featured-listing/';
const CURRENCY = 'nzd', AMOUNT = 1900;
const ID = /^tr_[a-f0-9-]{36}$/;
const INDUSTRIES = new Set(['Hospitality', 'Construction', 'Professional Services', 'Retail', 'Healthcare', 'Automotive', 'Other']);
const CITIES = new Set(['Auckland', 'Wellington', 'Christchurch', 'Hamilton', 'Tauranga', 'Dunedin', 'Nationwide', 'Other']);
const HEAD = {'Cache-Control':'no-store','X-Robots-Tag':'noindex, nofollow','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer','Content-Security-Policy':"default-src 'none'; base-uri 'none'; frame-ancestors 'none'"};
const reply = (s, status=200) => new Response(s, {status,headers:HEAD});
const validLink = env => /^https:\/\/buy\.stripe\.com\/[a-zA-Z0-9]+$/.test(env.PAYMENT_URL || '') && /^plink_[A-Za-z0-9]+$/.test(env.PAYMENT_LINK || '');
const formError = (status, message) => new Response('<!doctype html><html lang="en-NZ"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>TopRated NZ featured listing</title><main><h1>TopRated NZ featured listing</h1><p>'+message+'</p><p><a href="/contact">Back to the application</a> · <a href="mailto:info@toprated.nz">Contact TopRated NZ</a></p></main></html>',{status,headers:{...HEAD,'Content-Type':'text/html; charset=utf-8'}});
async function bounded(req, max) {
  if (Number(req.headers.get('content-length')) > max || !req.body) return null;
  const reader = req.body.getReader();
  const chunks = []; let total=0;
  for (;;) {
    const {done,value}=await reader.read();
    if (done) break;
    total+=value.length;
    if(total>max){ await reader.cancel(); return null; }
    chunks.push(value);
  }
  const data=new Uint8Array(total); let offset=0;
  for(const chunk of chunks){data.set(chunk,offset);offset+=chunk.length;}
  try{return new TextDecoder('utf-8',{fatal:true}).decode(data);}catch{return null;}
}
function field(data, key, max) {
  const all=data.getAll(key);
  if(all.length!==1) return '';
  const val=all[0].trim();
  return val.length<=max && !/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/.test(val) ? val : '';
}
export async function apply(req,env) {
  if(env.CHECKOUT_ENABLED!=='yes'||!validLink(env)||!env.INTAKE_DB||!env.INTAKE_LIMIT||!env.STRIPE_SIGNING_SECRET) return formError(503,'Checkout is temporarily unavailable. No payment was taken.');
  const origin=req.headers.get('origin');
  if (origin !== 'https://toprated.nz' && origin !== 'https://www.toprated.nz') return formError(403,'Please use the application on TopRated.nz.');
  if (req.headers.get('content-type')?.split(';')[0].trim().toLowerCase()!=='application/x-www-form-urlencoded') return formError(415,'Please use the website application form.');
  const address=req.headers.get('CF-Connecting-IP');
  if(!address || !(await env.INTAKE_LIMIT.limit({key:address})).success) return formError(429,'Too many attempts. Please try again in a minute.');
  const raw=await bounded(req,9000);
  if(raw===null) return formError(413,'The application was too long. Please shorten your description.');
  const data=new URLSearchParams(raw);
  const business=field(data,'business_name',150), industry=field(data,'industry',80), city=field(data,'city',80), name=field(data,'name',120), email=field(data,'email',254).toLowerCase(), message=field(data,'message',1200);
  let website;
  try {const u=new URL(field(data,'website',450)); if (!['http:','https:'].includes(u.protocol)||u.username||u.password||!u.hostname.includes('.')) throw Error(); website=u.origin+u.pathname;}catch{}
  if (!business||!website||!INDUSTRIES.has(industry)||!CITIES.has(city)||!name||!message||!/^\S+@[^\s@]+\.[^\s@]+$/.test(email)||data.get('company_fax')||data.getAll('terms').length!==1||data.get('terms')!=='accepted') return formError(422,'Please check the required details and accept the listing terms. No payment was taken.');
  const id='tr_'+crypto.randomUUID();
  await env.INTAKE_DB.prepare('INSERT INTO featured_applications (id,business,website,industry,city,contact_name,email,description) VALUES (?,?,?,?,?,?,?,?)').bind(id,business,website,industry,city,name,email,message).run();
  const link=new URL(env.PAYMENT_URL);
  link.searchParams.set('client_reference_id',id);
  return new Response(null,{status:303,headers:{...HEAD,Location:link.toString()}});
}
async function verify(body, header, secret, now) {
  if(!body||!header||header.length>1500||!/^whsec_[A-Za-z0-9]+$/.test(secret||'')) return false;
  const fields=header.split(',').map(x=>x.trim().split('='));
  const stamps=fields.filter(x=>x[0]==='t');
  if(stamps.length!==1||!/^\d{10}$/.test(stamps[0][1])||Math.abs(now-Number(stamps[0][1]))>300) return false;
  const encoder=new TextEncoder();
  const key=await crypto.subtle.importKey('raw',encoder.encode(secret),{name:'HMAC',hash:'SHA-256'},false,['verify']);
  const payload=encoder.encode(stamps[0][1]+'.'+body);
  for (const [kind,hex] of fields){
    if(kind!=='v1'||!/^[a-f0-9]{64}$/.test(hex)) continue;
    const sig=Uint8Array.from(hex.match(/../g),x=>parseInt(x,16));
    if(await crypto.subtle.verify('HMAC',key,sig,payload)) return true;
  }
  return false;
}
export async function webhook(req,env,now=Math.floor(Date.now()/1000)) {
  if(!env.STRIPE_SIGNING_SECRET||!env.INTAKE_DB||!validLink(env)) return reply('Webhook unavailable',503);
  const raw=await bounded(req,196608);
  if(!await verify(raw,req.headers.get('stripe-signature'),env.STRIPE_SIGNING_SECRET,now)) return reply('Signature not verified',400);
  let event;
  try{event=JSON.parse(raw);}catch{return reply('Invalid Stripe event',400);}
  if(event.livemode!==(env.STRIPE_MODE==='live')) return reply('Ignored');
  const s=event.data?.object;
  if(!['checkout.session.completed','checkout.session.async_payment_succeeded'].includes(event.type)||
    s?.payment_link!==env.PAYMENT_LINK||s.metadata?.project!=='toprated'||s.metadata?.offer!=='featured-self-serve') return reply('Ignored');
  if(s.mode!=='subscription'||s.payment_status!=='paid') return reply('Not paid');
  if(!/^cs_[A-Za-z0-9_]+$/.test(s.id||'')||!/^sub_[A-Za-z0-9]+$/.test(s.subscription||'')) return reply('Invalid payment identifiers',400);
  const ref=s.client_reference_id;
  const app=ID.test(ref||'')?await env.INTAKE_DB.prepare('SELECT id FROM featured_applications WHERE id=?').bind(ref).first():null;
  const amount=Number.isInteger(s.amount_total)?s.amount_total:-1;
  const gst=Number.isInteger(s.total_details?.amount_tax)?s.total_details.amount_tax:-1;
  const currency=/^[a-z]{3}$/.test(s.currency||'')?s.currency:'unknown';
  const state=!app?'unmatched':(s.status==='complete'&&currency===CURRENCY&&amount===AMOUNT&&s.automatic_tax?.status==='complete'&&s.customer_details?.address?.country==='NZ'&&gst===248?'paid_pending':'verify_payment');
  const db=env.INTAKE_DB;
  await db.batch([
    db.prepare('INSERT INTO featured_payments (session_id,application_id,subscription_id,amount,currency,gst,payment_state) VALUES (?,?,?,?,?,?,?) ON CONFLICT(session_id) DO NOTHING').bind(s.id,app?.id||null,s.subscription,amount,currency,gst,state),
    ...(app?[db.prepare("UPDATE featured_applications SET review_state=? WHERE id=? AND review_state='unpaid'").bind(state,app.id)]:[])
  ]);
  return reply('Received');
}
export default {async fetch(req,env) {
  const path=new URL(req.url).pathname;
  try{
    if(req.method==='POST'&&path===PREFIX+'apply') return await apply(req,env);
    if(req.method==='POST'&&path===PREFIX+'stripe-webhook') return await webhook(req,env);
    return reply('Not found',404);
  }catch{
    if(path===PREFIX+'stripe-webhook') return reply('Please retry',503);
    return formError(503,'Checkout is temporarily unavailable. No payment was taken.');
  }
}};
