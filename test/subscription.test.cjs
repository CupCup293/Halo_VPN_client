const test = require('node:test');
const assert = require('node:assert');
const { parseSubscription, parseLink, parseUserInfo } = require('../electron/subscription.cjs');

test('vless reality', () => {
  const p = parseLink('vless://11111111-2222-3333-4444-555555555555@1.2.3.4:443?type=tcp&security=reality&pbk=PUBKEY&sid=ab&sni=www.microsoft.com&fp=chrome&flow=xtls-rprx-vision#%F0%9F%87%AF%F0%9F%87%B5%20Tokyo');
  assert.equal(p.type, 'vless');
  assert.equal(p.server, '1.2.3.4');
  assert.equal(p.port, 443);
  assert.equal(p.flow, 'xtls-rprx-vision');
  assert.equal(p.servername, 'www.microsoft.com');
  assert.deepEqual(p['reality-opts'], { 'public-key': 'PUBKEY', 'short-id': 'ab' });
  assert.equal(p.name, '🇯🇵 Tokyo');
});

test('ss: SIP002 и старый формат', () => {
  const userinfo = Buffer.from('chacha20-ietf-poly1305:pass').toString('base64');
  const a = parseLink(`ss://${userinfo}@5.6.7.8:8388#Almaty`);
  assert.deepEqual([a.cipher, a.password, a.server, a.port, a.name], ['chacha20-ietf-poly1305', 'pass', '5.6.7.8', 8388, 'Almaty']);
  const old = Buffer.from('aes-256-gcm:pw@9.9.9.9:1234').toString('base64');
  const b = parseLink(`ss://${old}#Old`);
  assert.deepEqual([b.cipher, b.password, b.server, b.port], ['aes-256-gcm', 'pw', '9.9.9.9', 1234]);
});

test('vmess, trojan, hy2, tuic', () => {
  const vm = Buffer.from(JSON.stringify({ ps: 'HK', add: 'h.example', port: '443', id: 'uuid', aid: '0', net: 'ws', path: '/ws', host: 'h.example', tls: 'tls' })).toString('base64');
  const v = parseLink(`vmess://${vm}`);
  assert.equal(v.network, 'ws');
  assert.equal(v['ws-opts'].path, '/ws');
  assert.equal(parseLink('trojan://secret@t.example:443?sni=t.example#TR').password, 'secret');
  const h = parseLink('hy2://pw@h2.example:8443?sni=h2.example&obfs=salamander&obfs-password=x#SG');
  assert.equal(h.type, 'hysteria2');
  assert.equal(h.obfs, 'salamander');
  const t = parseLink('tuic://uuid:pw@tu.example:443?congestion_control=bbr&alpn=h3#DE');
  assert.deepEqual([t.uuid, t.password, t.alpn[0]], ['uuid', 'pw', 'h3']);
});

test('base64-подписка и Clash YAML', () => {
  const body = Buffer.from('trojan://a@x.example:443#A\nvless://u@y.example:443?security=tls#B\nmusor').toString('base64');
  const r = parseSubscription(body);
  assert.equal(r.format, 'Base64');
  assert.deepEqual(r.proxies.map((p) => p.name), ['A', 'B']);
  const y = parseSubscription('proxies:\n  - {name: N1, type: ss, server: s, port: 1, cipher: aes-128-gcm, password: p}\nrules: []\n');
  assert.equal(y.format, 'Clash YAML');
  assert.equal(y.proxies[0].name, 'N1');
});

test('subscription-userinfo', () => {
  assert.deepEqual(parseUserInfo('upload=10; download=20; total=100; expire=1700000000'), {
    upload: 10,
    download: 20,
    total: 100,
    expire: 1700000000000,
  });
});

test('ss: SIP002 with a slash, IPv6 and supported plugin options', () => {
  const userinfo = Buffer.from('aes-128-gcm:secret').toString('base64url');
  const node = 'ss://' + userinfo + '@[2001:db8::20]:443/';
  const obfs = parseSubscription(node + '?plugin=' + encodeURIComponent('simple-obfs;obfs=tls;obfs-host=edge.example') + '#Node').proxies[0];
  assert.deepEqual([obfs.server, obfs.port, obfs.name, obfs.plugin], ['2001:db8::20', 443, 'Node', 'obfs']);
  assert.deepEqual(obfs['plugin-opts'], { mode: 'tls', host: 'edge.example' });
  const websocket = parseLink(node + '?plugin=' + encodeURIComponent('v2ray-plugin;tls;host=edge.example;path=/foo\\;bar;mux=0'));
  assert.deepEqual(websocket['plugin-opts'], { mode: 'websocket', tls: true, host: 'edge.example', path: '/foo;bar', mux: false });
  assert.equal(parseLink(node + '?plugin=unsupported'), null);
  assert.equal(parseLink(node).port, 443);
});

test('sing-box: WebSocket and gRPC transport survive import', () => {
  const { proxies } = parseSubscription(JSON.stringify({ outbounds: [
    null,
    { type: 'vless', tag: 'ws', server: 'ws.example', server_port: 443, uuid: 'uuid', transport: {
      type: 'ws', path: '/edge', headers: { Host: 'edge.example', 'X-Test': ['alpha', 'beta'] },
      max_early_data: 1024, early_data_header_name: 'Sec-WebSocket-Protocol',
    } },
    { type: 'trojan', tag: 'grpc', server: 'grpc.example', server_port: 443, password: 'test', transport: {
      type: 'grpc', service_name: 'edge-service',
    } },
    { type: 'vmess', tag: 'tcp', server: 'tcp.example', server_port: 443, uuid: 'uuid' },
  ] }));
  assert.equal(proxies[0].network, 'ws');
  assert.deepEqual(proxies[0]['ws-opts'], {
    path: '/edge', headers: { Host: 'edge.example', 'X-Test': 'alpha, beta' },
    'max-early-data': 1024, 'early-data-header-name': 'Sec-WebSocket-Protocol',
  });
  assert.equal(proxies[1].network, 'grpc');
  assert.deepEqual(proxies[1]['grpc-opts'], { 'grpc-service-name': 'edge-service' });
  assert.equal(proxies[2].network, undefined);
});

test('sing-box: VMess TLS parameters survive independently of the selected transport', () => {
  const vmess = { type: 'vmess', server: 'server.example', server_port: 443, uuid: 'test' };
  const { proxies } = parseSubscription(JSON.stringify({ outbounds: [
    { ...vmess, tag: 'secure', transport: { type: 'ws', path: '/vmess' },
      tls: { enabled: true, server_name: 'edge.example', alpn: ['http/1.1'], utls: { enabled: true, fingerprint: 'chrome' } } },
    { ...vmess, tag: 'plain', tls: { enabled: false, server_name: 'not-used.example' } },
  ] }));
  assert.equal(proxies[0].tls, true);
  assert.equal(proxies[0].servername, 'edge.example');
  assert.deepEqual(proxies[0].alpn, ['http/1.1']);
  assert.equal(proxies[0]['client-fingerprint'], 'chrome');
  assert.equal(proxies[0].network, 'ws');
  assert.equal(proxies[0]['ws-opts'].path, '/vmess');
  assert.equal(proxies[1].tls, undefined);
  assert.equal(proxies[1].servername, undefined);
});

test('Clash subscriptions in JSON retain their proxy list and reject disallowed node types', () => {
  const { proxies, format } = parseSubscription(JSON.stringify({ proxies: [
    { name: 'JSON node', server: 'node.example', port: '8443', type: 'ss', cipher: 'aes-128-gcm', password: 'test' },
    { name: 'Not a proxy', server: 'node.example', port: 443, type: 'direct' },
  ] }));
  assert.equal(format, 'Clash JSON');
  assert.deepEqual(proxies.map(({ name, port }) => [name, port]), [['JSON node', 8443]]);
});

test('incomplete VMess and VLESS nodes do not survive import alongside valid nodes', () => {
  const body = [
    'proxies:',
    "  - {name: missing-id, type: vmess, server: vm.example, port: 443}",
    "  - {name: blank-id, type: vless, server: vl.example, port: 443, uuid: ' '}",
    '  - {name: numeric-id, type: vless, server: vl.example, port: 443, uuid: 1234}',
    "  - {name: good-id, type: vmess, server: vm.example, port: 443, uuid: '11111111-2222-4333-8444-555555555555'}",
    "  - {name: normal, type: ss, server: ss.example, port: 443, cipher: aes-128-gcm, password: 'test'}",
  ].join('\n');
  assert.deepEqual(parseSubscription(body).proxies.map((p) => p.name), ['good-id', 'normal']);
});

test('Clash YAML and JSON assign the same name to an otherwise valid unnamed server', () => {
  const node = { type: 'ss', server: 'node.example', port: 443, cipher: 'aes-128-gcm', password: 'test' };
  const fromJson = parseSubscription(JSON.stringify({ proxies: [node] })).proxies;
  const fromYaml = parseSubscription('proxies:\n  - ' + JSON.stringify(node)).proxies;
  assert.equal(fromYaml.length, 1);
  assert.equal(fromYaml[0].name, 'node.example:443');
  assert.deepEqual(fromYaml, fromJson);
});

test('broken quota headers do not manufacture unlimited traffic or invalid numbers', () => {
  assert.equal(parseUserInfo('total=unavailable; expire=unknown'), null);
  assert.equal(parseUserInfo('total=100; upload=9999999999999999999999'), null);
  assert.equal(parseUserInfo('total=100; expire=8640000000001'), null);
  assert.equal(parseUserInfo('custom=12'), null);
  assert.deepEqual(parseUserInfo('total=0; expire=0'), { total: 0, expire: 0, upload: 0, download: 0 });
});
