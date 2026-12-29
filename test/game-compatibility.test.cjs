const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {execFileSync}=require('node:child_process');
const {buildConfig,buildRules,DEFAULT_SETTINGS,toYaml}=require('../electron/config.cjs');
const {buildBasicConfig}=require('../electron/geo-basic.cjs');
const {GAME_PROCESSES,gameCompatibilityRules,activeGameNames}=require('../electron/game-compatibility.cjs');
const {settingsPatch}=require('../electron/validate.cjs');
const settings={mode:'global',tun:true,gameCompatibility:true};
const game='PROCESS-NAME,cs2.exe,DIRECT';
const options={settings,proxies:[{name:'example',type:'http',server:'127.0.0.1',port:1}],controller:{port:9097,secret:'test'}};
test('feature is opt-in, valid and requires TUN; no blanket network change',()=>{
  assert.equal(DEFAULT_SETTINGS.gameCompatibility,false);
  assert.deepEqual(settingsPatch({gameCompatibility:true},[]),{gameCompatibility:true});
  assert.throws(()=>settingsPatch({gameCompatibility:'true'},[]));
  assert.deepEqual(gameCompatibilityRules({...settings,tun:false}),[]);
  assert.deepEqual(gameCompatibilityRules({...settings,gameCompatibility:false}),[]);
  assert.equal(gameCompatibilityRules(settings).length,GAME_PROCESSES.length);
  assert.ok(gameCompatibilityRules(settings).every(r=>/^PROCESS-NAME,[A-Za-z0-9_-]+\.exe,DIRECT$/.test(r)));
  assert.ok(!gameCompatibilityRules(settings).some(r=>/javaw|chrome|discord|steam\.exe|mihomo|anticheat/i.test(r)));
});
test('automatic process-match direct only for exact preset games; other defaults unchanged',()=>{
  const off=buildRules({settings:{...settings,gameCompatibility:false}});
  const on=buildRules({settings});
  const added=on.filter(r=>!off.includes(r));
  assert.deepEqual(added,gameCompatibilityRules(settings));
  assert.deepEqual(on.filter(r=>!added.includes(r)),off);
  assert.ok(on.includes(game));
  assert.equal(on.at(-1),'MATCH,VPN');
  assert.ok(!on.includes('PROCESS-NAME,chrome.exe,DIRECT'));
});
test('explicit app rules, including protected and case-insensitive rules assignments, always win',()=>{
  for(const rule of [{process:'CS2.EXE',action:'vpn',killSwitch:true},{process:'cs2.exe',action:'block'},{process:'cs2.exe',action:'rules'},{process:'cs2.exe',action:'wifi',policyBlocked:true}]){
    const rules=buildRules({settings,appRules:[rule]});
    assert.ok(!rules.includes(game),JSON.stringify(rule));
  }
  const cfg=buildConfig({...options,appRules:[{process:'cs2.exe',action:'vpn',killSwitch:true}],routingRules:[]});
  assert.ok(!cfg.rules.includes(game),'raw explicit protection must survive derived-rule omission');
});
test('explicit destination rules and ad blocking take priority; only default rules come later',()=>{
  const rules=buildRules({settings:{...settings,adblock:true},userSites:[{domain:'blocked.test',action:'block'},{domain:'vpn.test',action:'vpn'}]});
  const i=rules.indexOf(game);
  assert.ok(i>rules.indexOf('DOMAIN-SUFFIX,blocked.test,REJECT'));
  assert.ok(i>rules.indexOf('DOMAIN-SUFFIX,vpn.test,VPN'));
  assert.ok(i>rules.indexOf('GEOSITE,category-ads-all,REJECT'));
  assert.ok(i<rules.indexOf('MATCH,VPN'));
});
test('offline geodata fallback honors eligible game direct routes with default VPN preserved',()=>{
  const cfg=buildBasicConfig(options);
  assert.ok(cfg.rules.includes(game));assert.equal(cfg.rules.at(-1),'MATCH,VPN');
});
const bin=path.resolve(__dirname,'..','resources',process.platform==='win32'?'core/mihomo.exe':'core-linux/mihomo');
test('native mihomo parses exact game rules', {skip:!fs.existsSync(bin)&&'bundled mihomo unavailable',timeout:10000},t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'halo-game-routing-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const cfg=buildConfig({...options,settings:{...settings,mixedPort:0}});
  cfg.rules=cfg.rules.filter(r=>!r.startsWith('GEOIP,'));
  cfg.dns={enable:false};
  // Configuration validation only, not a live kernel or adapter change.
  const file=path.join(dir,'config.yaml');
  fs.writeFileSync(file,toYaml(cfg));
  execFileSync(bin,['-t','-d',dir,'-f',file],{timeout:8000,stdio:'pipe'});
});

test('activity is real observed direct traffic, not a guessed running game',()=>{
  const eligible=gameCompatibilityRules(settings);
  const row=(process,kind='direct',rule='ProcessName',rulePayload=process)=>({process,observation:{kind,rule,rulePayload}});
  const rows=[row('cs2.exe'),row('cs2.exe'),row('overwatch.exe','vpn'),row('r5apex.exe','direct','Match'),row('chrome.exe')];
  assert.deepEqual(activeGameNames(rows,eligible,eligible),['Counter-Strike 2']);
  assert.deepEqual(activeGameNames(rows,[],eligible),[]);
  assert.deepEqual(activeGameNames(rows,eligible,[]),[]);
  assert.deepEqual(activeGameNames([],eligible,eligible),[]);
});
