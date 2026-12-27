const http = require('http');
const path = require('path');
const fs = require('fs');
const dotenv = require('dotenv');

const localEnvPath = path.join(__dirname, '../.env.local');
if (fs.existsSync(localEnvPath)) {
  dotenv.config({ path: localEnvPath });
}
dotenv.config();
if (!process.env.JWT_SECRET) {
  process.env.JWT_SECRET = 'test_runtime_jwt_secret_for_verification_32_chars!';
}

const app = require('../api/index');
const Shop = require('../api/models/Shop');
const User = require('../api/models/User');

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
        'X-Requested-With': 'Stocktracker',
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

  const server = http.createServer(app);
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;

  const createdShopIds = [];

  try {
    const ts = Date.now();
    const ownerEmail = `login_owner_${ts}@test.local`;
    const partnerEmail = `login_partner_${ts}@test.local`;
    const staffEmail = `login_staff_${ts}@test.local`;
    const password = 'Password123!';

    // 1. Register Owner (also tests same-origin production CORS header simulation)
    const reg = await request(port, '/api/auth/register', 'POST', {
      shopName: `LoginTestShop_${ts}`,
      phone: '9999999999',
      email: ownerEmail,
      ownerName: 'Owner',
      ownerPassword: password
    }, {
      Origin: 'https://stocktracker.vercel.app',
      'X-Forwarded-Host': 'stocktracker.vercel.app'
    });
    check(reg.status !== 500, `Same-origin Vercel production Origin does NOT cause CORS 500 (status=${reg.status})`);
    check(reg.headers['access-control-allow-origin'] === 'https://stocktracker.vercel.app', 'Access-Control-Allow-Origin echoes same-origin Vercel host');

    // Untrusted cross-origin does NOT return 500
    const evilCors = await request(port, '/api/auth/login', 'POST', {
      email: ownerEmail,
      password
    }, {
      Origin: 'https://evil.example.com',
      'X-Forwarded-Host': 'stocktracker.vercel.app'
    });
    check(evilCors.status !== 500 && !evilCors.headers['access-control-allow-origin'], 'Untrusted cross-origin rejected cleanly without HTTP 500');

    if (reg.status === 503) {
      check(reg.body.dbMode === 'disconnected', 'MongoDB connection failure returns 503 (never HTTP 500)');
      console.log('[INFO] MongoDB unavailable in this run; DB-backed login assertions skipped.');
    } else {
      check(reg.status === 200 && reg.body.success, 'Registered Owner account in MongoDB');
      createdShopIds.push(reg.body.data.user.shopId);

      const ownerCookieInit = (reg.headers['set-cookie'] || []).map(c => c.split(';')[0]).join('; ');
      await request(port, '/api/users', 'POST', { name: 'Partner', email: partnerEmail, role: 'partner', password }, { Cookie: ownerCookieInit });
      await request(port, '/api/users', 'POST', { name: 'Staff', email: staffEmail, role: 'staff', password }, { Cookie: ownerCookieInit });

      // 3. Owner, Partner, Staff login with HttpOnly cookie verification
      for (const [label, email] of [['Owner', ownerEmail], ['Partner', partnerEmail], ['Staff', staffEmail]]) {
        const res = await request(port, '/api/auth/login', 'POST', { email, password }, {
          Origin: 'https://stocktracker.vercel.app',
          'X-Forwarded-Host': 'stocktracker.vercel.app'
        });
        const setCookie = (res.headers['set-cookie'] || []).join('; ');
        check(res.status === 200 && res.body.success && setCookie.includes('stocktaker_auth=') && setCookie.includes('HttpOnly'), `${label} login succeeds (200) and sets HttpOnly cookie`);
      }

      // 4. Incorrect password & non-existing email -> 401
      const badPass = await request(port, '/api/auth/login', 'POST', { email: ownerEmail, password: 'WrongPassword!' });
      check(badPass.status === 401, 'Incorrect password returns 401');

      const noUser = await request(port, '/api/auth/login', 'POST', { email: `missing_${ts}@test.local`, password });
      check(noUser.status === 401, 'Non-existing email returns 401');

      // 5. Session persistence & logout
      const loginRes = await request(port, '/api/auth/login', 'POST', { email: ownerEmail, password });
      const cookie = (loginRes.headers['set-cookie'] || []).map(c => c.split(';')[0]).join('; ');
      const meRes = await request(port, '/api/auth/me', 'GET', null, { Cookie: cookie });
      check(meRes.status === 200 && meRes.body.data.user.email === ownerEmail, 'Session persists via HttpOnly cookie on /api/auth/me');

      const logoutRes = await request(port, '/api/auth/logout', 'POST', null, { Cookie: cookie });
      check(logoutRes.status === 200, 'Logout succeeds (200)');
    }

    console.log(`\nSummary: ${passed} PASSED, ${failed} FAILED`);
    process.exitCode = failed > 0 ? 1 : 0;
  } finally {
    for (const sid of createdShopIds) {
      await Promise.all([
        User.deleteMany({ shopId: sid }),
        Shop.deleteMany({ shopId: sid })
      ]);
    }
    server.close();
  }
}

run().catch(e => { console.error(e); process.exit(1); });
