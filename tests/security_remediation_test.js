const http = require('http');
const assert = require('assert');
const { execSync } = require('child_process');

process.env.JWT_SECRET = 'test_verification_secret_32_chars_long!';

const app = require('../api/index');
const { consolidateLocalStore } = require('../scripts/consolidate_duplicates');

function request(port, reqPath, method = 'GET', body = null, headers = {}) {
  return new Promise((resolve, reject) => {
    const payload = body ? JSON.stringify(body) : null;
    const req = http.request({
      hostname: '127.0.0.1',
      port,
      path: reqPath,
      method,
      headers: {
        'Content-Type': 'application/json',
        ...(payload ? { 'Content-Length': Buffer.byteLength(payload) } : {}),
        ...headers
      }
    }, (res) => {
      let raw = '';
      res.on('data', c => { raw += c; });
      res.on('end', () => {
        try {
          resolve({ status: res.statusCode, headers: res.headers, body: JSON.parse(raw) });
        } catch {
          resolve({ status: res.statusCode, headers: res.headers, body: raw });
        }
      });
    });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

async function run() {
  let passed = 0;
  let failed = 0;
  function check(cond, msg) {
    if (cond) {
      console.log(`[PASS] ${msg}`);
      passed++;
    } else {
      console.error(`[FAIL] ${msg}`);
      failed++;
    }
  }

  // 1. Git hygiene check
  const tracked = execSync('git ls-files', { encoding: 'utf8' });
  check(!tracked.includes('.env.local'), 'FIND-01: .env.local is no longer tracked in Git');
  check(!tracked.includes('data_fallback.json'), 'FIND-13: data_fallback.json is no longer tracked in Git');

  // 2. Consolidation check
  const mockStore = {
    products: [{ productId: 'p1', shopId: 's1', name: 'LED', category: 'Lights' }],
    stocks: [
      { id: 'st1', stockId: 'st1', shopId: 's1', productId: 'p1', name: 'LED', quantity: 10 },
      { id: 'st2', stockId: 'st2', shopId: 's1', productId: 'p1', name: 'LED', quantity: 50 }
    ],
    activities: []
  };
  const cons = consolidateLocalStore(mockStore);
  check(cons.mergedGroups === 1 && mockStore.stocks[0].quantity === 60, 'Duplicate stock consolidation works (10+50=60)');

  // 3. HTTP server security checks
  const server = http.createServer(app);
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;

  try {
    const statusRes = await request(port, '/api/status');
    check(statusRes.status === 200, 'GET /api/status returns 200');
    check(Boolean(statusRes.headers['content-security-policy']), 'FIND-07: Content-Security-Policy header present');
    check(Boolean(statusRes.headers['x-frame-options']), 'FIND-07: X-Frame-Options header present');
    check(statusRes.headers['x-content-type-options'] === 'nosniff', 'FIND-07: X-Content-Type-Options=nosniff present');
    check(
      statusRes.body?.data?.dbName === undefined && statusRes.body?.data?.dbError === undefined && statusRes.body?.dbError === undefined,
      'FIND-11: /api/status does not leak dbName or dbError'
    );

    // CORS check: untrusted origin should NOT get Access-Control-Allow-Origin
    const corsEvil = await request(port, '/api/status', 'GET', null, { Origin: 'https://evil.example.com' });
    check(!corsEvil.headers['access-control-allow-origin'], 'FIND-07: Untrusted Origin rejected by CORS');

    const corsLocal = await request(port, '/api/status', 'GET', null, { Origin: 'http://localhost:5173' });
    check(corsLocal.headers['access-control-allow-origin'] === 'http://localhost:5173', 'FIND-07: Trusted localhost origin allowed by CORS');

    // Static root exposure check
    const pkgRes = await request(port, '/package.json');
    check(
      (typeof pkgRes.body === 'string' && pkgRes.body.toLowerCase().includes('<!doctype html>')) || pkgRes.status === 404,
      'FIND-12: /package.json is not served statically'
    );

    // Rate limiter headers check on /api/auth/login
    const loginAttempt = await request(port, '/api/auth/login', 'POST', { email: 'a@b.com', password: 'password123' });
    check(Boolean(loginAttempt.headers['ratelimit-limit']), 'FIND-04: RateLimit-Limit header present on /api/auth/login');
    check(loginAttempt.status === 503, 'MongoDB-only enforcement returns 503 when DB disconnected (no JSON fallback)');

    console.log(`\nSummary: ${passed} PASSED, ${failed} FAILED`);
    process.exitCode = failed > 0 ? 1 : 0;
  } finally {
    server.close();
  }
}

run().catch(e => { console.error(e); process.exit(1); });
