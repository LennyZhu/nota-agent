import {createServer} from 'node:http'
import {readFileSync} from 'node:fs'
import {DatabaseSync} from 'node:sqlite'
import {randomUUID} from 'node:crypto'
import {agent} from './agent.mjs'
const db=new DatabaseSync(process.env.DB||'nota.db')
db.exec(`PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL;
CREATE TABLE IF NOT EXISTS notes(id TEXT PRIMARY KEY,day TEXT,body TEXT,stamp INTEGER,token TEXT,result TEXT);
CREATE INDEX IF NOT EXISTS quota ON notes(day);
CREATE TABLE IF NOT EXISTS tasks(id INTEGER PRIMARY KEY,note TEXT,title TEXT,done INTEGER DEFAULT 0)`)
const sql=q=>db.prepare(q)
const day=()=>new Date(Date.now()+28800000).toISOString().slice(0,10)
function tx(fn){
 db.exec('BEGIN IMMEDIATE')
 try{const r=fn();db.exec('COMMIT');return r}
 catch(e){db.exec('ROLLBACK');throw e}
}
function clean(){sql('DELETE FROM notes WHERE result IS NULL AND stamp<?').run(Date.now()-150000)}
const used=d=>sql('SELECT count(*) n FROM notes WHERE day=?').get(d).n
const port=Number(process.env.PORT||8787)
createServer(async(req,res)=>{
 const send=(code,obj)=>{res.writeHead(code,{'Content-Type':'application/json','Cache-Control':'no-store'});res.end(JSON.stringify(obj))}
 if(!['127.0.0.1:'+port,'localhost:'+port].includes(req.headers.host))return send(403,{})
 try{
 if(req.url==='/'){res.setHeader('Content-Type','text/html;charset=utf-8');return res.end(readFileSync('index.html'))}
 if(req.url==='/state')return send(200,tx(()=>{
   clean()
   return {live:!!process.env.API_KEY,used:used(day()),notes:sql('SELECT id,body,stamp,result FROM notes WHERE result IS NOT NULL ORDER BY stamp DESC LIMIT 50').all().map(n=>({...n,result:JSON.parse(n.result)})),tasks:sql('SELECT * FROM tasks ORDER BY id DESC').all()}
 }))
 if(req.method!=='POST'||req.headers['content-type']!=='application/json'||(req.headers.origin&&req.headers.origin!=='http://'+req.headers.host))return send(403,{})
 let raw='';req.setEncoding('utf8')
 for await(const p of req){raw+=p;if(raw.length>12000)return send(413,{})}
 const {id,body,done}=JSON.parse(raw)
 if(req.url==='/task'&&typeof done==='boolean'){
   sql('UPDATE tasks SET done=? WHERE id=?').run(+done,id);return send(200,{})
 }
 if(req.url!=='/note'||typeof id!=='string'||!/^[-a-zA-Z0-9]{8,80}$/.test(id)||typeof body!=='string'||!body.trim()||body.length>2000)return send(400,{})
 const token=randomUUID()
 const status=tx(()=>{
   clean()
   const old=sql('SELECT body,result FROM notes WHERE id=?').get(id)
   if(old)return old.body!==body?409:old.result?200:202
   const d=day()
   if(used(d)>=10)return 429
   sql('INSERT INTO notes VALUES(?,?,?,?,?,NULL)').run(id,d,body,Date.now(),token)
   return 0
 })
 if(status)return send(status,{id})
 try{
   const result=await agent(body,k=>sql('SELECT id,day,body FROM notes WHERE result IS NOT NULL AND instr(body,?)>0 ORDER BY stamp DESC LIMIT 5').all(k))
   tx(()=>{
     if(!sql('UPDATE notes SET result=? WHERE id=? AND token=?').run(JSON.stringify(result),id,token).changes)throw Error()
     for(const t of result.tasks)sql('INSERT INTO tasks(note,title) VALUES(?,?)').run(id,t)
   })
   send(201,{id})
 }catch(e){
   sql('DELETE FROM notes WHERE token=? AND result IS NULL').run(token)
   const hints={
     'HTTP 402 (30001)':'模型账户余额不足，请检查服务商余额。此次未扣便签额度。',
     'HTTP 403 (30003)':'模型已停用，请更换 MODEL 后重启。',
     'HTTP 401':'模型认证失败，请检查 API_KEY。'
   }
   const safe=/^HTTP \d{3}( \(\d+\))?$/.test(e.message)
   send(502,{error:safe?(hints[e.message]||e.message):'模型或工具响应异常'})
 }
 }catch{send(400,{})}
}).listen(port,'127.0.0.1',()=>console.log('http://127.0.0.1:'+port))
