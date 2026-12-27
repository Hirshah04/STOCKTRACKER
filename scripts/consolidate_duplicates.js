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

const Stock = require('../api/models/Stock');
const Product = require('../api/models/Product');
const Activity = require('../api/models/Activity');

const LOCAL_DB_PATH = path.join(__dirname, '../data_fallback.json');

function getIdentityKey(stock, productsByShopAndName) {
  if (stock.productId && stock.productId.trim()) {
    return `${stock.shopId}::${stock.productId.trim()}`;
  }
  const cleanName = (stock.name || '').trim().toLowerCase();
  const matchedProd = productsByShopAndName.get(`${stock.shopId}::${cleanName}`);
  if (matchedProd) {
    return `${stock.shopId}::${matchedProd.productId}`;
  }
  return `${stock.shopId}::name:${cleanName}`;
}

/**
 * Consolidates duplicate stock records in the local JSON store in-place.
 * Preserves all Activity records and sums quantities across duplicates.
 */
function consolidateLocalStore(store) {
  if (!store) return { mergedGroups: 0, removedRecords: 0 };
  if (!Array.isArray(store.products)) store.products = [];
  if (!Array.isArray(store.stocks)) store.stocks = [];
  if (!Array.isArray(store.activities)) store.activities = [];

  const productsByShopAndName = new Map();
  store.products.forEach(p => {
    const pid = p.productId || p.id;
    if (pid && p.shopId && p.name) {
      productsByShopAndName.set(`${p.shopId}::${p.name.trim().toLowerCase()}`, {
        ...p,
        productId: pid
      });
    }
  });

  const groups = new Map();
  store.stocks.forEach(s => {
    const key = getIdentityKey(s, productsByShopAndName);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(s);
  });

  let mergedGroups = 0;
  let removedRecords = 0;
  const consolidatedStocks = [];

  for (const [, group] of groups.entries()) {
    if (group.length === 1) {
      const single = group[0];
      if (!single.productId) {
        const matched = productsByShopAndName.get(`${single.shopId}::${(single.name || '').trim().toLowerCase()}`);
        if (matched) single.productId = matched.productId;
      }
      consolidatedStocks.push(single);
      continue;
    }

    mergedGroups++;
    // Sort oldest first so we keep the original stockId as primary
    group.sort((a, b) => new Date(a.createdAt || 0) - new Date(b.createdAt || 0));
    const primary = { ...group[0] };

    if (!primary.productId) {
      const withPid = group.find(g => g.productId && g.productId.trim());
      if (withPid) {
        primary.productId = withPid.productId;
      } else {
        const matched = productsByShopAndName.get(`${primary.shopId}::${(primary.name || '').trim().toLowerCase()}`);
        if (matched) primary.productId = matched.productId;
      }
    }

    let totalQty = 0;
    const mergedStockIds = new Set();

    group.forEach(rec => {
      totalQty += Number(rec.quantity) || 0;
      const sid = rec.stockId || rec.id;
      if (sid) mergedStockIds.add(sid);

      // Prefer non-empty latest metadata without overwriting with blanks
      if (rec.price !== null && rec.price !== undefined) primary.price = rec.price;
      if (rec.brandName) primary.brandName = rec.brandName;
      if (rec.dealerName) primary.dealerName = rec.dealerName;
      if (rec.location) primary.location = rec.location;
      if (rec.ragNumber) primary.ragNumber = rec.ragNumber;
      if (rec.colour && rec.colour !== 'N/A') primary.colour = rec.colour;
      if (rec.lowStockAlertEnabled) {
        primary.lowStockAlertEnabled = true;
        if (rec.lowStockThreshold !== undefined) primary.lowStockThreshold = rec.lowStockThreshold;
      }
      if (rec.updatedAt && (!primary.updatedAt || new Date(rec.updatedAt) > new Date(primary.updatedAt))) {
        primary.updatedAt = rec.updatedAt;
      }
    });

    primary.quantity = totalQty;
    const primaryId = primary.stockId || primary.id;

    // Preserve all Activity records and ensure they link to productId and primary stockId
    store.activities.forEach(act => {
      if (act.shopId === primary.shopId && mergedStockIds.has(act.itemId)) {
        if (!act.productId && primary.productId) act.productId = primary.productId;
        act.itemId = primaryId;
      }
    });

    removedRecords += group.length - 1;
    consolidatedStocks.push(primary);
  }

  store.stocks = consolidatedStocks;
  return { mergedGroups, removedRecords };
}

/**
 * Consolidates duplicate stock records in MongoDB safely.
 */
async function consolidateMongoDB() {
  if (mongoose.connection.readyState !== 1) return { mergedGroups: 0, removedRecords: 0 };

  const products = await Product.find({}).lean();
  const productsByShopAndName = new Map();
  products.forEach(p => {
    if (p.shopId && p.name) {
      productsByShopAndName.set(`${p.shopId}::${p.name.trim().toLowerCase()}`, p);
    }
  });

  const stocks = await Stock.find({}).sort({ createdAt: 1 }).lean();
  const groups = new Map();
  stocks.forEach(s => {
    const key = getIdentityKey(s, productsByShopAndName);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(s);
  });

  let mergedGroups = 0;
  let removedRecords = 0;

  for (const [, group] of groups.entries()) {
    if (group.length <= 1) continue;

    mergedGroups++;
    const primary = group[0];
    let resolvedProductId = primary.productId;
    if (!resolvedProductId) {
      const withPid = group.find(g => g.productId && g.productId.trim());
      if (withPid) resolvedProductId = withPid.productId;
      else {
        const matched = productsByShopAndName.get(`${primary.shopId}::${(primary.name || '').trim().toLowerCase()}`);
        if (matched) resolvedProductId = matched.productId;
      }
    }

    let totalQty = 0;
    const updateFields = {};
    const duplicateObjectIds = [];
    const duplicateStockIds = [];

    group.forEach((rec, idx) => {
      totalQty += Number(rec.quantity) || 0;
      if (rec.price !== null && rec.price !== undefined) updateFields.price = rec.price;
      if (rec.brandName) updateFields.brandName = rec.brandName;
      if (rec.dealerName) updateFields.dealerName = rec.dealerName;
      if (rec.location) updateFields.location = rec.location;
      if (rec.ragNumber) updateFields.ragNumber = rec.ragNumber;
      if (rec.colour && rec.colour !== 'N/A') updateFields.colour = rec.colour;
      if (rec.lowStockAlertEnabled) {
        updateFields.lowStockAlertEnabled = true;
        if (rec.lowStockThreshold !== undefined) updateFields.lowStockThreshold = rec.lowStockThreshold;
      }
      if (idx > 0) {
        duplicateObjectIds.push(rec._id);
        duplicateStockIds.push(rec.stockId);
      }
    });

    updateFields.quantity = totalQty;
    if (resolvedProductId) updateFields.productId = resolvedProductId;

    // Update activities pointing to duplicate stockIds so none are orphaned
    if (duplicateStockIds.length > 0) {
      await Activity.updateMany(
        { shopId: primary.shopId, itemId: { $in: duplicateStockIds } },
        {
          $set: {
            itemId: primary.stockId,
            ...(resolvedProductId ? { productId: resolvedProductId } : {})
          }
        }
      );
    }

    await Stock.updateOne({ _id: primary._id }, { $set: updateFields });
    await Stock.deleteMany({ _id: { $in: duplicateObjectIds } });
    removedRecords += duplicateObjectIds.length;
  }

  return { mergedGroups, removedRecords };
}

if (require.main === module) {
  (async () => {
    if (fs.existsSync(LOCAL_DB_PATH)) {
      const store = JSON.parse(fs.readFileSync(LOCAL_DB_PATH, 'utf8'));
      const res = consolidateLocalStore(store);
      fs.writeFileSync(LOCAL_DB_PATH, JSON.stringify(store, null, 2), 'utf8');
      console.log('Local store consolidation:', res);
    }

    const mongoUri = process.env.MONGODB_URI || process.env.DATABASE_URL || process.env.MONGODB_URI_MONGODB_URI;
    if (mongoUri && !mongoUri.includes('YOUR_MONGODB_URI')) {
      try {
        await mongoose.connect(mongoUri, { serverSelectionTimeoutMS: 5000 });
        const res = await consolidateMongoDB();
        console.log('MongoDB consolidation:', res);
        await mongoose.disconnect();
      } catch (err) {
        console.error('MongoDB consolidation skipped:', err.message);
      }
    }
  })();
}

module.exports = { consolidateLocalStore, consolidateMongoDB };
