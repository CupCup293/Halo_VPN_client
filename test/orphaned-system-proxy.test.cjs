const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createWindowsProxy}=require('../electron/windows-proxy.cjs');
const expected={ProxyServer:['REG_SZ','127.0.0.1:7890'],ProxyOverride:['REG_SZ','localhost;<local>'],ProxyEnable:['REG_DWORD','1']};
function fake(initial=expected){
  const data=structuredClone(initial);
  let journal=null; let writes=0;
  const reg=async(_,args)=>{
    const [op,,,name,,type,,value]=args;
    if(op==='query')return Object.entries(data).map(([n,[t,v]])=>'    '+n+'    '+t+'    '+(t==='REG_DWORD'?'0x'+v:v)).join('\r\n');
    writes++;
    if(op==='add')data[name]=[type,value];else if(op==='delete')delete data[name];else throw Error(op);
  };
  const storage={load:async()=>journal&&structuredClone(journal),save:async(x)=>{journal=x?structuredClone(x):null;}};
  return {data,storage,writeCount:()=>writes,make:()=>createWindowsProxy(reg,'fake','localhost;<local>',storage)};
}
test('recovered orphaned Halo loopback proxy only when listener confirmed closed',async()=>{
  const x=fake(),p=x.make();
  assert.equal(await p.recoverOrphaned(7890,async()=>true),true);
  assert.deepEqual(x.data,{...expected,ProxyEnable:['REG_DWORD','0']});
  assert.equal(x.writeCount(),1);
  assert.equal(await x.storage.load(),null);
  await p(true,7890);await p(false);
  assert.equal(x.data.ProxyEnable[1],'0');
});
test('active local listener and unavailable probe keep registry unchanged',async()=>{
  const x=fake(),p=x.make();
  assert.equal(await p.recoverOrphaned(7890,async()=>false),false);
  assert.equal(x.writeCount(),0);assert.deepEqual(x.data,expected);
});
test('different port, foreign host, foreign bypass, disabled or invalid port never touched',async()=>{
  for(const initial of [{...expected,ProxyServer:['REG_SZ','127.0.0.1:7891']},{...expected,ProxyServer:['REG_SZ','office:8080']},{...expected,ProxyOverride:['REG_SZ','corporate']},{...expected,ProxyEnable:['REG_DWORD','0']}]){
    const x=fake(initial),p=x.make();assert.equal(await p.recoverOrphaned(7890,async()=>true),false);assert.equal(x.writeCount(),0);assert.deepEqual(x.data,initial);
  }
  const x=fake();assert.equal(await x.make().recoverOrphaned(0,async()=>true),false);assert.equal(x.writeCount(),0);
});
test('another process/user changes proxy during port probe; do not overwrite',async()=>{
  const x=fake(),p=x.make();
  assert.equal(await p.recoverOrphaned(7890,async()=>{x.data.ProxyServer=['REG_SZ','other:3128'];return true;}),false);
  assert.equal(x.writeCount(),0);assert.equal(x.data.ProxyServer[1],'other:3128');
});
test('no-op connect journals prior state and preserves it during ordinary restoration',async()=>{
  const x=fake(),p=x.make();
  await p(true,7890);assert.ok(await x.storage.load());assert.equal(x.writeCount(),0);
  await p(false);assert.deepEqual(x.data,expected);
  assert.equal(await p.recoverOrphaned(7890,async()=>true),true);assert.equal(x.data.ProxyEnable[1],'0');
});
test('normal owned lease retains original third-party proxy (no orphan override)',async()=>{
  const prior={ProxyServer:['REG_SZ','upstream:8080'],ProxyOverride:['REG_SZ','<local>'],ProxyEnable:['REG_DWORD','1']};
  const x=fake(prior),p=x.make();await p(true,7890);
  assert.equal(await p.recoverOrphaned(7890,async()=>true),false);
  await p(false);assert.deepEqual(x.data,prior);
  assert.equal(await p.recoverOrphaned(7890,async()=>true),false);
});

test('real local listener blocks fallback; after close exact Halo fingerprint is repaired', async()=>{
  const net=require('node:net');
  const server=net.createServer(socket=>socket.destroy());
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
  const port=server.address().port;
  const initial={...expected,ProxyServer:['REG_SZ','127.0.0.1:'+port]};
  const x=fake(initial),p=x.make();
  try { assert.equal(await p.recoverOrphaned(port),false);assert.equal(x.writeCount(),0); }
  finally { await new Promise((resolve,reject)=>server.close(e=>e?reject(e):resolve())); }
  assert.equal(await p.recoverOrphaned(port),true);assert.equal(x.data.ProxyEnable[1],'0');
});
