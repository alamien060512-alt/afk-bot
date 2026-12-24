// npm run check   -> why can't the bot reach the server? Sends a RakNet status ping and tries TCP.
'use strict';
const dgram = require('dgram');
const { probe } = require('./nethernet-http');
const { loadConfig } = require('./index');

const MAGIC = Buffer.from('00ffff00fefefefefdfdfdfd12345678', 'hex');

function raknetPing(host, port, timeout = 3000, tries = 3) {
  return new Promise((done) => {
    const socket = dgram.createSocket('udp4');
    const packet = Buffer.alloc(33); packet[0] = 0x01; packet.writeBigInt64BE(BigInt(Date.now()), 1); MAGIC.copy(packet, 9);
    const finish = (v) => { clearInterval(again); clearTimeout(end); socket.close(); done(v); };
    const send = () => socket.send(packet, port, host, () => {});
    const again = setInterval(send, timeout / tries), end = setTimeout(() => finish(null), timeout);
    socket.on('message', (m) => { if (m[0] === 0x1c && m.length > 35) finish(m.subarray(35).toString().split(';')); });
    socket.on('error', () => finish(null));
    send();
  });
}

async function check(host, port) {
  const [pong, nethernet] = await Promise.all([raknetPing(host, port), probe(host, port)]);
  const lines = [`RakNet ping (UDP): ${pong ? `answered - "${pong[1]}", version ${pong[3]}, protocol ${pong[2]}` : 'no answer'}`, `NetherNet (TCP): ${nethernet ? 'answered' : 'no answer'}`];
  const { Versions, CURRENT_VERSION } = require('bedrock-protocol/src/options');
  if (nethernet && nethernet.version) lines.push(`Server version ${nethernet.version}, protocol ${nethernet.protocol}. The bot speaks ${CURRENT_VERSION}, protocol ${Versions[CURRENT_VERSION]}.`);
  if (nethernet) lines.push('=> NetherNet server: the bot can join it ("transport": "auto" or "nethernet").');
  else if (pong) lines.push('=> RakNet server: the bot can join it. Set "version" in builder.json if it differs from the one the bot uses.');
  else lines.push('=> Nothing answered. Check the address and port, turn off any VPN, and allow Node.js through the firewall.\n   (Some RakNet servers ignore pings, so the bot still tries RakNet.)');
  return lines.join('\n');
}

if (require.main === module) {
  const cfg = loadConfig(process.env.BUILDER_CONFIG || 'builder.json');
  console.log(`Checking ${cfg.host}:${cfg.port} ...`);
  check(cfg.host, cfg.port).then(console.log);
}
module.exports = { check };
