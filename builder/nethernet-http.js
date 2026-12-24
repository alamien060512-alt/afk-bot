// NetherNet "join by address": current servers take the WebRTC offer over plain HTTP on their TCP game port
// (POST /v1/join/{ourId}, application/sdp) and reply with the answer. The library only knows LAN and Xbox
// signalling, so this carries those two messages; the game data then flows over UDP as usual.
'use strict';
const http = require('http');
const { SignalStructure, SignalType } = require('nethernet/src/signalling');

function request(host, port, method, path, body, timeout = 10000) {
  return new Promise((ok, fail) => {
    const headers = body ? { 'Content-Type': 'application/sdp', Accept: 'application/sdp', 'Content-Length': Buffer.byteLength(body) } : {};
    const req = http.request({ host, port, method, path, headers, timeout, agent: false }, (res) => {
      let data = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { data += c; if (data.length > 100000) req.destroy(new Error('reply too large')); });
      res.on('end', () => ok({ status: res.statusCode, type: res.headers['content-type'] || '', body: data }));
    });
    req.on('timeout', () => req.destroy(new Error('no reply to the join request')));
    req.on('error', fail);
    req.end(body);
  });
}

// Does a NetherNet server answer on this address? Returns what it says about itself ({version, protocol, ...}).
async function probe(host, port, timeout = 4000) {
  try {
    const r = await request(host, port, 'GET', '/v1/join', null, timeout);
    if (r.status !== 200) return null;
    try { return JSON.parse(r.body) || {}; } catch { return {}; }
  } catch { return null; }
}

// The server wants proof of who is connecting inside the offer. A signed-in client already has one from
// Microsoft; offline the library only makes one later (at login), so make a self-signed one now.
function offlineIdentity(client) {
  const JWT = require('jsonwebtoken');
  const privateKey = client.ecdhKeyPair.privateKey, p = client.profile;
  const token = JWT.sign({ cpk: client.clientX509, xid: String(p.xuid || '0'), xname: client.username, identity: p.uuid, leguuid: p.uuid, mid: '' }, privateKey,
    { algorithm: 'ES384', notBefore: 0, issuer: 'self', expiresIn: 3600, audience: 'api://auth-minecraft-services/multiplayer', header: { x5u: client.clientX509, typ: undefined } });
  return { privateKey, token };
}

// Call right after createClient. The library may already be waiting for a LAN server that will never answer.
function useHttpSignalling(client, host, port, log) {
  const install = () => {
    const rtc = client.connection && client.connection.nethernet;
    if (!rtc || rtc._externalSignaling) return;
    rtc.signalHandler = (signal) => {
      if (signal.type !== SignalType.ConnectRequest) return;          // our addresses are already in the offer
      const fail = (why) => { log('net: ' + why); client.emit('error', new Error(why)); client.close(); };
      request(host, port, 'POST', `/v1/join/${rtc.networkId}`, signal.data).then((r) => {
        if (!r.body.startsWith('v=')) return fail(`the server refused to connect (HTTP ${r.status}, code ${r.body.slice(0, 80) || 'none'})`);
        rtc.handleSignal(new SignalStructure(SignalType.ConnectResponse, rtc.connectionId, r.body, rtc.serverNetworkId));
      }).catch((e) => fail(e.message));
    };
    if (!rtc.identity && client.options.offline) rtc.identity = offlineIdentity(client);
    if (rtc._pendingConnect) { rtc._pendingConnect = false; rtc.startOffer(); }
  };
  client.prependOnceListener('connect_allowed', install);
  install();
}

module.exports = { probe, useHttpSignalling };
