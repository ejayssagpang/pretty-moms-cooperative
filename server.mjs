import http from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import { randomBytes, scryptSync, timingSafeEqual, createHash } from 'node:crypto';
import { mkdirSync, readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root=dirname(fileURLToPath(import.meta.url));
const data=resolve(process.env.DATA_DIR||resolve(root,'data')); mkdirSync(data,{recursive:true});
const db=new DatabaseSync(resolve(data,'pretty-moms.sqlite'));
db.exec(`PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;
CREATE TABLE IF NOT EXISTS users(id TEXT PRIMARY KEY,name TEXT NOT NULL,email TEXT NOT NULL UNIQUE,password TEXT NOT NULL,role TEXT NOT NULL CHECK(role IN ('admin','staff')),active INTEGER NOT NULL DEFAULT 1,created TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS sessions(token TEXT PRIMARY KEY,user_id TEXT NOT NULL REFERENCES users(id),csrf TEXT NOT NULL,expires INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS members(id TEXT PRIMARY KEY,code TEXT NOT NULL UNIQUE,name TEXT NOT NULL,phone TEXT NOT NULL,address TEXT NOT NULL,joined TEXT NOT NULL,created TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS loans(id TEXT PRIMARY KEY,code TEXT NOT NULL UNIQUE,member_id TEXT NOT NULL REFERENCES members(id),principal INTEGER NOT NULL CHECK(principal>0),interest INTEGER NOT NULL CHECK(interest>=0),months INTEGER NOT NULL CHECK(months>0),issued TEXT NOT NULL,first_due TEXT NOT NULL,method TEXT NOT NULL,rate TEXT NOT NULL,notes TEXT NOT NULL,created TEXT NOT NULL,user_id TEXT NOT NULL REFERENCES users(id));
CREATE TABLE IF NOT EXISTS entries(id TEXT PRIMARY KEY,reference TEXT NOT NULL UNIQUE,member_id TEXT NOT NULL REFERENCES members(id),loan_id TEXT REFERENCES loans(id),kind TEXT NOT NULL CHECK(kind IN ('repayment','savings_deposit','savings_withdrawal','share_contribution')),principal INTEGER NOT NULL DEFAULT 0,interest INTEGER NOT NULL DEFAULT 0,amount INTEGER NOT NULL CHECK(amount>0),date TEXT NOT NULL,notes TEXT NOT NULL,created TEXT NOT NULL,user_id TEXT NOT NULL REFERENCES users(id),reversed_at TEXT,reversed_by TEXT REFERENCES users(id),reversal_reason TEXT);
CREATE TABLE IF NOT EXISTS audit(id TEXT PRIMARY KEY,time TEXT NOT NULL,user_id TEXT,action TEXT NOT NULL,entity TEXT NOT NULL,detail TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS entries_loan ON entries(loan_id); CREATE INDEX IF NOT EXISTS entries_member ON entries(member_id);
PRAGMA user_version=1;`);
const host=process.env.HOST||'127.0.0.1',port=Number(process.env.PORT||4173);
const origin=(process.env.PUBLIC_ORIGIN||process.env.RENDER_EXTERNAL_URL)?.replace(/\/$/,'');
if(!['127.0.0.1','localhost','::1'].includes(host)&&(!origin||!origin.startsWith('https://'))) throw Error('Set PUBLIC_ORIGIN to your HTTPS website URL before opening network access.');
const secure=origin?.startsWith('https://');
const uuid=()=>randomBytes(16).toString('hex');
const now=()=>new Date().toISOString();
const today=()=>new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Manila',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
const hash=s=>createHash('sha256').update(s).digest('hex');
const all=(sql,...args)=>db.prepare(sql).all(...args);
const get=(sql,...args)=>db.prepare(sql).get(...args);
const run=(sql,...args)=>db.prepare(sql).run(...args);
function fail(message,status=400){const e=Error(message); e.status=status; throw e;}
function text(v,label,max=200){if(typeof v!=='string'||!v.trim()||v.trim().length>max)fail(`${label} is required (maximum ${max} characters).`);return v.trim();}
function optional(v,max=2000){if(v==null)return ''; if(typeof v!=='string'||v.length>max)fail('Text is too long.');return v.trim();}
function date(v){if(typeof v!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(v)||!Number.isFinite(Date.parse(v+'T00:00:00Z'))||new Date(v+'T00:00:00Z').toISOString().slice(0,10)!==v)fail('Enter a valid date.');return v;}
function money(v,zero=false){if(!/^\d+(\.\d{1,2})?$/.test(String(v)))fail('Amounts must have up to two decimal places.');const n=Math.round(Number(v)*100);if(!Number.isSafeInteger(n)||n>(1e10)||n<(zero?0:1))fail('Enter an amount between '+(zero?'0':'0.01')+' and 100,000,000.');return n;}
function password(v){if(typeof v!=='string'||v.length<12||v.length>200)fail('Use a password with 12 to 200 characters.');const salt=randomBytes(16).toString('hex');return salt+':'+scryptSync(v,salt,64).toString('hex');}
function matches(v,stored){if(typeof v!=='string'||v.length>200)return false;const [salt,key]=stored.split(':');return timingSafeEqual(scryptSync(v,salt,64),Buffer.from(key,'hex'));}
function email(v){const s=text(v,'Email').toLowerCase();if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s))fail('Enter a valid email.');return s;}
function audit(user,action,entity,detail){run('INSERT INTO audit VALUES(?,?,?,?,?,?)',uuid(),now(),user,action,entity,JSON.stringify(detail));}
function atomic(fn){db.exec('BEGIN IMMEDIATE');try{const r=fn();db.exec('COMMIT');return r;}catch(e){db.exec('ROLLBACK');throw e;}}
function balance(id){return get(`SELECT COALESCE(SUM(CASE WHEN kind='savings_deposit' THEN amount WHEN kind='savings_withdrawal' THEN -amount ELSE 0 END),0) savings,COALESCE(SUM(CASE WHEN kind='share_contribution' THEN amount ELSE 0 END),0) shares FROM entries WHERE member_id=? AND reversed_at IS NULL`,id);}
function validateSavings(id){const row=get(`SELECT MIN(running) minimum FROM (SELECT SUM(CASE WHEN kind='savings_deposit' THEN amount ELSE -amount END) OVER (ORDER BY date,created,id) running FROM entries WHERE member_id=? AND kind IN ('savings_deposit','savings_withdrawal') AND reversed_at IS NULL)`,id);if(row.minimum<0)fail('This change would make the savings balance negative on a transaction date. Check the dates and earlier deposits.');}
function loanBalance(id){return get(`SELECT l.*,l.principal-COALESCE(SUM(CASE WHEN e.reversed_at IS NULL THEN e.principal ELSE 0 END),0) principal_left,l.interest-COALESCE(SUM(CASE WHEN e.reversed_at IS NULL THEN e.interest ELSE 0 END),0) interest_left FROM loans l LEFT JOIN entries e ON e.loan_id=l.id WHERE l.id=? GROUP BY l.id`,id);}
const attempts=new Map();
function throttle(key,max){const t=Date.now(),old=attempts.get(key);const item=old&&t-old.start<900000?old:{start:t,count:0};item.count++;attempts.set(key,item);if(attempts.size>10000){for(const [k,v] of attempts)if(t-v.start>=900000)attempts.delete(k);}if(item.count>max)fail('Too many attempts. Try again in 15 minutes.',429);}
function cookie(token,maxAge=28800){return `pm_session=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${maxAge}${secure?'; Secure':''}`;}
function login(u,res){const token=randomBytes(32).toString('hex'),csrf=uuid();run('DELETE FROM sessions WHERE expires<?',Date.now());run('INSERT INTO sessions VALUES(?,?,?,?)',hash(token),u.id,csrf,Date.now()+28800000);res.setHeader('Set-Cookie',cookie(token));return {user:{id:u.id,name:u.name,email:u.email,role:u.role},csrf};}
function auth(req){const c=req.headers.cookie?.split(';').map(x=>x.trim()).find(x=>x.startsWith('pm_session='))?.slice(11);if(!c)return null;return get('SELECT u.id,u.name,u.email,u.role,s.csrf,s.token FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token=? AND s.expires>? AND u.active=1',hash(c),Date.now());}
function safeUser(u){return u?{id:u.id,name:u.name,email:u.email,role:u.role}:null;}
async function body(req){let raw='';for await(const c of req){raw+=c;if(Buffer.byteLength(raw)>65536)fail('Request is too large.',413);}try{return JSON.parse(raw||'{}');}catch{fail('Invalid JSON.');}}
function memberExists(id){if(!get('SELECT id FROM members WHERE id=?',id))fail('Member was not found.',404);}
async function api(req,res,path){
 const user=auth(req),method=req.method;
 if(method==='GET'&&path==='/api/session')return {setup:!get('SELECT id FROM users LIMIT 1'),user:safeUser(user),csrf:user?.csrf||null};
 if(method!=='GET'){
  const expected=origin||`http://${req.headers.host}`;
  if(req.headers.origin!==expected)fail('This request must come from the cooperative website.',403);
  if(!String(req.headers['content-type']||'').startsWith('application/json'))fail('JSON is required.',415);
 }
 const b=method==='GET'?{}:await body(req);
 if(method==='POST'&&path==='/api/setup')return atomic(()=>{
  if(get('SELECT id FROM users LIMIT 1'))fail('Administrator setup is already complete.',409);
  const local=['127.0.0.1','::1','::ffff:127.0.0.1'].includes(req.socket.remoteAddress)&&/^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(req.headers.host||'');
  if(!local&&(!process.env.SETUP_TOKEN||typeof b.setupKey!=='string'||!timingSafeEqual(Buffer.from(hash(b.setupKey)),Buffer.from(hash(process.env.SETUP_TOKEN)))))fail('Enter the setup key configured by your host.',403);
  const u={id:uuid(),name:text(b.name,'Name'),email:email(b.email),role:'admin'};run('INSERT INTO users VALUES(?,?,?,?,?,?,?)',u.id,u.name,u.email,password(b.password),'admin',1,now());audit(u.id,'administrator_created',u.id,{name:u.name});return login(u,res);
 });
 if(method==='POST'&&path==='/api/login'){
  throttle('ip:'+req.socket.remoteAddress,60);const e=email(b.email);throttle('email:'+e,15);const u=get('SELECT * FROM users WHERE email=? AND active=1',e);
  if(!u||!matches(b.password,u.password))fail('Email or password is incorrect.',401);return login(u,res);
 }
 if(!user)fail('Please sign in.',401);
 if(method!=='GET'&&req.headers['x-csrf-token']!==user.csrf)fail('Please refresh and try again.',403);
 if(method==='POST'&&path==='/api/logout'){run('DELETE FROM sessions WHERE token=?',user.token);res.setHeader('Set-Cookie',cookie('',0));return {ok:true};}
 if(method==='GET'&&path==='/api/data')return {
  members:all('SELECT * FROM members ORDER BY name').map(m=>({...m,...balance(m.id)})),
  loans:all('SELECT id FROM loans ORDER BY created DESC').map(l=>loanBalance(l.id)),
  entries:all(`SELECT e.*,u.name recorded_by FROM entries e JOIN users u ON u.id=e.user_id ORDER BY e.date DESC,e.created DESC`),
  users:user.role==='admin'?all('SELECT id,name,email,role,active,created FROM users ORDER BY created'):[],
  audit:user.role==='admin'?all('SELECT a.*,u.name staff_name FROM audit a LEFT JOIN users u ON u.id=a.user_id ORDER BY time DESC LIMIT 500'):[]
 };
 if(method==='POST'&&path==='/api/members')return atomic(()=>{
  const id=uuid(),m={code:text(b.code,'Member ID',40),name:text(b.name,'Member name'),phone:optional(b.phone,50),address:optional(b.address,500),joined:date(b.joined)};
  run('INSERT INTO members VALUES(?,?,?,?,?,?,?)',id,m.code,m.name,m.phone,m.address,m.joined,now());audit(user.id,'member_created',id,m);return {id};
 });
 if(method==='POST'&&path==='/api/loans')return atomic(()=>{
  memberExists(b.member_id);const p=money(b.principal),interest=money(b.interest,true),months=Number(b.months);if(!Number.isInteger(months)||months<1||months>120)fail('Loan term must be 1 to 120 months.');
  const issued=date(b.issued),first=date(b.first_due);if(issued>today())fail('A released loan cannot have a future release date.');if(first<=issued)fail('The first due date must be after the release date.');
  if(!['manual_total','flat_monthly'].includes(b.method))fail('Choose an interest method.');
  let totalInterest=interest,rate='';if(b.method==='flat_monthly'){rate=String(b.rate);if(!/^\d+(\.\d{1,4})?$/.test(rate)||Number(rate)>100)fail('Enter a monthly rate from 0 to 100.');totalInterest=Math.round(p*Number(rate)/100*months);if(totalInterest>1e10)fail('Total interest is too large.');}
  const id=uuid();run('INSERT INTO loans VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)',id,text(b.code,'Loan ID',40),b.member_id,p,totalInterest,months,issued,first,b.method,rate,optional(b.notes),now(),user.id);audit(user.id,'loan_released',id,{member_id:b.member_id,principal:p,interest:totalInterest,months,method:b.method,rate});return {id};
 });
 if(method==='POST'&&path==='/api/entries')return atomic(()=>{
  memberExists(b.member_id);const kinds=['repayment','savings_deposit','savings_withdrawal','share_contribution'];if(!kinds.includes(b.kind))fail('Choose a transaction type.');
  let principal=0,interest=0,amount=money(b.amount),loan=null;const d=date(b.date);if(d>today())fail('Transactions cannot be dated in the future.');
  if(b.kind==='repayment'){
   loan=loanBalance(text(b.loan_id,'Loan'));if(!loan||loan.member_id!==b.member_id)fail('Select a loan belonging to this member.');if(d<loan.issued)fail('Payment date cannot be before loan release.');
   principal=money(b.principal,true);interest=money(b.interest,true);if(principal+interest!==amount)fail('Principal and interest allocations must equal the payment amount.');
   if(principal>loan.principal_left||interest>loan.interest_left)fail('Payment exceeds the outstanding principal or interest.');
  }
  if(b.kind==='savings_withdrawal'&&amount>balance(b.member_id).savings)fail('Withdrawal exceeds this member’s savings balance.');
  const id=uuid();run('INSERT INTO entries(id,reference,member_id,loan_id,kind,principal,interest,amount,date,notes,created,user_id) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)',id,text(b.reference,'Receipt/reference',80),b.member_id,loan?.id||null,b.kind,principal,interest,amount,d,optional(b.notes),now(),user.id);if(b.kind==='savings_withdrawal')validateSavings(b.member_id);audit(user.id,'transaction_recorded',id,{kind:b.kind,amount,member_id:b.member_id});return {id};
 });
 if(method==='POST'&&path==='/api/reverse')return atomic(()=>{
  if(user.role!=='admin')fail('Only an administrator can reverse a transaction.',403);const e=get('SELECT * FROM entries WHERE id=?',b.id);if(!e||e.reversed_at)fail('The transaction is missing or already reversed.');
  if(e.kind==='savings_deposit'&&balance(e.member_id).savings<e.amount)fail('This deposit cannot be reversed because some savings have already been withdrawn.');
  const reason=text(b.reason,'Reason for reversal',500);run('UPDATE entries SET reversed_at=?,reversed_by=?,reversal_reason=? WHERE id=?',now(),user.id,reason,e.id);if(e.kind==='savings_deposit')validateSavings(e.member_id);audit(user.id,'transaction_reversed',e.id,{reason});return {ok:true};
 });
 if(method==='POST'&&path==='/api/users')return atomic(()=>{
  if(user.role!=='admin')fail('Administrator access is required.',403);const id=uuid();const role=b.role==='admin'?'admin':'staff';const name=text(b.name,'Name');run('INSERT INTO users VALUES(?,?,?,?,?,?,?)',id,name,email(b.email),password(b.password),role,1,now());audit(user.id,'staff_created',id,{name,role});return {id};
 });
 if(method==='POST'&&path==='/api/user-status')return atomic(()=>{
  if(user.role!=='admin')fail('Administrator access is required.',403);if(b.id===user.id)fail('You cannot deactivate your own account.');if(!get('SELECT id FROM users WHERE id=?',b.id))fail('Staff account not found.');const active=b.active===true?1:0;run('UPDATE users SET active=? WHERE id=?',active,b.id);if(!active)run('DELETE FROM sessions WHERE user_id=?',b.id);audit(user.id,'staff_status_changed',b.id,{active});return {ok:true};
 });
 if(method==='POST'&&path==='/api/password')return atomic(()=>{
  const u=get('SELECT password FROM users WHERE id=?',user.id);if(!matches(b.current,u.password))fail('Current password is incorrect.');run('UPDATE users SET password=? WHERE id=?',password(b.password),user.id);run('DELETE FROM sessions WHERE user_id=? AND token<>?',user.id,user.token);audit(user.id,'password_changed',user.id,{});return {ok:true};
 });
 if(method==='GET'&&path==='/api/backup'){
  if(user.role!=='admin')fail('Administrator access is required.',403);audit(user.id,'records_exported','all',{});
  return {format:'pretty-moms-records-v1',exported_at:now(),currency:'PHP',members:all('SELECT * FROM members'),loans:all('SELECT * FROM loans'),entries:all('SELECT * FROM entries'),audit:all('SELECT * FROM audit'),staff:all('SELECT id,name,email,role,active,created FROM users')};
 }
 fail('Not found.',404);
}
const files={'/':['index.html','text/html; charset=utf-8'],'/app.js':['app.js','text/javascript; charset=utf-8'],'/style.css':['style.css','text/css; charset=utf-8']};
const server=http.createServer(async(req,res)=>{
 res.setHeader('X-Content-Type-Options','nosniff');res.setHeader('X-Frame-Options','DENY');res.setHeader('Referrer-Policy','no-referrer');res.setHeader('Cache-Control','no-store');res.setHeader('Content-Security-Policy',"default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'");if(secure)res.setHeader('Strict-Transport-Security','max-age=31536000');
 try{
  if(!origin&&!/^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(req.headers.host||''))fail('Invalid host.',403);
  const url=new URL(req.url,'http://localhost');if(url.pathname==='/health'){res.setHeader('Content-Type','application/json');return res.end('{"ok":true}');}
  if(url.pathname.startsWith('/api/')){const result=await api(req,res,url.pathname);res.setHeader('Content-Type','application/json');return res.end(JSON.stringify(result));}
  if(req.method!=='GET'||!files[url.pathname])fail('Not found.',404);const [file,type]=files[url.pathname];res.setHeader('Content-Type',type);res.end(readFileSync(resolve(root,'public',file)));
 }catch(e){res.statusCode=e.status||(String(e.message).includes('UNIQUE constraint')?409:500);res.setHeader('Content-Type','application/json');res.end(JSON.stringify({error:e.status?e.message:res.statusCode===409?'That member ID, loan ID, receipt, or email already exists.':'Unable to save the record. Please try again.'}));if(res.statusCode===500)console.error(e);}
});
server.listen(port,host,()=>console.log(`Pretty Moms Cooperative is ready at http://${host}:${server.address().port}`));
process.on('SIGTERM',()=>server.close(()=>{db.close();process.exit(0);}));
