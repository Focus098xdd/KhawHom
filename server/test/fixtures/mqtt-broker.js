// The smallest broker the real client accepts: says yes, then sends `messages[topic]` to whoever subscribes.
import net from 'node:net';
import packet from 'mqtt-packet';

export async function startBroker(messages, { password } = {}) {
  const sockets = new Set();
  const server = net.createServer((socket) => {
    sockets.add(socket);
    const send = (p) => socket.write(packet.generate(p));
    const parser = packet.parser();
    parser.on('packet', (p) => {
      if (p.cmd === 'connect') send({ cmd: 'connack', returnCode: password && String(p.password) !== password ? 5 : 0, sessionPresent: false });
      if (p.cmd === 'pingreq') send({ cmd: 'pingresp' });
      if (p.cmd === 'subscribe') {
        send({ cmd: 'suback', messageId: p.messageId, granted: p.subscriptions.map(() => 0) });
        for (const { topic } of p.subscriptions) if (topic in messages) send({ cmd: 'publish', topic, payload: messages[topic], qos: 0, retain: true });
      }
    });
    socket.on('data', (d) => parser.parse(d));
    socket.on('error', () => {});
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return {
    url: `mqtt://127.0.0.1:${server.address().port}`,
    publish: (topic, payload) => { for (const s of sockets) if (!s.destroyed) s.write(packet.generate({ cmd: 'publish', topic, payload, qos: 0 })); },
    drop: () => { for (const s of sockets) s.destroy(); },
    close: () => { for (const s of sockets) s.destroy(); server.close(); },
  };
}
