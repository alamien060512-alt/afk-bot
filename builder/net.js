// Connect the same way the AFK bot does (its Microsoft sign-in and RakNet fixes are reused).
'use strict';
const path = require('path');

async function createClient(cfg, log) {
  if (!global.__rakStub) {
    let native = true;
    try { require('raknet-native'); } catch { native = false; }
    if (!native) {
      global.__rakStub = true;
      require('../bot/raknet-patch');
      const Module = require('module'), load = Module._load;
      Module._load = function (req, ...r) { return req === 'raknet-native' ? {} : load.call(this, req, ...r); };
    }
  }
  require('../bot/msa-patch'); require('../bot/crypto-patch');
  const bedrock = require('bedrock-protocol');
  const jsp = !!global.__rakStub;
  const host = (await require('dns').promises.lookup(cfg.host, { family: 4 })).address;
  const { probe, useHttpSignalling } = require('./nethernet-http');
  const info = cfg.transport === 'raknet' ? null : await probe(host, cfg.port);
  const nethernet = cfg.transport === 'nethernet' || !!info;
  if (info && info.version) log(`server is version ${info.version} (protocol ${info.protocol}), the bot speaks ${cfg.version || require('bedrock-protocol/src/options').CURRENT_VERSION}`);
  log(`connecting over ${nethernet ? 'NetherNet' : 'RakNet'}`);
  const client = bedrock.createClient({
    host, port: cfg.port, username: cfg.name, offline: !!cfg.offline,
    version: cfg.version || require('bedrock-protocol/src/options').CURRENT_VERSION,
    transport: nethernet ? 'nethernet' : 'raknet',
    raknetBackend: jsp ? 'jsp-raknet' : 'raknet-native', skipPing: nethernet || jsp,
    nethernet: nethernet ? { networkId: 1n } : undefined,        // any value: we are not using LAN discovery
    profilesFolder: path.resolve(cfg.authDir || path.join('data', 'auth', cfg.name)),
    flow: 'sisu', authTitle: require('prismarine-auth').Titles.MinecraftAndroid, deviceType: 'Android',
    connectTimeout: 20000, viewDistance: cfg.viewDistance || 8,
    onMsaCode: (d) => log(`SIGN-IN NEEDED: open ${d.verification_uri || 'https://www.microsoft.com/link'} and enter code ${d.user_code}`),
    conLog: (m) => log('net: ' + m),
  });
  if (nethernet) useHttpSignalling(client, host, cfg.port, log);
  return client;
}
module.exports = { createClient };
