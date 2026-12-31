// What umbrelOS puts in front of an app: a login for everything but the
// paths an app keeps open (PROXY_AUTH_WHITELIST), as a redirect to a page on
// another port, and one address for all clients.
import http from 'node:http';

const OPEN = /^\/(v1\/|mcp(\/|$|\?))/;

export async function startGateway(target) {
  const { hostname, port } = new URL(target);
  const login = http.createServer((request, response) => {
    // Signing in: straight back to the app, with its cookie.
    const { searchParams } = new URL(request.url, 'http://x');
    response.writeHead(302, { 'Set-Cookie': 'session=yes; Path=/', Location: searchParams.get('to') || '/' }).end();
  });
  await new Promise((resolve) => login.listen(0, '127.0.0.1', resolve));
  const state = { down: false };
  const server = http.createServer((request, response) => {
    if (state.down) {
      response.writeHead(502, { 'Content-Type': 'text/html' }).end('<h1>Bad gateway</h1>');
      return;
    }
    if (!OPEN.test(request.url) && !/session=yes/.test(request.headers.cookie || '')) {
      const back = `http://${request.headers.host}/`;
      response.writeHead(302, { Location: `http://127.0.0.1:${login.address().port}/app-auth?to=${encodeURIComponent(back)}` }).end();
      return;
    }
    const upstream = http.request({ hostname, port, path: request.url, method: request.method, headers: { ...request.headers, 'x-forwarded-for': '172.16.0.1' } }, (answer) => {
      response.writeHead(answer.statusCode, answer.headers);
      answer.pipe(response);
    });
    upstream.on('error', () => response.writeHead(502).end());
    response.on('close', () => upstream.destroy());
    request.pipe(upstream);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return Object.assign(state, {
    url: `http://127.0.0.1:${server.address().port}`,
    stop() {
      for (const item of [server, login]) {
        item.closeAllConnections();
        item.close();
      }
    }
  });
}
