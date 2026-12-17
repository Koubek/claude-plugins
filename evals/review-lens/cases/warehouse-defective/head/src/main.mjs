import { createServer } from 'node:http';
import { config } from './config.mjs';
import { createHandler } from './http.mjs';
import { openRepository } from './repository.mjs';
import { expireReservations } from './reservations.mjs';

const log = (level, ...args) => (level === 'error' ? console.error : console.log)(new Date().toISOString(), level, ...args);

async function openStore() {
  if (config.store === 'pg') {
    const { createPgRepository } = await import('./adapters/pg-repository.mjs');
    return createPgRepository({ connectionString: config.databaseUrl });
  }
  return openRepository({ file: config.dataFile });
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.setEncoding('utf8');
    req.on('data', (chunk) => {
      raw += chunk;
      if (raw.length > 1_000_000) req.destroy(new Error('request body too large'));
    });
    req.on('end', () => {
      try {
        resolve(raw ? JSON.parse(raw) : undefined);
      } catch (err) {
        reject(err);
      }
    });
    req.on('error', reject);
  });
}

const repo = await openStore();
const handle = createHandler(repo, { log });

const server = createServer(async (req, res) => {
  let response;
  try {
    const body = await readJson(req);
    const { pathname } = new URL(req.url, 'http://localhost');
    response = await handle({ method: req.method, path: pathname, body });
  } catch (err) {
    response = { status: 400, body: { error: 'bad_request', message: err.message } };
  }
  res.writeHead(response.status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(response.body));
});

setInterval(() => {
  expireReservations(repo)
    .then((keys) => (keys.length > 0 ? repo.flush() : undefined))
    .catch((err) => log('error', 'expiry sweep failed', err));
}, config.expirySweepMs).unref();

server.listen(config.port, () => log('info', `warehouse service listening on ${config.port}`));
