// iPrint.tj backend: Node 22+, SQLite (node:sqlite), pdfkit. Запуск: npm install && npm start
const http=require('http'),fs=require('fs'),path=require('path'),crypto=require('crypto');
const {DatabaseSync}=require('node:sqlite');
const {printTotal,serviceTotal,level}=require('./pricing'),{designPdf}=require('./pdf'),{notifyUser}=require('./notify');
const mailer=require('./shared/mailer'),kaspi=require('./shared/kaspi');
const DEMO=process.env.DEMO_MODE==='1',ADMIN=process.env.ADMIN_TOKEN||'',WH=process.env.WEBHOOK_SECRET||'dev-secret';
// В бою (DEMO_MODE≠1) без настоящих секретов не стартуем: иначе оплату можно подделать известным 'dev-secret'.
// Вебхук оплаты нужен только для будущего платёжного провайдера; без WEBHOOK_SECRET в бою он выключен.
if(!DEMO&&require.main===module){const errs=[];
  if(ADMIN.length<16)errs.push('ADMIN_TOKEN (не короче 16 символов)');
  if(process.env.WEBHOOK_SECRET&&process.env.WEBHOOK_SECRET.length<16)errs.push('WEBHOOK_SECRET не короче 16 символов (или уберите его)');
  if(mailer.provider()==='console'||!mailer.configured())errs.push('MAIL_PROVIDER (resend или brevo), MAIL_API_KEY и MAIL_FROM: без почты никто не сможет войти');
  if(errs.length){console.error('DEMO_MODE=0: задайте '+errs.join('; '));process.exit(1)}}
const WH_ON=DEMO||!!process.env.WEBHOOK_SECRET;
const PUBLIC=[path.join(__dirname,'public'),path.join(__dirname,'..')].find(d=>fs.existsSync(path.join(d,'index.html')));
const db=new DatabaseSync(process.env.DB_FILE||path.join(__dirname,'iprint.db'));
db.exec(`
CREATE TABLE IF NOT EXISTS users(id INTEGER PRIMARY KEY,email TEXT UNIQUE,phone TEXT,profile TEXT DEFAULT '{}',settings TEXT DEFAULT '{}',tg_chat TEXT,created INTEGER);
CREATE TABLE IF NOT EXISTS settings(k TEXT PRIMARY KEY,v TEXT);
CREATE TABLE IF NOT EXISTS otps(ident TEXT,code_hash TEXT,exp INTEGER,tries INTEGER DEFAULT 0,created INTEGER);
CREATE TABLE IF NOT EXISTS sessions(token_hash TEXT PRIMARY KEY,user_id INTEGER,exp INTEGER);
CREATE TABLE IF NOT EXISTS designs(user_id INTEGER,id TEXT,name TEXT,doc TEXT,updated INTEGER,PRIMARY KEY(user_id,id));
CREATE TABLE IF NOT EXISTS orders(id INTEGER PRIMARY KEY AUTOINCREMENT,user_id INTEGER,prod TEXT,q INTEGER,opts TEXT,total REAL,st INTEGER DEFAULT 0,pay_method TEXT,pay_status TEXT,pay_ref TEXT UNIQUE,contact_name TEXT,contact_phone TEXT,city TEXT,delivery INTEGER,design_id TEXT,design TEXT,created INTEGER);
CREATE TABLE IF NOT EXISTS reqs(id INTEGER PRIMARY KEY AUTOINCREMENT,user_id INTEGER,prod TEXT,descr TEXT,styles TEXT,pkg TEXT,urg INTEGER,total REAL,st INTEGER DEFAULT 0,pay_method TEXT,pay_status TEXT,pay_ref TEXT UNIQUE,draft TEXT,sketch TEXT,rev_txt TEXT,created INTEGER);
CREATE TABLE IF NOT EXISTS events(kind TEXT,ref TEXT,body TEXT,UNIQUE(kind,ref));
INSERT OR IGNORE INTO sqlite_sequence(name,seq) VALUES('orders',1000),('reqs',2000);`);
// Миграция со старой схемы (вход по телефону) на вход по почте
const colsOf=t=>db.prepare(`PRAGMA table_info(${t})`).all().map(c=>c.name);
if(!colsOf('users').includes('email'))db.exec(`BEGIN;CREATE TABLE users_new(id INTEGER PRIMARY KEY,email TEXT UNIQUE,phone TEXT,profile TEXT DEFAULT '{}',settings TEXT DEFAULT '{}',tg_chat TEXT,created INTEGER);
  INSERT INTO users_new(id,phone,profile,settings,tg_chat,created) SELECT id,phone,profile,settings,tg_chat,created FROM users;DROP TABLE users;ALTER TABLE users_new RENAME TO users;COMMIT;`);
if(colsOf('otps').includes('phone'))db.exec(`DROP TABLE otps;CREATE TABLE otps(ident TEXT,code_hash TEXT,exp INTEGER,tries INTEGER DEFAULT 0,created INTEGER);`);
for(const t of ['orders','reqs'])if(!colsOf(t).includes('receipt'))db.exec(`ALTER TABLE ${t} ADD COLUMN receipt TEXT`);
const getSettings=()=>Object.fromEntries(db.prepare('SELECT k,v FROM settings').all().map(r=>[r.k,r.v]));
const sha=s=>crypto.createHash('sha256').update(s).digest('hex'),now=()=>Date.now();
class HttpErr extends Error{constructor(c,m){super(m);this.code=c}}
const bad=(m,c=400)=>{throw new HttpErr(c,m)};
const send=(res,c,o,h={})=>{res.writeHead(c,{'content-type':'application/json','access-control-allow-origin':process.env.CORS_ORIGIN||'*',...h});res.end(JSON.stringify(o))};
const raw=(req,lim=25e6)=>new Promise((ok,no)=>{let b='',n=0;req.on('data',c=>{n+=c.length;if(n>lim){req.destroy();no(new HttpErr(413,'too large'))}else b+=c});req.on('end',()=>ok(b));req.on('error',no)});
const json=async req=>{try{return JSON.parse(await raw(req)||'{}')}catch(e){if(e instanceof HttpErr)throw e;bad('bad json')}};
const normEmail=e=>{const v=mailer.normEmail(e);if(!mailer.isEmail(v))bad('email');return v};
const rate=new Map();function limit(k,n,ms){const t=now(),a=(rate.get(k)||[]).filter(x=>t-x<ms);if(a.length>=n)bad('too many requests',429);a.push(t);rate.set(k,a)}
function authUser(req,u){const h=req.headers.authorization||'',t=h.startsWith('Bearer ')?h.slice(7):u&&u.searchParams.get('t');if(!t)bad('auth',401);
  const s=db.prepare('SELECT user_id FROM sessions WHERE token_hash=? AND exp>?').get(sha(t),now());if(!s)bad('auth',401);return db.prepare('SELECT * FROM users WHERE id=?').get(s.user_id)}
function isAdmin(req){const t=req.headers['x-admin-token']||'';if(!ADMIN||t.length!==ADMIN.length||!crypto.timingSafeEqual(Buffer.from(t),Buffer.from(ADMIN)))bad('admin',401)}
const spentOf=uid=>(db.prepare("SELECT COALESCE(SUM(total),0) s FROM (SELECT total FROM orders WHERE user_id=? AND pay_status IN('paid','cod') UNION ALL SELECT total FROM reqs WHERE user_id=? AND pay_status IN('paid','cod'))").get(uid,uid)).s;
const oOut=o=>({id:o.id,kind:'print',prod:o.prod,q:o.q,total:o.total,st:o.st,t:o.created,did:o.design_id,del:o.delivery,city:o.city,pay_status:o.pay_status,pay_method:o.pay_method});
const rOut=r=>({id:r.id,prod:r.prod,desc:r.descr,pkg:r.pkg,urg:r.urg,total:r.total,st:r.st,t:r.created,draft:r.draft?JSON.parse(r.draft):null,sketch:r.sketch||null,revTxt:r.rev_txt||'',pay_status:r.pay_status});
function state(u){return {email:u.email,phone:u.email||u.phone,prof:{...JSON.parse(u.profile||'{}')},set:JSON.parse(u.settings||'{}'),
  designs:db.prepare('SELECT * FROM designs WHERE user_id=? ORDER BY updated DESC').all(u.id).map(d=>({id:isNaN(d.id)?d.id:+d.id,name:d.name,doc:JSON.parse(d.doc),t:d.updated})),
  orders:db.prepare('SELECT * FROM orders WHERE user_id=? ORDER BY id DESC').all(u.id).map(oOut),
  reqs:db.prepare('SELECT * FROM reqs WHERE user_id=? ORDER BY id DESC').all(u.id).map(rOut),spent:spentOf(u.id),level:level(spentOf(u.id))}}
function validDoc(d){if(!d||!['card','flyer','invite','sticker','mug','tshirt'].includes(d.prod)||!Array.isArray(d.els)||d.els.length>300)bad('bad design');return d}
function payFor(method){ // cash → наложенный платёж; всё остальное → перевод на Kaspi по QR (подтверждает админ)
  if(method==='cash'||!method)return {status:'cod',ref:null,method:'cash'};const ref='pay_'+crypto.randomBytes(8).toString('hex');return {status:'pending',ref,url:`/pay/kaspi/${ref}`,method:'kaspi'}}
const findPay=ref=>{const o=db.prepare('SELECT * FROM orders WHERE pay_ref=?').get(ref);if(o)return {t:'orders',row:o,title:'Заказ №'+o.id};const r=db.prepare('SELECT * FROM reqs WHERE pay_ref=?').get(ref);return r?{t:'reqs',row:r,title:'Заявка на дизайн №'+r.id}:null};
async function markPaid(ref,ok){const o=db.prepare('SELECT * FROM orders WHERE pay_ref=?').get(ref),r=o?null:db.prepare('SELECT * FROM reqs WHERE pay_ref=?').get(ref);const row=o||r;if(!row)return null;
  if(!['pending','review'].includes(row.pay_status))return {duplicate:true};
  db.prepare(`UPDATE ${o?'orders':'reqs'} SET pay_status=? WHERE id=?`).run(ok?'paid':'failed',row.id);
  const u=db.prepare('SELECT * FROM users WHERE id=?').get(row.user_id);await notifyUser(u,ok?`iPrint.tj: оплата получена, ${o?'заказ':'заявка'} №${row.id}. Спасибо!`:`iPrint.tj: оплата по ${o?'заказу':'заявке'} №${row.id} не найдена. Ответьте на это письмо или свяжитесь с нами.`);return {status:ok?'paid':'failed'}}
const page=(t,b)=>`<!DOCTYPE html><meta charset=utf-8><meta name=viewport content="width=device-width,initial-scale=1"><title>${t}</title><body style="font-family:system-ui;max-width:420px;margin:40px auto;padding:0 16px">${b}`;
const sendFile=(res,f,type)=>{try{res.writeHead(200,{'content-type':type});res.end(fs.readFileSync(f))}catch(e){res.writeHead(404);res.end('not found')}};
const pdfOut=(res,design,name,proof)=>{res.writeHead(200,{'content-type':'application/pdf','content-disposition':`inline; filename="${name}.pdf"`});designPdf(design,{proof,title:name}).pipe(res)};

async function route(req,res){
  const u=new URL(req.url,'http://x'),m=req.method,p=u.pathname;
  if(m==='OPTIONS'){res.writeHead(204,{'access-control-allow-origin':process.env.CORS_ORIGIN||'*','access-control-allow-headers':'content-type,authorization,x-admin-token','access-control-allow-methods':'GET,POST,PUT,OPTIONS'});return res.end()}
  if(p==='/api/health')return send(res,200,{ok:true,demo:DEMO});
  // --- вход по почте (код в письме) ---
  if(m==='POST'&&p==='/api/auth/request'){const b=await json(req),em=normEmail(b.email);limit('otp:'+em,5,36e5);limit('otpip:'+req.socket.remoteAddress,30,36e5);
    const code=String(crypto.randomInt(100000,1000000));db.prepare('DELETE FROM otps WHERE ident=?').run(em);db.prepare('INSERT INTO otps(ident,code_hash,exp,created) VALUES(?,?,?,?)').run(em,sha(em+code),now()+10*6e4,now());
    try{await mailer.sendLoginCode(em,code,'iPrint.tj')}catch(e){console.error('mail',e.message);bad('mail failed',502)}
    return send(res,200,{ok:true,...(DEMO?{demo_code:code}:{})})}
  if(m==='POST'&&p==='/api/auth/verify'){const b=await json(req),em=normEmail(b.email);limit('ver:'+em,10,36e5);
    const o=db.prepare('SELECT * FROM otps WHERE ident=?').get(em);if(!o||o.exp<now()||o.tries>=5)bad('code expired',401);
    if(sha(em+String(b.code))!==o.code_hash){db.prepare('UPDATE otps SET tries=tries+1 WHERE ident=?').run(em);bad('wrong code',401)}
    db.prepare('DELETE FROM otps WHERE ident=?').run(em);db.prepare('INSERT OR IGNORE INTO users(email,settings,created) VALUES(?,?,?)').run(em,'{"sms":true}',now());
    const us=db.prepare('SELECT * FROM users WHERE email=?').get(em),tok=crypto.randomBytes(24).toString('hex');
    db.prepare('INSERT INTO sessions VALUES(?,?,?)').run(sha(tok),us.id,now()+30*864e5);return send(res,200,{token:tok})}
  // --- клиент ---
  if(m==='GET'&&p==='/api/state')return send(res,200,state(authUser(req)));
  if(m==='PUT'&&p==='/api/state'){const us=authUser(req),b=await json(req);
    const prof=b.prof||{},keep=['name','phone','city','company','addr','logo'],pf={};keep.forEach(k=>pf[k]=String(prof[k]??'').slice(0,k==='logo'?2e6:200));
    const st=b.set||{};db.prepare('UPDATE users SET profile=?,settings=? WHERE id=?').run(JSON.stringify(pf),JSON.stringify({tg:!!st.tg,sms:!!st.sms,auto:st.auto!==false}),us.id);
    if(Array.isArray(b.designs)){if(b.designs.length>200)bad('too many designs');const keepIds=[];
      for(const d of b.designs){validDoc(d.doc);const id=String(d.id);keepIds.push(id);
        db.prepare('INSERT INTO designs(user_id,id,name,doc,updated) VALUES(?,?,?,?,?) ON CONFLICT(user_id,id) DO UPDATE SET name=excluded.name,doc=excluded.doc,updated=excluded.updated').run(us.id,id,String(d.name||'').slice(0,80),JSON.stringify(d.doc),d.t||now())}
      const all=db.prepare('SELECT id FROM designs WHERE user_id=?').all(us.id);for(const r of all)if(!keepIds.includes(r.id))db.prepare('DELETE FROM designs WHERE user_id=? AND id=?').run(us.id,r.id)}
    return send(res,200,{ok:true})}
  if(m==='POST'&&p==='/api/orders'){const us=authUser(req),b=await json(req);limit('ord:'+us.id,30,36e5);
    const o={prod:b.prod,q:+b.q,prem:!!b.prem,exp:!!b.exp,del:!!b.del};let total;try{total=printTotal(o,spentOf(us.id))}catch(e){bad(e.message)}
    const nm=String(b.name||'').trim(),ph=String(b.phone||'');if(nm.length<2||ph.replace(/\D/g,'').length<9)bad('contact');
    const design=b.design?validDoc(b.design):null,pay=payFor(b.pay);
    const r=db.prepare('INSERT INTO orders(user_id,prod,q,opts,total,pay_method,pay_status,pay_ref,contact_name,contact_phone,city,delivery,design_id,design,created) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)').run(us.id,o.prod,o.q,JSON.stringify({prem:o.prem,exp:o.exp}),total,pay.method,pay.status,pay.ref,nm.slice(0,80),ph.slice(0,30),String(b.city||'').slice(0,40),o.del?1:0,b.did?String(b.did):null,design?JSON.stringify(design):null,now());
    await notifyUser(us,`iPrint.tj: заказ №${r.lastInsertRowid} принят, сумма ${total} с.`);
    return send(res,201,{order:oOut(db.prepare('SELECT * FROM orders WHERE id=?').get(r.lastInsertRowid)),pay_url:pay.url||null,state:state(us)})}
  if(m==='POST'&&p==='/api/requests'){const us=authUser(req),b=await json(req);limit('req:'+us.id,20,36e5);
    const desc=String(b.desc||'').trim();if(desc.length<3||desc.length>2000)bad('description');if(!['card','flyer','invite','sticker','mug','tshirt'].includes(b.prod))bad('product');
    let total;try{total=serviceTotal({pkg:b.pkg,urg:!!b.urg})}catch(e){bad(e.message)}const pay=payFor(b.pay||'card');
    const r=db.prepare('INSERT INTO reqs(user_id,prod,descr,styles,pkg,urg,total,pay_method,pay_status,pay_ref,draft,created) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)').run(us.id,b.prod,desc,JSON.stringify(b.styles||[]),b.pkg,b.urg?1:0,total,pay.method,pay.status,pay.ref,b.draft?JSON.stringify(validDoc(b.draft)):null,now());
    await notifyUser(us,`iPrint.tj: заявка на дизайн №${r.lastInsertRowid} принята.`);
    return send(res,201,{req:rOut(db.prepare('SELECT * FROM reqs WHERE id=?').get(r.lastInsertRowid)),pay_url:pay.url||null,state:state(us)})}
  let mm;
  if(m==='POST'&&(mm=p.match(/^\/api\/requests\/(\d+)\/(approve|revise)$/))){const us=authUser(req),r=db.prepare('SELECT * FROM reqs WHERE id=? AND user_id=?').get(+mm[1],us.id);if(!r)bad('not found',404);
    if(r.st!==2)bad('not ready');if(mm[2]==='revise'){const b=await json(req);db.prepare('UPDATE reqs SET st=3,rev_txt=? WHERE id=?').run(String(b.text||'').slice(0,1000),r.id)}else db.prepare('UPDATE reqs SET st=4 WHERE id=?').run(r.id);
    return send(res,200,{state:state(us)})}
  if(m==='GET'&&(mm=p.match(/^\/api\/designs\/([^/]+)\/pdf$/))){const us=authUser(req,u),d=db.prepare('SELECT * FROM designs WHERE user_id=? AND id=?').get(us.id,decodeURIComponent(mm[1]));if(!d)bad('not found',404);return pdfOut(res,JSON.parse(d.doc),'design-'+d.id,true)}
  if(m==='GET'&&(mm=p.match(/^\/api\/orders\/(\d+)\/pdf$/))){const us=authUser(req,u),o=db.prepare('SELECT * FROM orders WHERE id=? AND user_id=?').get(+mm[1],us.id);if(!o||!o.design)bad('not found',404);return pdfOut(res,JSON.parse(o.design),'order-'+o.id,true)}
  // --- оплата ---
  if(m==='POST'&&p==='/api/payments/webhook'){if(!WH_ON)bad('not found',404);const body=await raw(req,1e5),sig=String(req.headers['x-signature']||''),good=crypto.createHmac('sha256',WH).update(body).digest('hex');
    if(sig.length!==good.length||!crypto.timingSafeEqual(Buffer.from(sig),Buffer.from(good)))bad('bad signature',401);const ev=JSON.parse(body);
    try{db.prepare('INSERT INTO events VALUES(?,?,?)').run('pay',ev.payment_ref+':'+ev.status,body)}catch(e){return send(res,200,{duplicate:true})}
    const r=await markPaid(ev.payment_ref,ev.status==='paid');return r?send(res,200,r):send(res,404,{error:'unknown payment'})}
  // --- страница оплаты Kaspi (доступ по случайной ссылке ref) ---
  if((mm=p.match(/^\/pay\/kaspi\/(pay_[0-9a-f]{16})(\/claim)?$/))){const f=findPay(mm[1]);if(!f)bad('not found',404);
    if(m==='POST'&&mm[2]){limit('claim:'+mm[1],5,36e5);const b=await json(req);if(!kaspi.validReceipt(b.receipt))bad('receipt must be png/jpeg');
      if(f.row.pay_status==='pending')db.prepare(`UPDATE ${f.t} SET pay_status='review',receipt=COALESCE(?,receipt) WHERE id=?`).run(b.receipt||null,f.row.id);return send(res,200,{ok:true})}
    if(m==='GET'&&!mm[2]){res.writeHead(200,{'content-type':'text/html; charset=utf-8','cache-control':'no-store'});
      return res.end(await kaspi.payPage({ref:mm[1],title:f.title,amountTjs:f.row.total,cfg:getSettings(),status:f.row.pay_status}))}}
  // --- админ (типография) ---
  if(p==='/admin'){return sendFile(res,path.join(__dirname,'admin.html'),'text/html; charset=utf-8')}
  if(p.startsWith('/api/admin/')){isAdmin(req);
    if(m==='GET'&&p==='/api/admin/settings'){const c=getSettings();return send(res,200,{...Object.fromEntries(kaspi.KEYS.map(k=>[k,c[k]||''])),kaspi_ready:kaspi.ready(c),mail:mailer.provider()})}
    if(m==='PUT'&&p==='/api/admin/settings'){let v;try{v=kaspi.validate(await json(req))}catch(e){bad(e.message)}
      for(const [k,x] of Object.entries(v))db.prepare('INSERT INTO settings(k,v) VALUES(?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v').run(k,x);return send(res,200,{ok:true})}
    if((mm=p.match(/^\/api\/admin\/payments\/(pay_[0-9a-f]{16})(\/receipt)?$/))){const f=findPay(mm[1]);if(!f)bad('not found',404);
      if(m==='GET'&&mm[2]){const r=f.row.receipt;if(!r)bad('no receipt',404);const [h,d]=r.split(',');res.writeHead(200,{'content-type':h.slice(5,h.indexOf(';'))});return res.end(Buffer.from(d,'base64'))}
      if(m==='POST'&&!mm[2]){const b=await json(req);const r=await markPaid(mm[1],!!b.ok);return send(res,200,r)}}
    if(m==='GET'&&p==='/api/admin/orders')return send(res,200,db.prepare('SELECT id,prod,q,opts,total,st,pay_method,pay_status,pay_ref,receipt IS NOT NULL has_receipt,contact_name,contact_phone,city,delivery,created,design IS NOT NULL has_design FROM orders ORDER BY id DESC LIMIT 300').all());
    if(m==='GET'&&p==='/api/admin/requests')return send(res,200,db.prepare('SELECT r.id,r.prod,r.descr,r.styles,r.pkg,r.urg,r.total,r.st,r.pay_status,r.pay_ref,r.receipt IS NOT NULL has_receipt,r.rev_txt,r.created,r.draft,r.sketch,COALESCE(u.email,u.phone) phone FROM reqs r JOIN users u ON u.id=r.user_id ORDER BY r.id DESC LIMIT 300').all());
    if(m==='POST'&&(mm=p.match(/^\/api\/admin\/orders\/(\d+)\/status$/))){const b=await json(req),st=+b.st;if(!(st>=0&&st<=4))bad('status');const o=db.prepare('SELECT * FROM orders WHERE id=?').get(+mm[1]);if(!o)bad('not found',404);
      db.prepare('UPDATE orders SET st=? WHERE id=?').run(st,o.id);const us=db.prepare('SELECT * FROM users WHERE id=?').get(o.user_id);const N=['принят','проверка макета','печать','готов к выдаче','выдан'];await notifyUser(us,`iPrint.tj: заказ №${o.id} — ${N[st]}.`);return send(res,200,{ok:true})}
    if(m==='POST'&&(mm=p.match(/^\/api\/admin\/requests\/(\d+)$/))){const b=await json(req),r=db.prepare('SELECT * FROM reqs WHERE id=?').get(+mm[1]);if(!r)bad('not found',404);const st=b.st==null?r.st:+b.st;if(!(st>=0&&st<=4))bad('status');
      if(b.sketch&&!/^data:image\/(png|jpeg);base64,/.test(b.sketch))bad('sketch must be png/jpeg');
      db.prepare('UPDATE reqs SET st=?,sketch=COALESCE(?,sketch) WHERE id=?').run(st,b.sketch||null,r.id);
      if(st===2){const us=db.prepare('SELECT * FROM users WHERE id=?').get(r.user_id);await notifyUser(us,`iPrint.tj: эскиз по заявке №${r.id} готов — откройте приложение.`)}return send(res,200,{ok:true})}
    if(m==='GET'&&(mm=p.match(/^\/api\/admin\/orders\/(\d+)\/pdf$/))){const o=db.prepare('SELECT * FROM orders WHERE id=?').get(+mm[1]);if(!o||!o.design)bad('not found',404);return pdfOut(res,JSON.parse(o.design),'print-'+o.id,u.searchParams.get('proof')==='1')}
    bad('not found',404)}
  // --- статика ---
  if(m==='GET'&&(p==='/'||p==='/index.html'))return sendFile(res,path.join(PUBLIC,'index.html'),'text/html; charset=utf-8');
  send(res,404,{error:'not found'})}
const srv=http.createServer((req,res)=>route(req,res).catch(e=>{if(e instanceof HttpErr)return send(res,e.code,{error:e.message});console.error(e);send(res,500,{error:'server error'})}));
if(require.main===module)srv.listen(process.env.PORT||8080,()=>console.log('iPrint backend on :'+(process.env.PORT||8080)+(DEMO?' (DEMO)':'')));
module.exports=srv;
