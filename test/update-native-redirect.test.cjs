const {test}=require('node:test');
const assert=require('node:assert/strict');
const {EventEmitter}=require('node:events');
const {createUpdateFetch}=require('../electron/update-fetch.cjs');
const {Updater}=require('../electron/updater.cjs');
const latest='https://github.com/example/halo/releases/latest';
const page='https://github.com/example/halo/releases/tag/v2.0.1';
function nativeFixture(){
  let port=7890;
  const requests=[],sessions=[];
  const getFetch=createUpdateFetch(part=>{
    const session={part,async setProxy(){},async closeAllConnections(){},async fetch(url){
      assert.notEqual(url,latest,'native manual redirect must avoid fetch() for latest');
      if(url.includes('api.github.com'))return new Response(null,{status:403,headers:{'x-ratelimit-remaining':'0','x-ratelimit-reset':'9999999999'}});
      return new Response(null,{status:200});
    }};
    sessions.push(session);return session;
  },()=>port,options=>{
    const req=new EventEmitter();
    req.options=options;req.setHeader=(name,value)=>{req.cacheControl=[name,value]};req.abort=()=>{req.aborted=true};
    req.end=()=>{};requests.push(req);return req;
  });
  return {getFetch,requests,sessions,setPort(p){port=p}};
}
test('manual redirect is read in the same native VPN session without following it',async()=>{
  const f=nativeFixture(), send=await f.getFetch();
  const pending=send.releaseRedirect(latest,{signal:AbortSignal.timeout(1000)});
  const req=f.requests[0];assert.deepEqual(req.options,{session:f.sessions[0],url:latest,method:'HEAD',redirect:'manual'});
  assert.equal(req.options.session.part,'halo-app-update-vpn');
  assert.deepEqual(req.cacheControl,['Cache-Control','no-store']);
  req.emit('redirect',302,'HEAD',page);
  assert.equal((await pending).location,page);assert.ok(req.aborted);
});
test('redirect request fails on route change or user abort',async()=>{
  const f=nativeFixture(),send=await f.getFetch();
  const pending=send.releaseRedirect(latest);
  f.setPort(null);f.requests[0].emit('redirect',302,'HEAD',page);
  await assert.rejects(pending,{code:'ERR_HALO_UPDATE_ROUTE_CHANGED'});
  await assert.rejects(send.releaseRedirect(latest),{code:'ERR_HALO_UPDATE_ROUTE_CHANGED'});
  f.setPort(7890);
  const current=await f.getFetch(),abort=new AbortController();
  const pending2=current.releaseRedirect(latest,{signal:abort.signal});
  abort.abort();await assert.rejects(pending2,{name:'AbortError'});assert.ok(f.requests[1].aborted);
});
test('native HTTP response preserves status and rate limit; no invented location',async()=>{
  const f=nativeFixture(),send=await f.getFetch(),pending=send.releaseRedirect(latest);
  f.requests[0].emit('response',{statusCode:403,headers:{'x-ratelimit-remaining':['0']}});
  const res=await pending;assert.equal(res.status,403);assert.equal(res.location,null);
  assert.equal(res.headers.get('x-ratelimit-remaining'),'0');
});
function updaterWithRedirect(location,status=302) {
  const requests=[];
  const fetch=async(url,opts)=>{
    requests.push(url);
    if(url.includes('api.github.com'))return new Response('',{status:403,headers:{'x-ratelimit-remaining':'0','x-ratelimit-reset':'9999999999'}});
    assert.notEqual(url,latest);assert.equal(opts.method,'HEAD');
    return new Response(null,{status:200});
  };
  fetch.releaseRedirect=async(url,opts)=>{
    assert.equal(url,latest);assert.ok(opts.signal);
    return {status,location,headers:new Headers()};
  };
  return {updater:new Updater({repo:'example/halo',currentVersion:'2.0.0',downloadDir:'unused',getFetch:async()=>fetch,canInstall:true,officialAssets:true}),requests};
}
test('rate limit fallback uses actual native canonical redirect and both asset checks',async()=>{
 const {updater,requests}=updaterWithRedirect(page);
 const state=await updater.check();
 assert.equal(state.status,'available');assert.equal(state.latest,'2.0.1');assert.equal(state.canInstall,true);
 assert.equal(requests.length,3);assert.match(requests[1],/Halo-Setup-2\.0\.1\.exe$/);assert.match(requests[2],/\.sha256$/);
});
test('native redirect refuses foreign repositories, nonstable versions, query strings and missing redirects',async()=>{
  for(const [loc,status] of [[page.replace('/example/','/other/'),302],[page+'-beta',302],[page+'?query=x',302],['https://evil.example/releases/tag/v2.0.1',302],[null,200]]){
    const {updater,requests}=updaterWithRedirect(loc,status);
    await assert.rejects(updater.check());
    assert.equal(updater.state.diagnostic.code,'INVALID_RELEASE');assert.equal(requests.length,1);
  }
});
