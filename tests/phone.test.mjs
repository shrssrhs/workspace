import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { phoneGateway } from '../scripts/phone.mjs';

test('phone gateway requires owner identity and same-origin writes, preserves streaming and secure cookies', async t => {
  const listen = server => new Promise(resolve => {
    server.listen(0, '127.0.0.1', () => resolve(server.address().port));
    t.after(() => { server.closeAllConnections(); server.close(); });
  });
  let requests = 0;
  const port = await listen(createServer((req, res) => {
    requests++;
    assert.equal(req.headers['x-workspace-native'],undefined);
    res.setHeader('Set-Cookie', 'example=value; HttpOnly');
    res.write('first\n');
    res.end(req.headers.origin);
  }));
  const gateway = phoneGateway('https://private.example:9443', 'owner', port);
  const local = await listen(gateway);
  const {request} = await import('node:http');
  function send(identity, origin) {
    return new Promise((resolve, reject) => {
      const req = request({host:'127.0.0.1', port:local, method:'POST',
        headers:{host:'private.example:9443', 'tailscale-user-login':identity, 'x-workspace-native':'review', origin}
      }, async res => {
        let body = '';
        for await (const chunk of res) body += chunk;
        resolve({code:res.statusCode, cookie:res.headers['set-cookie']?.[0], body});
      });
      req.once('error', reject);
      req.end();
    });
  }
  assert.equal((await send('other', 'https://private.example:9443')).code, 403);
  assert.equal((await send('owner', 'https://other.example')).code, 403);
  const result = await send('owner', 'https://private.example:9443');
  assert.equal(result.code, 200);
  assert.match(result.cookie, /HttpOnly; Secure/);
  assert.equal(result.body, `first\nhttp://127.0.0.1:${port}`);
  assert.equal(requests, 1);
});
