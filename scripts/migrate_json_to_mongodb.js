const fs = require('fs');
const path = require('path');
const dns = require('dns');
const mongoose = require('mongoose');
if (process.env.NODE_ENV !== 'production') {
  dns.setServers(['8.8.8.8', '1.1.1.1']);
}
const dotenv = require('dotenv');
const localEnvPath = path.join(__dirname, '../.env.local');
if (fs.existsSync(localEnvPath)) {
  dotenv.config({ path: localEnvPath });
}
dotenv.config();

const Shop = require('../api/models/Shop');
const User = require('../api/models/User');
const Product = require('../api/models/Product');
const Stock = require('../api/models/Stock');
const Activity = require('../api/models/Activity');
const { consolidateLocalStore, consolidateMongoDB } = require('./consolidate_duplicates');

const LOCAL_DB_PATH = path.join(__dirname, '../data_fallback.json');

async function migrate() {
  const mongoUri = process.env.MONGODB_URI || process.env.DATABASE_URL || process.env.MONGODB_URI_MONGODB_URI;
  if (!mongoUri || mongoUri.includes('YOUR_MONGODB_URI')) {
    console.error('ERROR: MONGODB_URI is not configured in .env. Set MONGODB_URI before migrating.');
    process.exit(1);
  }

  if (!fs.existsSync(LOCAL_DB_PATH)) {
    console.log('No data_fallback.json found. Nothing to migrate.');
    return;
  }

  const raw = fs.readFileSync(LOCAL_DB_PATH, 'utf8');
  const store = JSON.parse(raw);

  // Consolidate any duplicate stock records before migrating
  const cons = consolidateLocalStore(store);
  console.log('Pre-migration consolidation:', cons);

  await mongoose.connect(mongoUri, { serverSelectionTimeoutMS: 8000, connectTimeoutMS: 8000 });
  console.log(`Connected to MongoDB: ${mongoose.connection.name}`);

  let shopsMigrated = 0;
  for (const s of store.shops || []) {
    const shopId = s.shopId || s.id;
    if (!shopId) continue;
    await Shop.updateOne(
      { shopId },
      {
        $setOnInsert: {
          shopId,
          name: s.name || 'My Shop',
          phone: s.phone || '',
          email: s.email || '',
          ownerUsername: s.ownerUsername || '',
          ownerEmail: s.ownerEmail || ''
        }
      },
      { upsert: true }
    );
    shopsMigrated++;
  }

  let usersMigrated = 0;
  for (const u of store.users || []) {
    const userId = u.userId || `user_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const filter = u.email ? { email: u.email.toLowerCase() } : { userId };
    await User.updateOne(
      filter,
      {
        $setOnInsert: {
          userId,
          name: u.name || u.username || 'User',
          email: u.email ? u.email.toLowerCase() : null,
          username: u.username || '',
          passwordHash: u.passwordHash,
          role: u.role || 'staff',
          shopId: u.shopId,
          status: u.status || 'active',
          phone: u.phone || ''
        }
      },
      { upsert: true }
    );
    usersMigrated++;
  }

  let productsMigrated = 0;
  for (const p of store.products || []) {
    const productId = p.productId || p.id;
    if (!productId || !p.shopId || !p.name) continue;
    await Product.updateOne(
      { shopId: p.shopId, name: p.name },
      {
        $setOnInsert: {
          productId,
          shopId: p.shopId,
          name: p.name,
          sku: p.sku || '',
          category: p.category || 'General',
          createdBy: p.createdBy || 'system'
        }
      },
      { upsert: true }
    );
    productsMigrated++;
  }

  let stocksMigrated = 0;
  for (const st of store.stocks || []) {
    const stockId = st.stockId || st.id;
    if (!stockId || !st.shopId || !st.name) continue;
    const filter = st.productId ? { shopId: st.shopId, productId: st.productId } : { stockId };
    await Stock.updateOne(
      filter,
      {
        $setOnInsert: {
          stockId,
          shopId: st.shopId,
          productId: st.productId || '',
          name: st.name,
          category: st.category || 'General',
          colour: st.colour || 'N/A',
          customColour: st.customColour || '',
          quantity: Number(st.quantity) || 0,
          unit: (st.unit || 'piece').toLowerCase(),
          price: st.price ?? null,
          brandName: st.brandName || '',
          dealerName: st.dealerName || '',
          buyDate: st.buyDate ? new Date(st.buyDate) : null,
          transactionType: (st.transactionType || '').toLowerCase(),
          billNo: st.billNo || '',
          challanNo: st.challanNo || '',
          location: st.location || 'Shop',
          ragNumber: st.ragNumber || '',
          minStock: Number(st.minStock) || 5,
          lowStockAlertEnabled: Boolean(st.lowStockAlertEnabled),
          lowStockThreshold: Number(st.lowStockThreshold ?? st.minStock ?? 5),
          createdBy: st.createdBy || 'system'
        }
      },
      { upsert: true }
    );
    stocksMigrated++;
  }

  let activitiesMigrated = 0;
  for (const a of store.activities || []) {
    const activityId = a.activityId || a.id;
    if (!activityId || !a.shopId || !a.itemName) continue;
    await Activity.updateOne(
      { activityId },
      {
        $setOnInsert: {
          activityId,
          shopId: a.shopId,
          type: a.type || 'add',
          productId: a.productId || '',
          itemId: a.itemId || '',
          itemName: a.itemName,
          category: a.category || '',
          colour: a.colour || 'N/A',
          customColour: a.customColour || '',
          quantity: Number(a.quantity) || 0,
          unit: (a.unit || 'piece').toLowerCase(),
          price: a.price ?? null,
          brandName: a.brandName || '',
          dealerName: a.dealerName || '',
          ...(a.idempotencyKey ? { idempotencyKey: a.idempotencyKey } : {}),
          buyDate: a.buyDate ? new Date(a.buyDate) : null,
          saleDate: a.saleDate ? new Date(a.saleDate) : null,
          transactionType: a.transactionType || '',
          billNo: a.billNo || '',
          challanNo: a.challanNo || '',
          user: a.user || 'system',
          role: a.role || 'owner',
          timestamp: a.timestamp ? new Date(a.timestamp) : new Date(),
          notes: a.notes || '',
          location: a.location || 'Shop',
          ragNumber: a.ragNumber || ''
        }
      },
      { upsert: true }
    );
    activitiesMigrated++;
  }

  // Run MongoDB duplicate consolidation as a final safety check
  await consolidateMongoDB();

  const counts = {
    shops: await Shop.countDocuments(),
    users: await User.countDocuments(),
    products: await Product.countDocuments(),
    stocks: await Stock.countDocuments(),
    activities: await Activity.countDocuments()
  };

  console.log('Migration processed:', { shopsMigrated, usersMigrated, productsMigrated, stocksMigrated, activitiesMigrated });
  console.log('Verified MongoDB collection counts:', counts);

  if (process.argv.includes('--delete')) {
    fs.unlinkSync(LOCAL_DB_PATH);
    console.log('Removed obsolete data_fallback.json after successful migration.');
  } else {
    console.log('data_fallback.json retained. Re-run with --delete to remove it after verifying MongoDB.');
  }

  await mongoose.disconnect();
}

migrate().catch(err => {
  console.error('Migration failed:', err);
  process.exit(1);
});
