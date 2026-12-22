const http = require('http');
process.env.ALLOW_LOCAL_FALLBACK = 'true';
const { consolidateLocalStore } = require('../scripts/consolidate_duplicates');

function request(port, reqPath, method = 'GET', body = null, token = null) {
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
        ...(token ? { Authorization: `Bearer ${token}` } : {})
      }
    }, (res) => {
      let raw = '';
      res.on('data', chunk => { raw += chunk; });
      res.on('end', () => {
        try {
          resolve({ status: res.statusCode, body: JSON.parse(raw) });
        } catch {
          resolve({ status: res.statusCode, body: raw });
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
  function assert(cond, msg) {
    if (cond) {
      console.log(`[PASS] ${msg}`);
      passed++;
    } else {
      console.error(`[FAIL] ${msg}`);
      failed++;
    }
  }

  // Test consolidation utility on synthetic duplicate data
  const mockStore = {
    products: [{ productId: 'prod_1', shopId: 's1', name: 'BRIENTEX LED LIGHT', category: 'Lights' }],
    stocks: [
      { id: 'st_1', stockId: 'st_1', shopId: 's1', productId: 'prod_1', name: 'BRIENTEX LED LIGHT', quantity: 10, dealerName: 'Dealer A', createdAt: '2026-01-01T00:00:00Z' },
      { id: 'st_2', stockId: 'st_2', shopId: 's1', productId: 'prod_1', name: 'BRIENTEX LED LIGHT', quantity: 50, dealerName: 'Dealer B', createdAt: '2026-01-02T00:00:00Z' }
    ],
    activities: [
      { id: 'a1', activityId: 'a1', shopId: 's1', type: 'add', itemId: 'st_1', quantity: 10, dealerName: 'Dealer A' },
      { id: 'a2', activityId: 'a2', shopId: 's1', type: 'add', itemId: 'st_2', quantity: 50, dealerName: 'Dealer B' }
    ]
  };
  const consRes = consolidateLocalStore(mockStore);
  assert(consRes.mergedGroups === 1 && consRes.removedRecords === 1, 'Consolidate utility merges duplicate stock records');
  assert(mockStore.stocks.length === 1 && mockStore.stocks[0].quantity === 60, 'Consolidated stock sums quantities (10 + 50 = 60)');
  assert(mockStore.activities.length === 2 && mockStore.activities.every(a => a.productId === 'prod_1'), 'All purchase activities preserved and linked to productId');

  const app = require('../api/index');
  const server = http.createServer(app);
  await new Promise((resolve, reject) => {
    server.listen(0, '127.0.0.1', resolve);
    server.on('error', reject);
  });
  const port = server.address().port;

  try {
    const ts = Date.now();
    const reg = await request(port, '/api/auth/register', 'POST', {
      shopName: `DupTestShop_${ts}`,
      phone: '9999999999',
      email: `duptest_${ts}@test.com`,
      ownerName: 'Owner',
      ownerPassword: 'password123'
    });
    assert(reg.status === 200 && reg.body.success, 'Registered test shop');
    const token = reg.body.data.token;

    // Scenario 1: Create master product with SKU
    const prodRes = await request(port, '/api/products', 'POST', {
      name: 'BRIENTEX LED LIGHT (180/200)',
      sku: 'BRIH4200',
      category: 'Lighting'
    }, token);
    assert(prodRes.status === 200 && prodRes.body.data.sku === 'BRIH4200', 'Created master product with SKU BRIH4200');
    const productId = prodRes.body.data.productId;

    // Reject duplicate product by name or SKU
    const dupNameRes = await request(port, '/api/products', 'POST', {
      name: 'brientex led light (180/200)',
      category: 'Lighting'
    }, token);
    assert(dupNameRes.status === 400, 'Rejected duplicate product by case-insensitive name');

    const dupSkuRes = await request(port, '/api/products', 'POST', {
      name: 'Another Name',
      sku: 'brih4200',
      category: 'Lighting'
    }, token);
    assert(dupSkuRes.status === 400, 'Rejected duplicate product by case-insensitive SKU');

    // Scenario 1 & 3 & 4 & 5: Add stock from Dealer A (10 Set @ 100)
    const addA = await request(port, '/api/stocks', 'POST', {
      productId,
      quantity: 10,
      unit: 'set',
      price: 100,
      dealerName: 'Dealer A',
      colour: 'White',
      buyDate: '2026-10-01',
      transactionType: 'bill',
      billNo: 'BILL-A1',
      idempotencyKey: `key-a-${ts}`
    }, token);
    assert(addA.status === 200 && addA.body.data.quantity === 10, 'Added 10 Set from Dealer A');

    // Scenario 2 & 3 & 4 & 5: Add same product from Dealer B (50 Set @ 95, different colour)
    const addB = await request(port, '/api/stocks', 'POST', {
      productId,
      quantity: 50,
      unit: 'set',
      price: 95,
      dealerName: 'Dealer B',
      colour: 'Warm White',
      buyDate: '2026-10-02',
      transactionType: 'challan',
      challanNo: 'CH-B1',
      idempotencyKey: `key-b-${ts}`
    }, token);
    assert(addB.status === 200 && addB.body.data.quantity === 60, 'Added 50 Set from Dealer B -> aggregated to 60 Set');

    // Scenario 3: Add same product from Dealer C (20 Set @ 105)
    const addC = await request(port, '/api/stocks', 'POST', {
      productId,
      quantity: 20,
      unit: 'set',
      price: 105,
      dealerName: 'Dealer C',
      buyDate: '2026-10-03',
      transactionType: 'cash',
      idempotencyKey: `key-c-${ts}`
    }, token);
    assert(addC.status === 200 && addC.body.data.quantity === 80, 'Added 20 Set from Dealer C -> aggregated to 80 Set');

    // Scenario 6: Accidental duplicate submissions with same idempotencyKey (concurrent + sequential)
    const idemKey = `key-dup-${ts}`;
    const [r1, r2] = await Promise.all([
      request(port, '/api/stocks', 'POST', { productId, quantity: 5, unit: 'set', dealerName: 'Dealer D', idempotencyKey: idemKey }, token),
      request(port, '/api/stocks', 'POST', { productId, quantity: 5, unit: 'set', dealerName: 'Dealer D', idempotencyKey: idemKey }, token)
    ]);
    const r3 = await request(port, '/api/stocks', 'POST', { productId, quantity: 5, unit: 'set', dealerName: 'Dealer D', idempotencyKey: idemKey }, token);
    assert(r1.status === 200 || r2.status === 200, 'At least one concurrent request succeeded');
    assert(r3.status === 200 && r3.body.data.duplicate === true, 'Sequential retry with same idempotencyKey ignored as duplicate');

    // Check stocks list -> only 1 entry, total 85 Set
    const listRes = await request(port, '/api/stocks', 'GET', null, token);
    assert(listRes.status === 200 && listRes.body.data.length === 1, 'Stock Catalog has exactly ONE entry for the product');
    assert(listRes.body.data[0].quantity === 85, `Total available stock is 85 Set (got ${listRes.body.data[0].quantity})`);
    const stockId = listRes.body.data[0].stockId;

    // Scenario 7: Sell 15 Set
    const sellRes = await request(port, `/api/stocks/${stockId}/sell`, 'POST', {
      quantity: 15,
      price: 150,
      notes: 'Customer order'
    }, token);
    assert(sellRes.status === 200 && sellRes.body.data.quantity === 70, 'Sold 15 Set -> remaining available stock is 70 Set');

    // Scenario 8 & 9: Verify dealer-wise purchase history and consistency
    const histRes = await request(port, `/api/stocks/${stockId}/purchases`, 'GET', null, token);
    assert(histRes.status === 200 && histRes.body.data.purchases.length === 4, `Purchase history retains all 4 separate dealer purchases (got ${histRes.body.data.purchases.length})`);
    const dealers = histRes.body.data.purchases.map(p => p.dealerName);
    assert(
      dealers.includes('Dealer A') && dealers.includes('Dealer B') && dealers.includes('Dealer C') && dealers.includes('Dealer D'),
      'All dealer names preserved in purchase history'
    );
    const dealerBRec = histRes.body.data.purchases.find(p => p.dealerName === 'Dealer B');
    assert(dealerBRec && dealerBRec.quantity === 50 && dealerBRec.price === 95 && dealerBRec.challanNo === 'CH-B1', 'Dealer B purchase retains quantity, price, and challanNo');
    assert(histRes.body.data.summary.availableQty === 70 && histRes.body.data.summary.totalPurchasedQty === 85, 'Purchase history summary shows 85 purchased and 70 available');

    console.log(`\nSummary: ${passed} PASSED, ${failed} FAILED`);
    process.exitCode = failed > 0 ? 1 : 0;
  } finally {
    server.close();
  }
}

run().catch(err => {
  console.error(err);
  process.exit(1);
});
