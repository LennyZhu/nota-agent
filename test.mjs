import {spawn} from 'node:child_process'
import {mkdtempSync} from 'node:fs'
import {tmpdir} from 'node:os'
import assert from 'node:assert/strict'
import {once} from 'node:events'
import {createServer} from 'node:http'
const DB=mkdtempSync(tmpdir()+'/nota-')+'/test.db'
const mock=createServer(async(req,res)=>{
 let data=''
 for await(const c of req)data+=c
 const m=JSON.parse(data).messages
 if(m[1].content==='balance'){res.writeHead(402);return res.end(JSON.stringify({code:30001}))}
 if(m[1].content==='fail'){res.writeHead(503);return res.end()}
 const message=m.length===2?{role:'assistant',tool_calls:[{id:'1',type:'function',function:{name:'create_task',arguments:'{"title":"发合同"}'}}]}:{role:'assistant',content:'合同待发送'}
 res.end(JSON.stringify({choices:[{message}]}))
})
mock.listen(18999,'127.0.0.1')
await once(mock,'listening')
const children=[]
async function start(port){
 const child=spawn(process.execPath,['server.mjs'],{env:{...process.env,DB,PORT:port,API_KEY:'mock',MODEL_URL:'http://127.0.0.1:18999'}})
 children.push(child);child.stderr.pipe(process.stderr)
 await Promise.race([once(child.stdout,'data'),once(child,'exit').then(()=>{throw Error('启动失败')})])
}
function post(i,key,body='发合同'){
 return fetch('http://127.0.0.1:'+ (19001+i%2)+'/note',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({id:'request-'+key,body})}).then(r=>r.status)
}
const state=()=>fetch('http://127.0.0.1:19001/state').then(r=>r.json())
try{
 await start(19001);await start(19002)
 const low=await fetch('http://127.0.0.1:19001/note',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({id:'balance-test',body:'balance'})})
 assert.match((await low.json()).error,/余额不足/);assert.equal((await state()).used,0)
 assert.equal(await post(0,0,'fail'),502);assert.equal((await state()).used,0)
 const batch=f=>Promise.all(Array.from({length:40},(_,i)=>post(i,f(i))))
 const a=await batch(()=>1)
 assert.equal(a.filter(x=>x===201).length,1);assert(a.every(x=>[200,201,202].includes(x)))
 assert.equal(await post(1,1,'changed'),409)
 const b=await batch(i=>i+2)
 assert.equal(b.filter(x=>x===429).length,31)
 assert.equal(await post(0,1),200)
 const s=await state()
 assert.deepEqual([s.used,s.notes.length,s.tasks.length],[10,10,10])
 console.log('PASS 503 退回 / 40 次同键仅成功一次 / 改正文 409 / 40 个新请求放行 9 个 / 满额重放 / 10 条便签和待办')
}finally{children.forEach(c=>c.kill());mock.close()}
