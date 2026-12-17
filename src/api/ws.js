import crypto from 'node:crypto';

const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

function encodeWsTextFrame(text) {
  const payload = Buffer.from(text, 'utf8');
  let header;
  if (payload.length < 126) {
    header = Buffer.alloc(2);
    header[0] = 0x81;
    header[1] = payload.length;
  } else if (payload.length < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x81;
    header[1] = 126;
    header.writeUInt16BE(payload.length, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x81;
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(payload.length), 2);
  }
  return Buffer.concat([header, payload]);
}

export function attachRealtime(server, eventBus) {
  const sseClients = new Set();
  const wsClients = new Set();

  const onEvent = (event) => {
    const json = JSON.stringify(event);
    for (const res of sseClients) {
      try {
        res.write(`event: ${event.type}\ndata: ${json}\n\n`);
      } catch {
        sseClients.delete(res);
      }
    }
    if (wsClients.size) {
      const frame = encodeWsTextFrame(json);
      for (const sock of wsClients) {
        try {
          if (!sock.destroyed) sock.write(frame);
        } catch {
          wsClients.delete(sock);
        }
      }
    }
  };

  eventBus.on('event', onEvent);

  server.on('upgrade', (req, socket) => {
    const url = req.url || '';
    if (!url.startsWith('/ws')) {
      socket.destroy();
      return;
    }
    const key = req.headers['sec-websocket-key'];
    if (!key) {
      socket.destroy();
      return;
    }
    const accept = crypto.createHash('sha1').update(String(key) + WS_GUID).digest('base64');
    socket.write([
      'HTTP/1.1 101 Switching Protocols',
      'Upgrade: websocket',
      'Connection: Upgrade',
      `Sec-WebSocket-Accept: ${accept}`,
      '\r\n',
    ].join('\r\n'));

    wsClients.add(socket);
    socket.write(encodeWsTextFrame(JSON.stringify({ type: 'ws:connected', timestamp: new Date().toISOString() })));
    socket.on('close', () => wsClients.delete(socket));
    socket.on('error', () => wsClients.delete(socket));
  });

  const handleSse = (req, res) => {
    res.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache, no-transform',
      connection: 'keep-alive',
    });
    res.write(`event: connected\ndata: ${JSON.stringify({ ok: true })}\n\n`);
    sseClients.add(res);
    const keepAlive = setInterval(() => {
      try { res.write(': ping\n\n'); } catch { /* ignore */ }
    }, 20000);
    if (keepAlive.unref) keepAlive.unref();
    req.on('close', () => {
      clearInterval(keepAlive);
      sseClients.delete(res);
    });
  };

  return { handleSse };
}
