const {test}=require('node:test');
const assert=require('node:assert/strict');
const {runningRows,installedRows,createApplicationCatalog}=require('../electron/app-catalog.cjs');
const env={SystemRoot:'C:\\Windows'};
test('running name-only process visible but read-only; no path or data invented',()=>{
 const rows=runningRows(JSON.stringify([
  {ProcessName:'ExampleService.exe',Path:null,TcpEstablished:0,UdpEndpoints:0},
  {ProcessName:'ExampleGame.exe',Path:null,TcpEstablished:3,UdpEndpoints:6},
  {ProcessName:'Unknown.exe',Path:null,TcpEstablished:null,UdpEndpoints:null},
  {ProcessName:'svchost.exe',Path:null,TcpEstablished:3,UdpEndpoints:4},
  {ProcessName:'malicious,rule.exe',Path:null}
 ]),env);
 assert.deepEqual(rows.find(r=>r.process==='ExampleService.exe'),{name:'ExampleService',process:'ExampleService.exe',readOnly:true,tcpEstablished:0,udpEndpoints:0});
 assert.equal(rows.find(r=>r.process==='ExampleGame.exe').udpEndpoints,6);
 assert.equal(rows.find(r=>r.process==='Unknown.exe').tcpEstablished,null);
 assert.equal(rows.length,3);
});
test('aggregate same-name Windows sockets and prefer genuine path, unknown propagates',()=>{
 const rows=runningRows(JSON.stringify([
  {ProcessName:'Example.exe',Path:null,TcpEstablished:2,UdpEndpoints:null},
  {ProcessName:'example.exe',Path:'C:\\App\\example.exe',TcpEstablished:4,UdpEndpoints:3},
 ]),env);
 assert.equal(rows.length,1);assert.equal(rows[0].path,'C:\\App\\example.exe');
 assert.equal(rows[0].readOnly,undefined);assert.equal(rows[0].tcpEstablished,6);assert.equal(rows[0].udpEndpoints,null);
});
test('installed catalog stays unchanged and absent paths never create installed apps',()=>{
 const rows=installedRows(JSON.stringify([{DisplayName:'Example',DisplayIcon:'C:\\App\\Example.exe'},{DisplayName:'No path',DisplayIcon:null}]),env);
 assert.deepEqual(rows,[{name:'Example',process:'Example.exe',path:'C:\\App\\Example.exe'}]);
});
test('name-only rows skip icon loader and remain visible',async()=>{
 const r={name:'Name',process:'Name.exe',readOnly:true,tcpEstablished:0,udpEndpoints:0};
 const catalog=createApplicationCatalog({running:async()=>[r],installed:async()=>[],loadIcon:()=>assert.fail('no icon path')});
 assert.deepEqual(await catalog('running'),[r]);
});
