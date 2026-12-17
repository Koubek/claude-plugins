import { createServer } from 'node:http';
import { loadConfigFile } from './config.mjs';
import { createLimiter } from './limiter.mjs';
import { createRateLimitMiddleware } from './middleware.mjs';

const config = await loadConfigFile(process.env.RATELIMIT_CONFIG ?? 'config/ratelimit.json');
const rateLimit = createRateLimitMiddleware(config, createLimiter(config));

// nginx `auth_request` target: nginx forwards the client's headers and puts the path in X-Original-URI.
createServer((req, res) => {
  const result = rateLimit({ headers: req.headers, path: req.headers['x-original-uri'] ?? req.url });
  res.writeHead(result.status, { 'content-type': 'application/json', ...result.headers });
  res.end(result.body ? JSON.stringify(result.body) : '');
}).listen(Number(process.env.PORT ?? 8081));
