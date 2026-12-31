const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const { rateLimit } = require('express-rate-limit');
const cookieParser = require('cookie-parser');
const mongoose = require('mongoose');
const fs = require('fs');
const path = require('path');
const dns = require('dns');
const crypto = require('crypto');

if (process.env.NODE_ENV !== 'production') {
  dns.setServers(['8.8.8.8', '1.1.1.1']);
}
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const dotenv = require('dotenv');
const localEnvPath = path.join(__dirname, '../.env.local');
if (fs.existsSync(localEnvPath)) {
  dotenv.config({ path: localEnvPath });
}
dotenv.config();

const { sendOtpEmail } = require('./emailService');

// Models
const Stock = require('./models/Stock');
const Activity = require('./models/Activity');
const Shop = require('./models/Shop');
const User = require('./models/User');
const Product = require('./models/Product');
const ChatHistory = require('./models/ChatHistory');
const { handleChatQuery } = require('./services/aiAssistantService');
const analyticsService = require('./services/analyticsService');
const forecastService = require('./services/forecastService');

// Note: req.body and req.query are sanitized by sanitizeObject() below;
// do not enable global mongoose sanitizeFilter because it wraps internal $in/$gte/$lte/$regex operators in $eq.

const app = express();
app.set('trust proxy', 1);

app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'"],
      styleSrc: ["'self'", "'unsafe-inline'", "https://fonts.googleapis.com"],
      fontSrc: ["'self'", "https://fonts.gstatic.com", "data:"],
      imgSrc: ["'self'", "data:", "blob:"],
      connectSrc: ["'self'"],
      frameAncestors: ["'none'"]
    }
  }
}));

const allowedOrigins = (process.env.ALLOWED_ORIGINS || '')
  .split(',')
  .map(s => s.trim())
  .filter(Boolean);

app.use(cors((req, callback) => {
  const origin = req.headers.origin;
  if (!origin) {
    return callback(null, { origin: true, credentials: true });
  }

  // Always allow same-origin requests (browsers send Origin on same-origin POSTs in production)
  const host = req.headers['x-forwarded-host'] || req.headers.host;
  let isSameHost = false;
  if (host) {
    try {
      isSameHost = new URL(origin).host.toLowerCase() === String(host).toLowerCase();
    } catch {
      isSameHost = false;
    }
  }

  const isLocal = /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(origin);
  const isExplicitlyAllowed = allowedOrigins.includes(origin);

  if (isSameHost || isExplicitlyAllowed || (allowedOrigins.length === 0 && isLocal)) {
    return callback(null, { origin: true, credentials: true });
  }

  // Disallow without throwing an Error (prevents Express HTTP 500 on rejected CORS origins)
  return callback(null, { origin: false });
}));

app.use(cookieParser());
app.use(express.json({ limit: '10mb' }));

// Global input sanitization against NoSQL $-operators and prototype pollution
function sanitizeObject(obj) {
  if (!obj || typeof obj !== 'object') return obj;
  if (Array.isArray(obj)) return obj.map(sanitizeObject);
  const clean = {};
  for (const [k, v] of Object.entries(obj)) {
    if (k.startsWith('$') || k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
    clean[k] = sanitizeObject(v);
  }
  return clean;
}

app.use((req, res, next) => {
  if (req.body && typeof req.body === 'object') req.body = sanitizeObject(req.body);
  if (req.query && typeof req.query === 'object') req.query = sanitizeObject(req.query);
  next();
});

// Serve only built production assets (never expose project root)
const distPath = path.join(__dirname, '../dist');
if (fs.existsSync(distPath)) {
  app.use(express.static(distPath));
}

// Database connection (MongoDB Only - No JSON File Storage)
const JWT_SECRET = process.env.JWT_SECRET;
console.log('[Stage] ENV_VALIDATION_COMPLETED', {
  hasMongoUri: Boolean(process.env.MONGODB_URI || process.env.DATABASE_URL || process.env.MONGODB_URI_MONGODB_URI),
  hasJwtSecret: Boolean(JWT_SECRET),
  nodeEnv: process.env.NODE_ENV || 'development'
});
function getJwtSecret() {
  const secret = process.env.JWT_SECRET || JWT_SECRET;
  if (!secret) {
    throw new Error('JWT_SECRET environment variable is not configured.');
  }
  return secret;
}
function getJwtSecretSafe() {
  return process.env.JWT_SECRET || JWT_SECRET || null;
}

let isMongoConnected = false;
let lastMongoError = null;

if (!global._mongoListenersAttached) {
  mongoose.connection.on('connected', () => {
    isMongoConnected = true;
    lastMongoError = null;
  });
  mongoose.connection.on('disconnected', () => {
    isMongoConnected = false;
    global._mongoConnectPromise = null;
  });
  mongoose.connection.on('error', (err) => {
    isMongoConnected = false;
    lastMongoError = err?.message || 'MongoDB connection error';
    global._mongoConnectPromise = null;
  });
  global._mongoListenersAttached = true;
}

async function connectDB() {
  if (mongoose.connection.readyState === 1) {
    isMongoConnected = true;
    lastMongoError = null;
    return true;
  }

  const mongoUri = process.env.MONGODB_URI || process.env.DATABASE_URL || process.env.MONGODB_URI_MONGODB_URI;

  if (!mongoUri || mongoUri.includes('YOUR_MONGODB_URI')) {
    lastMongoError = "MONGODB_URI environment variable is not set";
    isMongoConnected = false;
    return false;
  }

  try {
    console.log('[Stage] DATABASE_CONNECTION_STARTED');
    // Reset stale resolved/rejected promise if Mongoose is no longer connected or connecting
    if (mongoose.connection.readyState !== 2) {
      global._mongoConnectPromise = null;
    }
    if (!global._mongoConnectPromise) {
      global._mongoConnectPromise = mongoose.connect(mongoUri, {
        serverSelectionTimeoutMS: 5000,
        connectTimeoutMS: 5000,
        maxPoolSize: 10
      });
    }
    await global._mongoConnectPromise;
    isMongoConnected = mongoose.connection.readyState === 1;
    lastMongoError = null;
    if (isMongoConnected) console.log('[Stage] DATABASE_CONNECTED');
    return isMongoConnected;
  } catch (e) {
    global._mongoConnectPromise = null;
    lastMongoError = e.message;
    console.error('[DB] MongoDB connection failed:', e.message);
    isMongoConnected = false;
    return false;
  }
}

// Middleware to ensure DB attempt before handling requests
app.use(async (req, res, next) => {
  if (req.path.startsWith('/api')) {
    console.log('[Stage] API_STARTED', { method: req.method, path: req.path });
  }
  await connectDB();
  next();
});

// Helper response formatting (never leak internal DB errors)
function apiSuccess(res, data, message = "") {
  return res.json({
    success: true,
    data,
    message,
    dbMode: isMongoConnected ? "mongodb" : "disconnected"
  });
}

function apiError(res, message = "An error occurred", code = 400) {
  return res.status(code).json({
    success: false,
    message,
    dbMode: isMongoConnected ? "mongodb" : "disconnected"
  });
}

function logServerError(req, stage, err) {
  console.error('[API:Error]', {
    endpoint: `${req?.method || 'UNKNOWN'} ${req?.originalUrl || req?.url || ''}`,
    stage,
    errorName: err?.name || 'Error',
    message: err?.message || String(err),
    dbConnected: isMongoConnected,
    readyState: mongoose.connection.readyState,
    stack: err?.stack
  });
}

function isDbUnavailableError(err) {
  if (mongoose.connection.readyState !== 1) return true;
  const dbErrNames = new Set([
    'MongoNetworkError',
    'MongoServerSelectionError',
    'MongooseServerSelectionError',
    'MongoNotConnectedError',
    'MongoTopologyClosedError'
  ]);
  if (err?.name && dbErrNames.has(err.name)) return true;
  return /buffering timed out|ECONNREFUSED|ENOTFOUND|ETIMEDOUT|topology was destroyed|Client must be connected/i.test(err?.message || '');
}

function handleRouteError(req, res, stage, err, fallbackMessage = "Request failed due to a server error. Please try again later.") {
  logServerError(req, stage, err);
  if (isDbUnavailableError(err)) {
    return apiError(res, "Service temporarily unavailable: database connection error. Please try again.", 503);
  }
  if (err?.name === 'ValidationError' || err?.name === 'CastError') {
    return apiError(res, "Invalid request data.", 400);
  }
  if (err?.code === 11000) {
    return apiError(res, "A record with these details already exists.", 409);
  }
  return apiError(res, fallbackMessage, 500);
}

const AUTH_COOKIE_NAME = 'stocktaker_auth';

function setAuthCookie(res, token) {
  res.cookie(AUTH_COOKIE_NAME, token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'strict',
    path: '/',
    maxAge: 7 * 24 * 60 * 60 * 1000
  });
}

function clearAuthCookie(res) {
  res.clearCookie(AUTH_COOKIE_NAME, {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'strict',
    path: '/'
  });
}

const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 20,
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, message: 'Too many authentication attempts. Please try again later.' }
});

const otpLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 10,
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, message: 'Too many OTP requests or attempts. Please try again later.' }
});

function requireMongoDB(req, res, next) {
  if (req.path === '/status') return next();
  if (!isMongoConnected) {
    return apiError(
      res,
      "Service temporarily unavailable: database is not connected.",
      503
    );
  }
  next();
}

// CSRF defense for cookie-authenticated state-changing requests
function csrfProtection(req, res, next) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  const hasCookieAuth = Boolean(req.cookies && req.cookies[AUTH_COOKIE_NAME]);
  const hasBearer = Boolean(req.headers['authorization']);
  if (hasCookieAuth && !hasBearer && req.headers['x-requested-with'] !== 'Stocktracker') {
    return apiError(res, "CSRF validation failed: missing X-Requested-With header.", 403);
  }
  next();
}

const aiLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 30,
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, message: 'Too many AI assistant requests. Please wait a few minutes.' }
});

app.use('/api/auth/login', authLimiter);
app.use('/api/auth/register', authLimiter);
app.use('/api/auth/forgot-password', otpLimiter);
app.use('/api/ai', aiLimiter);
app.use('/api', requireMongoDB);
app.use('/api', csrfProtection);

// ================= AUTHENTICATION & AUTHORIZATION MIDDLEWARE =================
function normalizeEmail(email) {
  return (email || '').trim().toLowerCase();
}

function isValidEmail(email) {
  if (!email || typeof email !== 'string') return false;
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim());
}

async function authenticateToken(req, res, next) {
  const authHeader = req.headers['authorization'];
  const bearerToken = authHeader && authHeader.split(' ')[1];
  const cookieToken = req.cookies && req.cookies[AUTH_COOKIE_NAME];
  const token = cookieToken || bearerToken;

  if (!token) {
    return apiError(res, "Access denied. Authentication token required.", 401);
  }

  let secret;
  try {
    secret = getJwtSecret();
  } catch (err) {
    logServerError(req, 'AUTH_JWT_SECRET', err);
    return apiError(res, "Authentication service configuration is temporarily unavailable.", 503);
  }

  let decoded;
  try {
    decoded = jwt.verify(token, secret);
  } catch (err) {
    const msg = err?.name === 'TokenExpiredError'
      ? "Session expired. Please sign in again."
      : "Invalid or expired token.";
    return apiError(res, msg, 401);
  }

  const orConditions = [];
  if (decoded?.userId) orConditions.push({ userId: decoded.userId });
  if (decoded?.email) orConditions.push({ email: decoded.email });
  if (decoded?.username || decoded?.email) {
    orConditions.push({ username: decoded.username || decoded.email });
  }

  if (orConditions.length === 0) {
    return apiError(res, "Invalid or expired token.", 401);
  }

  try {
    const user = await User.findOne({ $or: orConditions });

    if (!user) {
      return apiError(res, "User account no longer exists.", 401);
    }

    if (user.status === 'disabled') {
      return apiError(res, "Your account has been disabled. Please contact the shop owner.", 403);
    }

    // Single active session validation:
    // If the session ID in token does not match activeSessionId on user record,
    // it means a newer login occurred on another device or the password was reset.
    if (decoded.sessionId && user.activeSessionId && decoded.sessionId !== user.activeSessionId) {
      return res.status(401).json({
        success: false,
        code: "SESSION_REVOKED",
        message: "Your account was logged in on another device. Please sign in again."
      });
    }

    req.user = {
      userId: user.userId || String(user._id),
      name: user.name || user.username || "User",
      email: user.email,
      username: user.username || user.name || (user.email ? user.email.split('@')[0] : "user"),
      role: user.role,
      shopId: user.shopId,
      sessionId: decoded.sessionId
    };

    next();
  } catch (dbErr) {
    return handleRouteError(req, res, 'AUTH_USER_LOOKUP', dbErr, "Authentication check failed due to a server error.");
  }
}

function requireRole(...allowedRoles) {
  return (req, res, next) => {
    if (!req.user || !allowedRoles.includes(req.user.role)) {
      return apiError(res, "Forbidden: Your account role is not authorized to perform this action.", 403);
    }
    next();
  };
}

// Helper to sanitize user object (strip password and sensitive reset tokens)
function sanitizeUser(userDoc) {
  const u = userDoc.toObject ? userDoc.toObject() : { ...userDoc };
  delete u.password;
  delete u.otpHash;
  delete u.otpExpires;
  delete u.otpAttempts;
  delete u.otpLastSentAt;
  delete u.resetTokenHash;
  delete u.resetTokenExpires;
  delete u.__v;
  return u;
}

// Helper to hash passwords securely
function hashPassword(plainPassword) {
  return bcrypt.hashSync(plainPassword, 10);
}

function comparePassword(plainPassword, storedHash) {
  if (!storedHash || typeof storedHash !== 'string') return false;
  if (storedHash.startsWith('$2a$') || storedHash.startsWith('$2b$') || storedHash.startsWith('$2y$')) {
    return bcrypt.compareSync(plainPassword, storedHash);
  }
  return false;
}

// Allowed units enum validation
const ALLOWED_UNITS = ["kg", "litre", "piece", "meter", "set"];
const ALLOWED_TRANSACTION_TYPES = ["bill", "challan", "cash", ""];

function isFutureDate(dateInput) {
  if (!dateInput) return false;
  const inputDate = new Date(dateInput);
  if (isNaN(inputDate.getTime())) return false;
  const now = new Date();
  const todayEnd = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 59, 999);
  return inputDate > todayEnd;
}

// ================= ROUTES =================

// 1. System Health / Status (separates app health from DB readiness; never exposes secrets/stack traces)
app.get('/api/status', (req, res) => {
  apiSuccess(res, {
    status: isMongoConnected ? "healthy" : "degraded",
    app: "online",
    database: isMongoConnected ? "connected" : "unavailable",
    dbConnected: isMongoConnected,
    jwtConfigured: Boolean(getJwtSecretSafe()),
    timestamp: new Date().toISOString()
  });
});

// 2. Auth Routes

// POST /api/auth/login - Email ID & Password login with single active session enforcement
app.post('/api/auth/login', authLimiter, async (req, res) => {
  let stage = 'validate_input';
  try {
    const { email, username, password } = req.body || {};
    const loginIdentifier = normalizeEmail(email || username);

    if (!loginIdentifier || !password || typeof password !== 'string') {
      return apiError(res, "Email address and password are required", 400);
    }

    let user = null;
    let shop = null;

    stage = 'user_lookup';
    console.log('[Stage] USER_LOOKUP_STARTED');
    user = await User.findOne({
      $or: [
        { email: loginIdentifier },
        { username: loginIdentifier }
      ]
    });

    stage = 'password_verify';
    console.log('[Stage] PASSWORD_VERIFICATION_STARTED');
    if (user && comparePassword(password, user.password)) {
      shop = await Shop.findOne({ shopId: user.shopId });
    } else {
      user = null;
    }

    if (!user) {
      // Clear generic message without exposing whether account exists
      return apiError(res, "Invalid email or password", 401);
    }

    if (user.status === 'disabled') {
      return apiError(res, "Your account has been disabled. Please contact the shop owner.", 403);
    }

    // Generate new active session ID to enforce single active session per account
    stage = 'session_update';
    const newSessionId = crypto.randomUUID();
    user.activeSessionId = newSessionId;

    await User.updateOne(
      { _id: user._id },
      { $set: { activeSessionId: newSessionId } }
    );

    // Generate JWT Token with session info
    stage = 'jwt_sign';
    const tokenPayload = {
      userId: user.userId || String(user._id),
      email: user.email,
      name: user.name || user.username || "User",
      role: user.role,
      shopId: user.shopId,
      sessionId: newSessionId
    };

    const token = jwt.sign(tokenPayload, getJwtSecret(), { expiresIn: '7d' });
    console.log('[Stage] JWT_GENERATION_COMPLETED');
    stage = 'set_cookie';
    setAuthCookie(res, token);

    return apiSuccess(res, {
      user: {
        userId: user.userId || String(user._id),
        name: user.name || user.username || "User",
        email: user.email || null,
        username: user.username,
        role: user.role,
        shopId: user.shopId,
        needsEmailSetup: !user.email
      },
      shop: shop ? { id: shop.shopId || shop.id, name: shop.name, phone: shop.phone, email: shop.email } : null
    }, "Login successful");
  } catch (e) {
    return handleRouteError(req, res, `auth:login:${stage}`, e, "Authentication failed due to a server error. Please try again.");
  }
});

// POST /api/auth/logout - Clear activeSessionId (when token valid) and always clear auth cookie
app.post('/api/auth/logout', async (req, res) => {
  try {
    const authHeader = req.headers['authorization'];
    const bearerToken = authHeader && authHeader.split(' ')[1];
    const cookieToken = req.cookies && req.cookies[AUTH_COOKIE_NAME];
    const token = cookieToken || bearerToken;
    const secret = getJwtSecretSafe();

    if (token && secret) {
      try {
        const decoded = jwt.verify(token, secret);
        const orConditions = [];
        if (decoded?.userId) orConditions.push({ userId: decoded.userId });
        if (decoded?.email) orConditions.push({ email: decoded.email });
        if (decoded?.username) orConditions.push({ username: decoded.username });
        if (orConditions.length > 0) {
          await User.updateOne(
            {
              $or: orConditions,
              ...(decoded.sessionId ? { activeSessionId: decoded.sessionId } : {})
            },
            { $set: { activeSessionId: null } }
          );
        }
      } catch {
        // Ignore expired/invalid token during logout; still clear cookie below
      }
    }

    clearAuthCookie(res);
    return apiSuccess(res, null, "Logged out successfully");
  } catch (e) {
    clearAuthCookie(res);
    return handleRouteError(req, res, 'auth:logout', e, "Logged out with warnings.");
  }
});

// POST /api/auth/setup-email - Safe profile-update flow to collect missing email address for existing accounts
app.post('/api/auth/setup-email', authenticateToken, async (req, res) => {
  try {
    const { email } = req.body;
    const cleanEmail = normalizeEmail(email);

    if (!cleanEmail || !isValidEmail(cleanEmail)) {
      return apiError(res, "Please provide a valid email address", 400);
    }

    // Check if email is already taken by another account
    const existing = await User.findOne({
      email: cleanEmail,
      userId: { $ne: req.user.userId }
    });
    if (existing) {
      return apiError(res, "This email address is already registered to another account", 400);
    }

    try {
      await User.updateOne(
        { $or: [{ userId: req.user.userId }, { _id: req.user.userId }] },
        { $set: { email: cleanEmail } }
      );
    } catch (err) {
      if (err.code === 11000) {
        return apiError(res, "This email address is already registered to another account", 400);
      }
      throw err;
    }

    // Generate updated token with the new email
    const tokenPayload = {
      userId: req.user.userId,
      email: cleanEmail,
      name: req.user.name,
      username: req.user.username,
      role: req.user.role,
      shopId: req.user.shopId,
      sessionId: req.user.sessionId
    };
    const token = jwt.sign(tokenPayload, getJwtSecret(), { expiresIn: '7d' });
    setAuthCookie(res, token);

    return apiSuccess(res, {
      user: {
        userId: req.user.userId,
        name: req.user.name,
        email: cleanEmail,
        username: req.user.username,
        role: req.user.role,
        shopId: req.user.shopId,
        needsEmailSetup: false
      }
    }, "Email address registered successfully");
  } catch (e) {
    return handleRouteError(req, res, 'ROUTE_HANDLER', e);
  }
});

// POST /api/auth/register - Register Shop & Owner Account with Unique Email
app.post('/api/auth/register', authLimiter, async (req, res) => {
  try {
    const { shopName, phone, email, ownerName, ownerUsername, ownerPassword } = req.body;

    const rawEmail = email || '';
    const cleanEmail = normalizeEmail(rawEmail);
    const password = ownerPassword;
    const name = (ownerName || ownerUsername || '').trim();

    if (!shopName || !cleanEmail || !password) {
      return apiError(res, "Shop name, email address, and password are required", 400);
    }

    if (!isValidEmail(cleanEmail)) {
      return apiError(res, "Please provide a valid email address", 400);
    }

    if (password.length < 8) {
      return apiError(res, "Password must be at least 8 characters long", 400);
    }

    const shopId = "shop_" + Date.now();
    const userId = "user_" + Date.now();
    const hashedPassword = hashPassword(password);
    const sessionId = crypto.randomUUID();

    const existingUser = await User.findOne({ email: cleanEmail });
    if (existingUser) {
      return apiError(res, "An account with this email address is already registered", 400);
    }

    const shop = await Shop.create({
      shopId,
      name: shopName.trim(),
      phone: phone ? phone.trim() : "",
      email: cleanEmail,
      ownerEmail: cleanEmail,
      ownerUsername: cleanEmail.split('@')[0]
    });

    let user;
    try {
      user = await User.create({
        userId,
        name: name || "Shop Owner",
        email: cleanEmail,
        username: cleanEmail.split('@')[0],
        phone: phone ? phone.trim() : "",
        password: hashedPassword,
        role: "owner",
        shopId,
        status: "active",
        activeSessionId: sessionId
      });
    } catch (createErr) {
      if (createErr.code === 11000) {
        return apiError(res, "An account with this email address is already registered", 400);
      }
      throw createErr;
    }

    const token = jwt.sign({
      userId: user.userId,
      email: user.email,
      name: user.name,
      role: user.role,
      shopId: user.shopId,
      sessionId
    }, getJwtSecret(), { expiresIn: '7d' });
    setAuthCookie(res, token);

    return apiSuccess(res, {
      user: { userId: user.userId, name: user.name, email: user.email, role: user.role, shopId: user.shopId },
      shop: { id: shop.shopId, name: shop.name, phone: shop.phone, email: shop.email }
    }, "Shop & Owner account registered successfully");
  } catch (e) {
    return handleRouteError(req, res, 'ROUTE_HANDLER', e);
  }
});

// GET /api/auth/me - Authenticated user details & session check
app.get('/api/auth/me', authenticateToken, async (req, res) => {
  try {
    let shop = null;
    shop = await Shop.findOne({ shopId: req.user.shopId });

    return apiSuccess(res, {
      user: req.user,
      shop: shop ? { id: shop.shopId || shop.id, name: shop.name, phone: shop.phone, email: shop.email } : null
    });
  } catch (e) {
    return handleRouteError(req, res, 'ROUTE_HANDLER', e);
  }
});

// ================= PASSWORD RESET WITH EMAIL OTP =================

// Step 1: Send OTP to registered email
app.post('/api/auth/forgot-password/send-otp', otpLimiter, async (req, res) => {
  try {
    const { email } = req.body;
    const cleanEmail = normalizeEmail(email);

    if (!cleanEmail || !isValidEmail(cleanEmail)) {
      return apiError(res, "Please enter a valid email address", 400);
    }

    // Generic confirmation message for security to prevent account enumeration
    const genericConfirmation = "If an account exists for this email, an OTP will be sent.";

    let user = null;
    user = await User.findOne({ email: cleanEmail });

    if (!user) {
      return apiSuccess(res, null, genericConfirmation);
    }

    // Cooldown verification (60 seconds)
    const now = Date.now();
    if (user.otpLastSentAt && (now - new Date(user.otpLastSentAt).getTime() < 60000)) {
      const secondsRemaining = Math.ceil((60000 - (now - new Date(user.otpLastSentAt).getTime())) / 1000);
      return apiError(res, `Please wait ${secondsRemaining} seconds before requesting a new OTP.`, 429);
    }

    // Generate randomly generated, cryptographically secure 6-digit OTP
    const otp = crypto.randomInt(100000, 1000000).toString();
    const otpHash = bcrypt.hashSync(otp, 10);
    const otpExpires = new Date(now + 5 * 60 * 1000); // 5 minutes validity

    await User.updateOne(
      { _id: user._id },
      {
        $set: {
          otpHash,
          otpExpires,
          otpAttempts: 0,
          otpLastSentAt: new Date(now),
          resetTokenHash: null,
          resetTokenExpires: null
        }
      }
    );

    // Send email via emailService
    await sendOtpEmail(cleanEmail, otp, 5);

    return apiSuccess(res, null, genericConfirmation);
  } catch (e) {
    return handleRouteError(req, res, 'ROUTE_HANDLER', e);
  }
});

// Step 2: Verify OTP
app.post('/api/auth/forgot-password/verify-otp', otpLimiter, async (req, res) => {
  try {
    const { email, otp } = req.body;
    const cleanEmail = normalizeEmail(email);

    if (!cleanEmail || !otp) {
      return apiError(res, "Email address and 6-digit verification code are required", 400);
    }

    const cleanOtp = String(otp).trim();
    if (!/^\d{6}$/.test(cleanOtp)) {
      return apiError(res, "Verification code must be exactly 6 digits", 400);
    }

    let user = null;
    user = await User.findOne({ email: cleanEmail });

    if (!user || !user.otpHash) {
      return apiError(res, "Invalid or expired verification code", 400);
    }

    const now = Date.now();
    // Expire OTP after 5 minutes
    if (!user.otpExpires || now > new Date(user.otpExpires).getTime()) {
      return apiError(res, "Verification code has expired. Please request a new one.", 400);
    }

    // Limit incorrect attempts (max 5)
    if ((user.otpAttempts || 0) >= 5) {
      await User.updateOne({ _id: user._id }, { $set: { otpHash: null, otpExpires: null } });
      return apiError(res, "Too many incorrect attempts. Please request a new verification code.", 429);
    }

    // Verify OTP against hashed value
    const isMatch = bcrypt.compareSync(cleanOtp, user.otpHash);
    if (!isMatch) {
      const newAttempts = (user.otpAttempts || 0) + 1;
      await User.updateOne({ _id: user._id }, { $set: { otpAttempts: newAttempts } });
      const attemptsLeft = Math.max(0, 5 - newAttempts);
      return apiError(res, `Invalid verification code. ${attemptsLeft} attempt(s) remaining.`, 400);
    }

    // OTP verified: invalidate OTP immediately (single use) and issue reset authorization token
    const resetToken = crypto.randomBytes(32).toString('hex');
    const resetTokenHash = crypto.createHash('sha256').update(resetToken).digest('hex');
    const resetTokenExpires = new Date(now + 10 * 60 * 1000); // 10 minutes

    await User.updateOne(
      { _id: user._id },
      {
        $set: {
          otpHash: null,
          otpExpires: null,
          otpAttempts: 0,
          resetTokenHash,
          resetTokenExpires
        }
      }
    );

    return apiSuccess(res, { resetToken }, "Verification successful");
  } catch (e) {
    return handleRouteError(req, res, 'ROUTE_HANDLER', e);
  }
});

// Step 3: Reset Password with single-use authorization token
app.post('/api/auth/forgot-password/reset-password', otpLimiter, async (req, res) => {
  try {
    const { resetToken, newPassword, confirmPassword } = req.body;

    if (!resetToken) {
      return apiError(res, "Password reset authorization token is required", 400);
    }

    if (!newPassword || !confirmPassword) {
      return apiError(res, "New password and confirm password are required", 400);
    }

    if (newPassword !== confirmPassword) {
      return apiError(res, "Passwords do not match", 400);
    }

    if (newPassword.length < 8) {
      return apiError(res, "Password must be at least 8 characters long", 400);
    }

    const tokenHash = crypto.createHash('sha256').update(resetToken).digest('hex');
    const now = new Date();

    let user = null;
    user = await User.findOne({
      resetTokenHash: tokenHash,
      resetTokenExpires: { $gt: now }
    });

    if (!user) {
      return apiError(res, "Password reset session has expired or is invalid. Please restart the request.", 400);
    }

    const hashedPassword = hashPassword(newPassword);
    // Invalidate all active sessions for this account
    const newSessionId = crypto.randomUUID();

    await User.updateOne(
      { _id: user._id },
      {
        $set: {
          password: hashedPassword,
          resetTokenHash: null,
          resetTokenExpires: null,
          otpHash: null,
          otpExpires: null,
          activeSessionId: newSessionId
        }
      }
    );

    return apiSuccess(res, null, "Password reset successfully. Please log in with your new password.");
  } catch (e) {
    return handleRouteError(req, res, 'ROUTE_HANDLER', e);
  }
});

// 3. Shop Routes (Protected)
app.get('/api/shops/:id', authenticateToken, async (req, res) => {
  try {
    const { id } = req.params;
    if (req.user.shopId !== id) {
      return apiError(res, "Unauthorized access to another shop", 403);
    }

    const shop = await Shop.findOne({ shopId: id });
    if (!shop) return apiError(res, "Shop not found", 404);
    return apiSuccess(res, shop);
  } catch (e) {
    return handleRouteError(req, res, 'ROUTE_HANDLER', e);
  }
});

// Helper to build robust shop query matching shopId, id, or MongoDB _id
function getShopMongoQuery(shopId) {
  const query = {
    $or: [
      { shopId: shopId },
      { id: shopId }
    ]
  };
  if (mongoose.Types.ObjectId.isValid(shopId)) {
    query.$or.push({ _id: shopId });
  }
  return query;
}

// PUT /api/shops/:id - Update Shop Profile and persist changes to database
app.put('/api/shops/:id', authenticateToken, requireRole("owner"), async (req, res) => {
  try {
    const { id } = req.params;
    if (req.user.shopId !== id) {
      return apiError(res, "Unauthorized access to another shop", 403);
    }

    const { name, phone, email } = req.body;
    if (!name || !name.trim()) {
      return apiError(res, "Shop name is required", 400);
    }

    const cleanName = name.trim();
    const cleanPhone = phone !== undefined ? phone.trim() : "";
    const cleanEmail = email ? normalizeEmail(email) : "";

    const shop = await Shop.findOneAndUpdate(
      getShopMongoQuery(id),
      {
        $set: {
          name: cleanName,
          phone: cleanPhone,
          email: cleanEmail,
          ownerEmail: cleanEmail
        }
      },
      { new: true }
    );
    if (!shop) return apiError(res, "Shop not found in database", 404);

    // Keep Owner user record aligned in MongoDB User collection
    if (cleanEmail) {
      await User.updateMany(
        { shopId: id, role: "owner" },
        { $set: { email: cleanEmail, phone: cleanPhone } }
      );
    }

    return apiSuccess(res, {
      id: shop.shopId || shop.id || String(shop._id),
      shopId: shop.shopId || shop.id || String(shop._id),
      name: shop.name,
      phone: shop.phone,
      email: shop.email,
      ownerEmail: shop.ownerEmail
    }, "Shop profile updated successfully in database");
  } catch (e) {
    console.error('[API:Shop] Error updating shop:', e);
    return apiError(res, e.message, 500);
  }
});

// PUT /api/auth/profile - Update personal user account profile & optional password in database
app.put('/api/auth/profile', authenticateToken, async (req, res) => {
  try {
    const { name, email, phone, currentPassword, newPassword } = req.body;
    const userId = req.user.userId;

    const userQuery = {
      $or: [
        { userId: userId },
        { email: req.user.email }
      ]
    };
    if (mongoose.Types.ObjectId.isValid(userId)) {
      userQuery.$or.push({ _id: userId });
    }

    let userDoc = null;
    let store = null;

    userDoc = await User.findOne(userQuery);

    if (!userDoc) {
      return apiError(res, "User account not found in database", 404);
    }

    const cleanName = name ? name.trim() : (userDoc.name || userDoc.username);
    const cleanPhone = phone !== undefined ? phone.trim() : (userDoc.phone || "");
    let cleanEmail = userDoc.email;

    if (email && email.trim()) {
      cleanEmail = normalizeEmail(email);
      if (!isValidEmail(cleanEmail)) {
        return apiError(res, "Please provide a valid email address", 400);
      }

      // Check for email collision
      if (cleanEmail !== (userDoc.email || '').toLowerCase()) {
        const duplicate = await User.findOne({ email: cleanEmail, _id: { $ne: userDoc._id } });
        if (duplicate) {
          return apiError(res, "This email address is already in use by another account", 400);
        }
      }
    }

    let passwordHash = userDoc.password;
    if (newPassword && newPassword.trim()) {
      if (!currentPassword) {
        return apiError(res, "Current password is required to change password", 400);
      }
      if (!comparePassword(currentPassword, userDoc.password)) {
        return apiError(res, "Current password is incorrect", 400);
      }
      if (newPassword.trim().length < 8) {
        return apiError(res, "New password must be at least 8 characters long", 400);
      }
      passwordHash = hashPassword(newPassword.trim());
    }

    await User.updateOne(
      { _id: userDoc._id },
      {
        $set: {
          name: cleanName,
          email: cleanEmail,
          phone: cleanPhone,
          password: passwordHash
        }
      }
    );

    // If owner, keep shop owner details aligned
    if (userDoc.role === 'owner') {
      await Shop.updateOne(
        getShopMongoQuery(userDoc.shopId),
        { $set: { ownerEmail: cleanEmail, email: cleanEmail, phone: cleanPhone } }
      );
    }

    const sessionId = userDoc.activeSessionId || req.user.sessionId || crypto.randomUUID();
    const token = jwt.sign({
      userId: userDoc.userId || String(userDoc._id),
      email: cleanEmail,
      name: cleanName,
      role: userDoc.role,
      shopId: userDoc.shopId,
      sessionId
    }, getJwtSecret(), { expiresIn: '7d' });
    setAuthCookie(res, token);

    const safeUser = {
      userId: userDoc.userId || String(userDoc._id),
      id: userDoc.userId || String(userDoc._id),
      name: cleanName,
      email: cleanEmail,
      phone: cleanPhone,
      role: userDoc.role,
      shopId: userDoc.shopId
    };

    return apiSuccess(res, { user: safeUser }, "Account profile updated successfully in database");
  } catch (e) {
    console.error('[API:Profile] Error updating user profile:', e);
    return apiError(res, e.message, 500);
  }
});

// GET /api/auth/export-data - Export authenticated user's shop & account data (DPDP/GDPR portability)
app.get('/api/auth/export-data', authenticateToken, async (req, res) => {
  try {
    const { userId, shopId, role } = req.user;
    const userDoc = await User.findOne({ $or: [{ userId }, { email: req.user.email }] });
    if (!userDoc) return apiError(res, "User account not found", 404);

    const payload = {
      exportedAt: new Date().toISOString(),
      account: sanitizeUser(userDoc)
    };

    if (role === 'owner') {
      const [shop, products, stocks, activities] = await Promise.all([
        Shop.findOne({ shopId }).lean(),
        Product.find({ shopId }).lean(),
        Stock.find({ shopId }).lean(),
        Activity.find({ shopId }).sort({ timestamp: -1 }).lean()
      ]);
      payload.shop = shop;
      payload.products = products;
      payload.stocks = stocks;
      payload.activities = activities;
    }

    return apiSuccess(res, payload, "Data export generated successfully");
  } catch (e) {
    return handleRouteError(req, res, 'ROUTE_HANDLER', e);
  }
});

// DELETE /api/auth/account - Self-service account deletion with password verification
app.delete('/api/auth/account', authenticateToken, async (req, res) => {
  try {
    const { currentPassword, confirmPhrase } = req.body || {};
    if (!currentPassword) {
      return apiError(res, "Current password is required to delete your account", 400);
    }

    const userDoc = await User.findOne({ $or: [{ userId: req.user.userId }, { email: req.user.email }] });
    if (!userDoc) return apiError(res, "User account not found", 404);

    if (!comparePassword(currentPassword, userDoc.password)) {
      return apiError(res, "Current password is incorrect", 401);
    }

    if (userDoc.role === 'owner') {
      if (confirmPhrase !== 'DELETE_MY_SHOP') {
        return apiError(res, 'Owner account deletion requires confirmPhrase: "DELETE_MY_SHOP"', 400);
      }
      const shopId = userDoc.shopId;
      await Promise.all([
        Activity.deleteMany({ shopId }),
        Stock.deleteMany({ shopId }),
        Product.deleteMany({ shopId }),
        User.deleteMany({ shopId }),
        Shop.deleteMany({ shopId })
      ]);
      clearAuthCookie(res);
      return apiSuccess(res, null, "Shop and all associated accounts/data permanently deleted.");
    }

    await User.deleteOne({ _id: userDoc._id });
    clearAuthCookie(res);
    return apiSuccess(res, null, "Your account has been permanently deleted.");
  } catch (e) {
    return handleRouteError(req, res, 'ROUTE_HANDLER', e);
  }
});

// 4. Team Accounts Routes - Partner & Staff Management (Owner Only)
app.get('/api/users', authenticateToken, requireRole("owner"), async (req, res) => {
  try {
    const shopId = req.user.shopId;

    const users = await User.find({
      shopId,
      role: { $in: ["partner", "staff"] }
    }).select("-password -otpHash -otpExpires -resetTokenHash -resetTokenExpires");

    return apiSuccess(res, users.map(u => ({
      id: u.userId || String(u._id),
      userId: u.userId || String(u._id),
      name: u.name || u.username,
      email: u.email,
      phone: u.phone || "",
      role: u.role,
      shopId: u.shopId,
      status: u.status,
      createdAt: u.createdAt
    })));
  } catch (e) {
    return handleRouteError(req, res, 'ROUTE_HANDLER', e);
  }
});

app.post('/api/users', authenticateToken, requireRole("owner"), async (req, res) => {
  try {
    const { name, email, phone, role, password } = req.body;
    const shopId = req.user.shopId;

    if (!email || !password || !role) {
      return apiError(res, "Email address, password, and account type are required", 400);
    }

    if (!["partner", "staff"].includes(role)) {
      return apiError(res, "Invalid account type. Allowed types: Partner, Staff", 400);
    }

    const cleanEmail = normalizeEmail(email);
    if (!isValidEmail(cleanEmail)) {
      return apiError(res, "Please provide a valid email address", 400);
    }

    if (password.length < 8) {
      return apiError(res, "Password must be at least 8 characters long", 400);
    }

    const cleanName = (name || cleanEmail.split('@')[0]).trim();
    const cleanPhone = (phone || "").trim();
    const hashedPassword = hashPassword(password);
    const userId = "user_" + Date.now();

    const existing = await User.findOne({ email: cleanEmail });
    if (existing) {
      return apiError(res, "An account with this email address already exists", 400);
    }

    let user;
    try {
      user = await User.create({
        userId,
        name: cleanName,
        email: cleanEmail,
        username: cleanEmail.split('@')[0],
        phone: cleanPhone,
        password: hashedPassword,
        role,
        shopId,
        status: "active"
      });
    } catch (createErr) {
      if (createErr.code === 11000) {
        return apiError(res, "An account with this email address already exists", 400);
      }
      throw createErr;
    }

    return apiSuccess(res, {
      id: user.userId,
      userId: user.userId,
      name: user.name,
      email: user.email,
      phone: user.phone,
      role: user.role,
      shopId: user.shopId,
      status: user.status
    }, `${role === 'partner' ? 'Partner' : 'Staff'} account created successfully`);
  } catch (e) {
    return handleRouteError(req, res, 'ROUTE_HANDLER', e);
  }
});

app.delete('/api/users/:identifier', authenticateToken, requireRole("owner"), async (req, res) => {
  try {
    const { identifier } = req.params;
    const cleanId = (identifier || '').trim().toLowerCase();

    // Prevent deleting owner or oneself
    if (cleanId === req.user.email.toLowerCase() || cleanId === req.user.userId || cleanId === (req.user.username || '').toLowerCase()) {
      return apiError(res, "Cannot delete your own account", 400);
    }

    const targetUser = await User.findOne({
      shopId: req.user.shopId,
      $or: [
        { userId: identifier },
        { email: cleanId },
        { username: cleanId }
      ]
    });

    if (!targetUser) {
      return apiError(res, "User account not found", 404);
    }

    if (targetUser.role === 'owner') {
      return apiError(res, "Cannot delete shop owner account", 400);
    }

    await User.deleteOne({ _id: targetUser._id });
    return apiSuccess(res, null, "Account removed successfully");
  } catch (e) {
    return handleRouteError(req, res, 'ROUTE_HANDLER', e);
  }
});

// ================= 5. PRODUCT MASTER CATALOG ENDPOINTS =================

// GET /api/products
app.get('/api/products', authenticateToken, async (req, res) => {
  try {
    const shopId = req.user.shopId;

    const products = await Product.find({ shopId }).sort({ name: 1 });
    return apiSuccess(res, products.map(p => ({
      id: p.productId,
      productId: p.productId,
      name: p.name,
      sku: p.sku || "",
      category: p.category,
      createdBy: p.createdBy,
      createdAt: p.createdAt,
      updatedAt: p.updatedAt
    })));
  } catch (e) {
    return handleRouteError(req, res, 'ROUTE_HANDLER', e);
  }
});

// POST /api/products (Add Master Product - Owner & Partner Only)
app.post('/api/products', authenticateToken, requireRole("owner", "partner"), async (req, res) => {
  try {
    const { name, category, sku, productCode } = req.body;
    const shopId = req.user.shopId;

    if (!name || !name.trim()) {
      return apiError(res, "Product Name is required", 400);
    }
    if (!category || !category.trim()) {
      return apiError(res, "Category is required", 400);
    }

    const cleanName = name.trim();
    const cleanCategory = category.trim();
    const cleanSku = (sku || productCode || "").trim();

    // Check for duplicate product name or SKU in same shop (case-insensitive)
    const escapeRegex = (s) => s.replace(/[-[\]{}()*+?.,\\^$|#\s]/g, '\\$&');
    const dupConditions = [
      { name: { $regex: new RegExp(`^${escapeRegex(cleanName)}$`, 'i') } }
    ];
    if (cleanSku) {
      dupConditions.push({ sku: { $regex: new RegExp(`^${escapeRegex(cleanSku)}$`, 'i') } });
    }
    const existing = await Product.findOne({ shopId, $or: dupConditions });
    if (existing) {
      const msg = cleanSku && existing.sku && existing.sku.toLowerCase() === cleanSku.toLowerCase()
        ? `Product with SKU/Code "${cleanSku}" already exists in master catalog`
        : `Product "${cleanName}" already exists in master catalog`;
      return apiError(res, msg, 400);
    }

    const productId = "prod_" + Date.now() + "_" + Math.random().toString(36).substring(2, 6);
    const product = await Product.create({
      productId,
      shopId,
      name: cleanName,
      sku: cleanSku,
      category: cleanCategory,
      createdBy: req.user.username
    });

    // Log activity
    await Activity.create({
      activityId: "act_" + Date.now() + "_" + Math.random().toString(36).substring(2, 6),
      shopId,
      type: "product_add",
      productId: product.productId,
      itemName: product.name,
      category: product.category,
      user: req.user.username,
      role: req.user.role,
      timestamp: new Date(),
      notes: `Created master product "${product.name}" (${product.category})`
    });

    return apiSuccess(res, {
      id: product.productId,
      productId: product.productId,
      name: product.name,
      sku: product.sku || "",
      category: product.category,
      createdBy: product.createdBy,
      createdAt: product.createdAt
    }, `Product "${product.name}" added to master list!`);
  } catch (e) {
    return handleRouteError(req, res, 'ROUTE_HANDLER', e);
  }
});

// PUT /api/products/:id (Update Master Product - Owner & Partner Only)
app.put('/api/products/:id', authenticateToken, requireRole("owner", "partner"), async (req, res) => {
  try {
    const { id } = req.params;
    const shopId = req.user.shopId;
    const { name, category, sku, productCode } = req.body || {};

    const product = await Product.findOne({ productId: id, shopId });
    if (!product) {
      return apiError(res, "Product not found", 404);
    }

    if (!name || !name.trim()) {
      return apiError(res, "Product Name is required", 400);
    }
    if (!category || !category.trim()) {
      return apiError(res, "Category is required", 400);
    }

    const cleanName = name.trim();
    const cleanCategory = category.trim();
    const cleanSku = (sku ?? productCode ?? "").trim();

    const escapeRegex = (s) => s.replace(/[-[\]{}()*+?.,\\^$|#\s]/g, '\\$&');
    const dupConditions = [
      { name: { $regex: new RegExp(`^${escapeRegex(cleanName)}$`, 'i') } }
    ];
    if (cleanSku) {
      dupConditions.push({ sku: { $regex: new RegExp(`^${escapeRegex(cleanSku)}$`, 'i') } });
    }
    const existing = await Product.findOne({
      shopId,
      productId: { $ne: id },
      $or: dupConditions
    });
    if (existing) {
      const msg = cleanSku && existing.sku && existing.sku.toLowerCase() === cleanSku.toLowerCase()
        ? `Product with SKU/Code "${cleanSku}" already exists in master catalog`
        : `Product "${cleanName}" already exists in master catalog`;
      return apiError(res, msg, 400);
    }

    const oldName = product.name;
    product.name = cleanName;
    product.sku = cleanSku;
    product.category = cleanCategory;
    await product.save();

    // Propagate name & category updates to linked Stock records without resetting quantities or prices
    await Stock.updateMany(
      { shopId, $or: [{ productId: id }, { name: oldName }] },
      { $set: { name: cleanName, category: cleanCategory } }
    );

    return apiSuccess(res, {
      id: product.productId,
      productId: product.productId,
      name: product.name,
      sku: product.sku || "",
      category: product.category,
      createdBy: product.createdBy,
      createdAt: product.createdAt,
      updatedAt: product.updatedAt
    }, `Product "${product.name}" updated successfully!`);
  } catch (e) {
    return handleRouteError(req, res, 'ROUTE_HANDLER', e);
  }
});

// DELETE /api/products/:id (Delete Master Product if no stock/transaction history - Owner & Partner Only)
app.delete('/api/products/:id', authenticateToken, requireRole("owner", "partner"), async (req, res) => {
  try {
    const { id } = req.params;
    const shopId = req.user.shopId;

    const product = await Product.findOne({ productId: id, shopId });
    if (!product) {
      return apiError(res, "Product not found", 404);
    }

    const [linkedStockCount, linkedTxCount] = await Promise.all([
      Stock.countDocuments({ shopId, $or: [{ productId: id }, { name: product.name }] }),
      Activity.countDocuments({
        shopId,
        productId: id,
        type: { $in: ["add", "sell", "damage", "update", "delete"] }
      })
    ]);

    if (linkedStockCount > 0 || linkedTxCount > 0) {
      return apiError(
        res,
        `Cannot delete "${product.name}" because it has existing inventory or transaction history (${linkedStockCount} stock record(s), ${linkedTxCount} transaction(s)).`,
        409
      );
    }

    await Product.deleteOne({ _id: product._id });
    return apiSuccess(res, null, `Product "${product.name}" deleted from master catalog.`);
  } catch (e) {
    return handleRouteError(req, res, 'ROUTE_HANDLER', e);
  }
});

// ================= STOCK CATEGORY MANAGEMENT ENDPOINTS =================
async function buildCategoryList(shopId) {
  const [shop, products, stocks] = await Promise.all([
    Shop.findOne({ shopId }).lean(),
    Product.find({ shopId }, { category: 1 }).lean(),
    Stock.find({ shopId }, { category: 1 }).lean()
  ]);

  const map = new Map();
  const addEntry = (catName, type) => {
    const clean = String(catName || '').trim();
    if (!clean) return;
    const key = clean.toLowerCase();
    if (!map.has(key)) {
      map.set(key, { name: clean, productCount: 0, stockCount: 0 });
    }
    const entry = map.get(key);
    if (type === 'product') entry.productCount += 1;
    if (type === 'stock') entry.stockCount += 1;
  };

  (shop?.categories || []).forEach(c => addEntry(c, 'shop'));
  products.forEach(p => addEntry(p.category, 'product'));
  stocks.forEach(s => addEntry(s.category, 'stock'));

  return Array.from(map.values()).sort((a, b) => a.name.localeCompare(b.name));
}

app.get('/api/categories', authenticateToken, async (req, res) => {
  try {
    const categories = await buildCategoryList(req.user.shopId);
    return apiSuccess(res, categories);
  } catch (e) {
    return handleRouteError(req, res, 'ROUTE_HANDLER', e);
  }
});

app.post('/api/categories', authenticateToken, requireRole("owner", "partner"), async (req, res) => {
  try {
    const shopId = req.user.shopId;
    const cleanName = String(req.body?.name || '').trim();
    if (!cleanName) {
      return apiError(res, "Category name is required", 400);
    }

    const existing = await buildCategoryList(shopId);
    if (existing.some(c => c.name.toLowerCase() === cleanName.toLowerCase())) {
      return apiError(res, `Category "${cleanName}" already exists`, 400);
    }

    await Shop.updateOne({ shopId }, { $addToSet: { categories: cleanName } });
    return apiSuccess(res, { name: cleanName }, `Category "${cleanName}" added!`);
  } catch (e) {
    return handleRouteError(req, res, 'ROUTE_HANDLER', e);
  }
});

app.put('/api/categories', authenticateToken, requireRole("owner", "partner"), async (req, res) => {
  try {
    const shopId = req.user.shopId;
    const oldName = String(req.body?.oldName || '').trim();
    const newName = String(req.body?.newName || '').trim();

    if (!oldName || !newName) {
      return apiError(res, "Both current and new category names are required", 400);
    }

    const existing = await buildCategoryList(shopId);
    const hasOld = existing.some(c => c.name.toLowerCase() === oldName.toLowerCase());
    if (!hasOld) {
      return apiError(res, `Category "${oldName}" not found`, 404);
    }

    if (
      oldName.toLowerCase() !== newName.toLowerCase() &&
      existing.some(c => c.name.toLowerCase() === newName.toLowerCase())
    ) {
      return apiError(res, `Category "${newName}" already exists`, 400);
    }

    const escapeRegex = (s) => s.replace(/[-[\]{}()*+?.,\\^$|#\s]/g, '\\$&');
    const catRegex = new RegExp(`^${escapeRegex(oldName)}$`, 'i');

    await Promise.all([
      Product.updateMany({ shopId, category: catRegex }, { $set: { category: newName } }),
      Stock.updateMany({ shopId, category: catRegex }, { $set: { category: newName } })
    ]);

    const shop = await Shop.findOne({ shopId });
    if (shop) {
      const updated = (shop.categories || []).filter(c => !catRegex.test(c));
      if (!updated.some(c => c.toLowerCase() === newName.toLowerCase())) {
        updated.push(newName);
      }
      shop.categories = updated;
      await shop.save();
    }

    return apiSuccess(res, { oldName, newName }, `Category renamed to "${newName}"!`);
  } catch (e) {
    return handleRouteError(req, res, 'ROUTE_HANDLER', e);
  }
});

app.delete('/api/categories/:name', authenticateToken, requireRole("owner", "partner"), async (req, res) => {
  try {
    const shopId = req.user.shopId;
    const targetName = String(req.params.name || '').trim();
    if (!targetName) {
      return apiError(res, "Category name is required", 400);
    }

    const escapeRegex = (s) => s.replace(/[-[\]{}()*+?.,\\^$|#\s]/g, '\\$&');
    const catRegex = new RegExp(`^${escapeRegex(targetName)}$`, 'i');

    const [productCount, stockCount] = await Promise.all([
      Product.countDocuments({ shopId, category: catRegex }),
      Stock.countDocuments({ shopId, category: catRegex })
    ]);

    if (productCount > 0 || stockCount > 0) {
      return apiError(
        res,
        `Cannot delete category "${targetName}": it is linked to ${productCount} product(s) and ${stockCount} stock record(s).`,
        409
      );
    }

    const shop = await Shop.findOne({ shopId });
    if (shop && Array.isArray(shop.categories)) {
      shop.categories = shop.categories.filter(c => !catRegex.test(c));
      await shop.save();
    }

    return apiSuccess(res, null, `Category "${targetName}" deleted.`);
  } catch (e) {
    return handleRouteError(req, res, 'ROUTE_HANDLER', e);
  }
});

// ================= 6. STOCK CATALOG ENDPOINTS =================

// GET /api/stocks (Protected)
app.get('/api/stocks', authenticateToken, async (req, res) => {
  try {
    const shopId = req.user.shopId;
    const { search, category, colour, unit, status } = req.query;

    let items = [];

    let query = { shopId };

    if (category && category !== "all") {
      query.category = category;
    }
    if (colour && colour !== "all") {
      const safeColour = String(colour).replace(/[-[\]{}()*+?.,\\^$|#\s]/g, '\\$&');
      query.colour = new RegExp(`^${safeColour}$`, 'i');
    }
    if (unit && unit !== "all") {
      query.unit = unit.toLowerCase();
    }

    items = await Stock.find(query).sort({ updatedAt: -1 });

    items = items.map(doc => ({
      id: doc.stockId,
      stockId: doc.stockId,
      shopId: doc.shopId,
      productId: doc.productId || "",
      name: doc.name,
      category: doc.category,
      colour: doc.colour,
      customColour: doc.customColour || "",
      quantity: doc.quantity,
      unit: doc.unit,
      price: doc.price,
      brandName: doc.brandName || "",
      dealerName: doc.dealerName || "",
      buyDate: doc.buyDate,
      transactionType: doc.transactionType || "",
      billNo: doc.billNo || "",
      challanNo: doc.challanNo || "",
      location: doc.location,
      ragNumber: doc.ragNumber,
      minStock: doc.minStock,
      lowStockAlertEnabled: doc.lowStockAlertEnabled ?? false,
      lowStockThreshold: doc.lowStockThreshold ?? (doc.minStock || 5),
      createdBy: doc.createdBy,
      createdAt: doc.createdAt,
      updatedAt: doc.updatedAt
    }));

    // Search filter (Name, Category, Colour, BrandName)
    if (search && search.trim()) {
      const q = search.trim().toLowerCase();
      items = items.filter(item => 
        (item.name && item.name.toLowerCase().includes(q)) ||
        (item.category && item.category.toLowerCase().includes(q)) ||
        (item.colour && item.colour.toLowerCase().includes(q)) ||
        (item.brandName && item.brandName.toLowerCase().includes(q))
      );
    }

    // Status filter
    if (status && status !== "all") {
      if (status === "in-stock") items = items.filter(i => i.quantity > i.minStock);
      else if (status === "low-stock") items = items.filter(i => i.quantity > 0 && i.quantity <= i.minStock);
      else if (status === "out-of-stock") items = items.filter(i => i.quantity === 0);
    }

    return apiSuccess(res, items);
  } catch (e) {
    return handleRouteError(req, res, 'ROUTE_HANDLER', e);
  }
});

// GET /api/stocks/:id
app.get('/api/stocks/:id', authenticateToken, async (req, res) => {
  try {
    const { id } = req.params;
    const shopId = req.user.shopId;

    const doc = await Stock.findOne({ stockId: id, shopId });
    if (!doc) return apiError(res, "Stock item not found", 404);
    return apiSuccess(res, { ...doc.toObject(), id: doc.stockId });
  } catch (e) {
    return handleRouteError(req, res, 'ROUTE_HANDLER', e);
  }
});

// In-flight idempotency guard to prevent concurrent double-submission races
const inFlightIdempotencyKeys = new Set();

function parseStrictNumber(value, { allowDecimal = false, min = 0 } = {}) {
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || value < min) return null;
    if (!allowDecimal && !Number.isInteger(value)) return null;
    return value;
  }
  const str = String(value ?? '').trim();
  const pattern = allowDecimal ? /^(?:\d+\.?\d*|\.\d+)$/ : /^\d+$/;
  if (!pattern.test(str)) return null;
  const num = Number(str);
  if (!Number.isFinite(num) || num < min) return null;
  return num;
}

// POST /api/stocks (Add Stock - Owner & Partner Only, returns 403 Forbidden for Staff!)
app.post('/api/stocks', authenticateToken, requireRole("owner", "partner"), async (req, res) => {
  const shopId = req.user.shopId;
  const rawIdempotencyKey = req.body?.idempotencyKey || req.headers['x-idempotency-key'];
  const idempotencyKey = typeof rawIdempotencyKey === 'string' && rawIdempotencyKey.trim()
    ? rawIdempotencyKey.trim()
    : null;
  const lockKey = idempotencyKey ? `${shopId}::${idempotencyKey}` : null;

  if (lockKey) {
    if (inFlightIdempotencyKeys.has(lockKey)) {
      return apiError(res, "Duplicate submission in progress. Please wait.", 409);
    }
    inFlightIdempotencyKeys.add(lockKey);
  }

  try {
    const {
      productId,
      colour,
      customColour,
      quantity,
      unit,
      price,
      brandName,
      dealerName,
      buyDate,
      transactionType,
      billNo,
      challanNo,
      location,
      ragNumber,
      minStock,
      notes
    } = req.body;

    if (!productId) {
      return apiError(res, "Product selection is required", 400);
    }

    const qty = parseStrictNumber(quantity, { allowDecimal: false, min: 1 });
    if (qty === null) {
      return apiError(res, "Quantity must be a positive whole number greater than 0", 400);
    }

    const cleanUnit = (unit || "piece").toLowerCase();
    if (!ALLOWED_UNITS.includes(cleanUnit)) {
      return apiError(res, `Invalid unit. Allowed units: ${ALLOWED_UNITS.join(", ")}`, 400);
    }

    // Validate Price
    let parsedPrice = null;
    if (price !== undefined && price !== null && price !== "") {
      parsedPrice = parseStrictNumber(price, { allowDecimal: true, min: 0 });
      if (parsedPrice === null) {
        return apiError(res, "Price must be a valid non-negative number", 400);
      }
    }

    // Validate Transaction Type & Numbers
    const cleanTxType = (transactionType || "").toLowerCase();
    if (!ALLOWED_TRANSACTION_TYPES.includes(cleanTxType)) {
      return apiError(res, `Invalid transaction type. Allowed: Bill, Challan, Cash`, 400);
    }

    let finalBillNo = "";
    let finalChallanNo = "";

    if (cleanTxType === "bill") {
      finalBillNo = billNo ? billNo.trim() : "";
    } else if (cleanTxType === "challan") {
      finalChallanNo = challanNo ? challanNo.trim() : "";
    }

    // Handle Colour & Custom Colour
    let selectedColour = colour && colour.trim() ? colour.trim() : "N/A";
    let finalCustomColour = "";
    if (selectedColour.toLowerCase() === "other") {
      if (customColour && customColour.trim()) {
        finalCustomColour = customColour.trim();
        selectedColour = finalCustomColour; // Store resolved custom colour name
      } else {
        selectedColour = "Other";
      }
    }

    // Parse Buy Date
    let parsedBuyDate = null;
    if (buyDate) {
      if (isFutureDate(buyDate)) {
        return apiError(res, "Buy Date cannot be in the future", 400);
      }
      const d = new Date(buyDate);
      if (!isNaN(d.getTime())) {
        parsedBuyDate = d;
      }
    }

    const cleanBrand = brandName ? brandName.trim() : "";
    const cleanDealer = dealerName ? dealerName.trim() : "";
    const cleanLocation = location || "Shop";
    const cleanRag = ragNumber ? ragNumber.trim() : "";
    const cleanMinStock = minStock !== undefined ? parseInt(minStock, 10) : 5;
    const cleanLowStockAlert = req.body.lowStockAlertEnabled === true || req.body.lowStockAlertEnabled === "true";
    const cleanLowStockThreshold = req.body.lowStockThreshold !== undefined ? parseInt(req.body.lowStockThreshold, 10) : cleanMinStock;

    let productObj = null;

    // Idempotency check: if this submission was already processed, return existing stock
    if (idempotencyKey) {
      const existingActivity = await Activity.findOne({ shopId, idempotencyKey }).lean();
      if (existingActivity) {
        const existingStock = await Stock.findOne({ shopId, productId }).lean();
        return apiSuccess(
          res,
          existingStock ? { ...existingStock, id: existingStock.stockId, duplicate: true } : { duplicate: true },
          "Duplicate submission ignored (already processed)."
        );
      }
    }

    // Fetch Product master record
    productObj = await Product.findOne({ productId, shopId });
    if (!productObj) {
      return apiError(res, "Selected product does not exist in master catalog", 404);
    }

    const productName = productObj.name;
    const productCategory = productObj.category;

    const updateSet = {
      name: productName,
      category: productCategory,
      unit: cleanUnit,
      location: cleanLocation,
      lowStockAlertEnabled: cleanLowStockAlert,
      lowStockThreshold: cleanLowStockThreshold
    };
    if (selectedColour && selectedColour !== "N/A") {
      updateSet.colour = selectedColour;
      if (finalCustomColour) updateSet.customColour = finalCustomColour;
    }
    if (cleanRag) updateSet.ragNumber = cleanRag;
    if (cleanBrand) updateSet.brandName = cleanBrand;
    if (cleanDealer) updateSet.dealerName = cleanDealer;
    if (parsedPrice !== null) updateSet.price = parsedPrice;
    if (parsedBuyDate) updateSet.buyDate = parsedBuyDate;
    if (cleanTxType) updateSet.transactionType = cleanTxType;
    if (finalBillNo) updateSet.billNo = finalBillNo;
    if (finalChallanNo) updateSet.challanNo = finalChallanNo;

    // Single Stock record per (shopId, productId): atomically increment if exists
    let isNewStockRecord = false;
    let stockItem = await Stock.findOneAndUpdate(
      { shopId, productId },
      { $inc: { quantity: qty }, $set: updateSet },
      { new: true }
    );

    if (!stockItem) {
      isNewStockRecord = true;
      const stockId = "p" + Date.now() + "_" + Math.random().toString(36).substring(2, 5);
      try {
        stockItem = await Stock.create({
          stockId,
          shopId,
          productId,
          name: productName,
          category: productCategory,
          colour: selectedColour,
          customColour: finalCustomColour,
          quantity: qty,
          unit: cleanUnit,
          price: parsedPrice,
          brandName: cleanBrand,
          dealerName: cleanDealer,
          buyDate: parsedBuyDate,
          transactionType: cleanTxType,
          billNo: finalBillNo,
          challanNo: finalChallanNo,
          location: cleanLocation,
          ragNumber: cleanRag,
          minStock: cleanMinStock,
          lowStockAlertEnabled: cleanLowStockAlert,
          lowStockThreshold: cleanLowStockThreshold,
          createdBy: req.user.username
        });
      } catch (createErr) {
        // Handle concurrent insert race (E11000 duplicate key on shopId+productId)
        if (createErr.code === 11000) {
          isNewStockRecord = false;
          stockItem = await Stock.findOneAndUpdate(
            { shopId, productId },
            { $inc: { quantity: qty }, $set: updateSet },
            { new: true }
          );
        } else {
          throw createErr;
        }
      }
    }

    // Record separate purchase Activity Log (never overwrites previous dealer purchases)
    const activityId = "act_" + Date.now() + "_" + Math.random().toString(36).substring(2, 5);
    let activityNotes = notes && notes.trim() ? notes.trim() : (isNewStockRecord ? "Added stock to catalog" : "Restocked item");

    try {
      await Activity.create({
        activityId,
        shopId,
        type: "add",
        productId,
        itemId: stockItem.stockId,
        itemName: stockItem.name,
        category: stockItem.category,
        colour: selectedColour,
        customColour: finalCustomColour,
        quantity: qty,
        unit: cleanUnit,
        price: parsedPrice,
        brandName: cleanBrand,
        dealerName: cleanDealer,
        ...(idempotencyKey ? { idempotencyKey } : {}),
        buyDate: parsedBuyDate,
        transactionType: cleanTxType,
        billNo: finalBillNo,
        challanNo: finalChallanNo,
        user: req.user.username,
        role: req.user.role,
        timestamp: new Date(),
        notes: activityNotes,
        location: cleanLocation,
        ragNumber: cleanRag
      });
    } catch (actErr) {
      // Multi-instance serverless idempotency: if another instance inserted this idempotencyKey first, roll back stock delta
      if (actErr.code === 11000 && idempotencyKey) {
        if (isNewStockRecord) {
          await Stock.deleteOne({ stockId: stockItem.stockId, shopId });
        } else {
          await Stock.updateOne({ stockId: stockItem.stockId, shopId }, { $inc: { quantity: -qty } });
        }
        const existingStock = await Stock.findOne({ shopId, productId }).lean();
        return apiSuccess(
          res,
          existingStock ? { ...existingStock, id: existingStock.stockId, duplicate: true } : { duplicate: true },
          "Duplicate submission ignored (already processed)."
        );
      }
      throw actErr;
    }

    return apiSuccess(res, { ...stockItem.toObject(), id: stockItem.stockId }, `Successfully added ${qty} ${cleanUnit.toUpperCase()} of "${productName}".`);

  } catch (e) {
    return handleRouteError(req, res, 'ROUTE_HANDLER', e);
  } finally {
    if (lockKey) {
      inFlightIdempotencyKeys.delete(lockKey);
    }
  }
});

// GET /api/stocks/:id/purchases (Dealer-wise Purchase History for a product/stock)
app.get('/api/stocks/:id/purchases', authenticateToken, async (req, res) => {
  try {
    const { id } = req.params;
    const shopId = req.user.shopId;

    let stock = null;
    let purchases = [];

    stock = await Stock.findOne({ shopId, $or: [{ stockId: id }, { productId: id }] }).lean();
    if (!stock) return apiError(res, "Stock item not found", 404);

    const matchQuery = stock.productId
      ? { shopId, type: "add", $or: [{ productId: stock.productId }, { itemId: stock.stockId }] }
      : { shopId, type: "add", itemId: stock.stockId };

    const docs = await Activity.find(matchQuery).sort({ buyDate: -1, timestamp: -1 }).lean();
    purchases = docs.map(doc => ({
      id: doc.activityId,
      activityId: doc.activityId,
      productId: doc.productId || stock.productId || "",
      itemId: doc.itemId,
      itemName: doc.itemName,
      dealerName: doc.dealerName || "",
      brandName: doc.brandName || "",
      colour: doc.colour || "N/A",
      quantity: doc.quantity,
      unit: doc.unit,
      price: doc.price,
      buyDate: doc.buyDate || doc.timestamp,
      transactionType: doc.transactionType || "",
      billNo: doc.billNo || "",
      challanNo: doc.challanNo || "",
      location: doc.location || "Shop",
      ragNumber: doc.ragNumber || "",
      notes: doc.notes || "",
      user: doc.user,
      timestamp: doc.timestamp
    }));

    const totalPurchasedQty = purchases.reduce((sum, p) => sum + (Number(p.quantity) || 0), 0);
    return apiSuccess(res, {
      stock: { ...stock, id: stock.stockId || stock.id },
      purchases,
      summary: {
        purchaseCount: purchases.length,
        totalPurchasedQty,
        availableQty: stock.quantity
      }
    });
  } catch (e) {
    return handleRouteError(req, res, 'ROUTE_HANDLER', e);
  }
});

// PUT /api/stocks/:id (Update Stock - Owner & Partner Only)
app.put('/api/stocks/:id', authenticateToken, requireRole("owner", "partner"), async (req, res) => {
  try {
    const { id } = req.params;
    const shopId = req.user.shopId;
    const { category, quantity, unit, price, brandName, colour, location, ragNumber, minStock, lowStockAlertEnabled, lowStockThreshold } = req.body;

    const stock = await Stock.findOne({ stockId: id, shopId });
    if (!stock) return apiError(res, "Stock item not found", 404);

    if (category !== undefined && String(category).trim()) {
      stock.category = String(category).trim();
    }

    if (quantity !== undefined) {
      const q = parseStrictNumber(quantity, { allowDecimal: false, min: 0 });
      if (q === null) return apiError(res, "Invalid quantity", 400);
      stock.quantity = q;
    }
    if (unit) {
      const u = unit.toLowerCase();
      if (!ALLOWED_UNITS.includes(u)) return apiError(res, "Invalid unit", 400);
      stock.unit = u;
    }
    if (price !== undefined && price !== null && price !== "") {
      const p = parseStrictNumber(price, { allowDecimal: true, min: 0 });
      if (p === null) return apiError(res, "Invalid price", 400);
      stock.price = p;
    }
    if (brandName !== undefined) stock.brandName = brandName.trim();
    if (colour) stock.colour = colour.trim();
    if (location) stock.location = location;
    if (ragNumber !== undefined) stock.ragNumber = ragNumber;
    if (minStock !== undefined) stock.minStock = parseInt(minStock, 10);
    if (lowStockAlertEnabled !== undefined) stock.lowStockAlertEnabled = lowStockAlertEnabled === true || lowStockAlertEnabled === "true";
    if (lowStockThreshold !== undefined) stock.lowStockThreshold = parseInt(lowStockThreshold, 10);

    await stock.save();
    return apiSuccess(res, { ...stock.toObject(), id: stock.stockId }, "Stock updated successfully");
  } catch (e) {
    return handleRouteError(req, res, 'ROUTE_HANDLER', e);
  }
});

// DELETE /api/stocks/:id (Owner & Partner Only)
app.delete('/api/stocks/:id', authenticateToken, requireRole("owner", "partner"), async (req, res) => {
  try {
    const { id } = req.params;
    const shopId = req.user.shopId;

    const stock = await Stock.findOneAndDelete({ stockId: id, shopId });
    if (!stock) return apiError(res, "Stock item not found", 404);

    // Log activity
    await Activity.create({
      activityId: "act_" + Date.now() + "_" + Math.random().toString(36).substring(2, 6),
      shopId,
      type: "delete",
      productId: stock.productId,
      itemId: stock.stockId,
      itemName: stock.name,
      category: stock.category,
      colour: stock.colour,
      quantity: stock.quantity,
      unit: stock.unit,
      price: stock.price,
      user: req.user.username,
      role: req.user.role,
      timestamp: new Date(),
      notes: `Deleted catalog product "${stock.name}"`
    });

    return apiSuccess(res, null, `Product "${stock.name}" deleted`);
  } catch (e) {
    return handleRouteError(req, res, 'ROUTE_HANDLER', e);
  }
});

// POST /api/stocks/:id/sell (Sell Stock Action - Owner or Staff)
// Implements Atomic Update & Consistency against Race Conditions (Req 25)
app.post('/api/stocks/:id/sell', authenticateToken, async (req, res) => {
  try {
    const { id } = req.params;
    const shopId = req.user.shopId;
    const { 
      quantity, 
      price, 
      brandName, 
      saleDate, 
      transactionType, 
      billNo, 
      challanNo, 
      notes 
    } = req.body;

    const sellQty = parseStrictNumber(quantity, { allowDecimal: false, min: 1 });
    if (sellQty === null) {
      return apiError(res, "Selling quantity must be a positive whole number greater than 0", 400);
    }

    let parsedPrice = null;
    if (price !== undefined && price !== null && price !== "") {
      parsedPrice = parseStrictNumber(price, { allowDecimal: true, min: 0 });
      if (parsedPrice === null) {
        return apiError(res, "Price must be a valid non-negative number", 400);
      }
    }

    const cleanTxType = (transactionType || "").toLowerCase();
    let finalBillNo = "";
    let finalChallanNo = "";
    if (cleanTxType === "bill") finalBillNo = billNo ? billNo.trim() : "";
    else if (cleanTxType === "challan") finalChallanNo = challanNo ? challanNo.trim() : "";

    let parsedSaleDate = new Date();
    if (saleDate) {
      if (isFutureDate(saleDate)) {
        return apiError(res, "Sale Date cannot be in the future", 400);
      }
      const d = new Date(saleDate);
      if (!isNaN(d.getTime())) parsedSaleDate = d;
    }

    // Atomic Update: decrements quantity (allowing negative stock)
    const stock = await Stock.findOneAndUpdate(
      { stockId: id, shopId },
      { $inc: { quantity: -sellQty } },
      { new: true }
    );

    if (!stock) {
      return apiError(res, "Stock item not found", 404);
    }

    // Record Activity Log
    const activityNotes = notes && notes.trim() ? notes.trim() : "Counter sale";
    await Activity.create({
      activityId: "act_" + Date.now(),
      shopId,
      type: "sell",
      productId: stock.productId,
      itemId: stock.stockId,
      itemName: stock.name,
      category: stock.category,
      colour: stock.colour,
      customColour: stock.customColour,
      quantity: sellQty,
      unit: stock.unit,
      price: parsedPrice !== null ? parsedPrice : stock.price,
      brandName: brandName ? brandName.trim() : stock.brandName,
      saleDate: parsedSaleDate,
      transactionType: cleanTxType,
      billNo: finalBillNo,
      challanNo: finalChallanNo,
      user: req.user.username,
      role: req.user.role,
      timestamp: parsedSaleDate,
      notes: activityNotes,
      location: stock.location,
      ragNumber: stock.ragNumber
    });

    return apiSuccess(res, { ...stock.toObject(), id: stock.stockId }, `Sold ${sellQty} ${stock.unit} of "${stock.name}"`);
  } catch (e) {
    return handleRouteError(req, res, 'ROUTE_HANDLER', e);
  }
});

// POST /api/stocks/:id/defective (Report Defective Stock Action)
app.post('/api/stocks/:id/defective', authenticateToken, async (req, res) => {
  try {
    const { id } = req.params;
    const shopId = req.user.shopId;
    const { quantity, notes } = req.body;

    const defQty = parseStrictNumber(quantity, { allowDecimal: false, min: 1 });
    if (defQty === null) {
      return apiError(res, "Defective quantity must be a positive whole number greater than 0", 400);
    }

    const stock = await Stock.findOneAndUpdate(
      { stockId: id, shopId, quantity: { $gte: defQty } },
      { $inc: { quantity: -defQty } },
      { new: true }
    );

    if (!stock) {
      const checkStock = await Stock.findOne({ stockId: id, shopId });
      if (!checkStock) return apiError(res, "Stock item not found", 404);
      return apiError(res, `Defective quantity cannot exceed available stock (${checkStock.quantity} ${checkStock.unit.toUpperCase()})`, 400);
    }

    const activityNotes = notes && notes.trim() ? notes.trim() : "Reported defective/damaged stock";
    await Activity.create({
      activityId: "act_" + Date.now(),
      shopId,
      type: "damage",
      productId: stock.productId,
      itemId: stock.stockId,
      itemName: stock.name,
      category: stock.category,
      colour: stock.colour,
      quantity: defQty,
      unit: stock.unit,
      price: stock.price,
      user: req.user.username,
      role: req.user.role,
      timestamp: new Date(),
      notes: activityNotes,
      location: stock.location,
      ragNumber: stock.ragNumber
    });

    return apiSuccess(res, { ...stock.toObject(), id: stock.stockId }, `Logged ${defQty} defective ${stock.unit} for "${stock.name}"`);
  } catch (e) {
    return handleRouteError(req, res, 'ROUTE_HANDLER', e);
  }
});

// PUT /api/sales/:activityId (Update Sale Entry & Recalculate Stock - Owner & Partner Only)
app.put('/api/sales/:activityId', authenticateToken, requireRole("owner", "partner"), async (req, res) => {
  try {
    const { activityId } = req.params;
    const shopId = req.user.shopId;
    const { quantity, price, saleDate, transactionType, billNo, challanNo, notes, brandName } = req.body || {};

    const sale = await Activity.findOne({ activityId, shopId, type: "sell" });
    if (!sale) {
      return apiError(res, "Sale record not found", 404);
    }

    const newQty = parseStrictNumber(quantity, { allowDecimal: false, min: 1 });
    if (newQty === null) {
      return apiError(res, "Selling quantity must be a positive whole number greater than 0", 400);
    }

    let parsedPrice = sale.price;
    if (price !== undefined && price !== null && price !== "") {
      parsedPrice = parseStrictNumber(price, { allowDecimal: true, min: 0 });
      if (parsedPrice === null) {
        return apiError(res, "Price must be a valid non-negative number", 400);
      }
    } else if (price === "") {
      parsedPrice = null;
    }

    if (saleDate) {
      if (isFutureDate(saleDate)) {
        return apiError(res, "Sale Date cannot be in the future", 400);
      }
      const d = new Date(saleDate);
      if (!isNaN(d.getTime())) {
        sale.saleDate = d;
        sale.timestamp = d;
      }
    }

    const cleanTxType = (transactionType !== undefined ? String(transactionType) : (sale.transactionType || "")).toLowerCase();
    sale.transactionType = cleanTxType;
    sale.billNo = cleanTxType === "bill" ? String(billNo ?? sale.billNo ?? "").trim() : "";
    sale.challanNo = cleanTxType === "challan" ? String(challanNo ?? sale.challanNo ?? "").trim() : "";
    if (notes !== undefined) sale.notes = String(notes).trim() || "Counter sale";
    if (brandName !== undefined) sale.brandName = String(brandName).trim();

    const oldQty = Number(sale.quantity) || 0;
    const qtyDelta = newQty - oldQty;
    const isActiveSale = !['cancelled', 'returned'].includes(String(sale.status || 'completed').toLowerCase());

    if (qtyDelta !== 0 && isActiveSale && sale.itemId) {
      await Stock.findOneAndUpdate(
        { stockId: sale.itemId, shopId },
        { $inc: { quantity: -qtyDelta } }
      );
    }

    sale.quantity = newQty;
    sale.price = parsedPrice;
    await sale.save();

    return apiSuccess(res, { ...sale.toObject(), id: sale.activityId }, "Sale entry updated and inventory recalculated.");
  } catch (e) {
    return handleRouteError(req, res, 'ROUTE_HANDLER', e);
  }
});

// DELETE /api/sales/:activityId (Delete Sale Entry & Reverse Stock Deduction - Owner & Partner Only)
app.delete('/api/sales/:activityId', authenticateToken, requireRole("owner", "partner"), async (req, res) => {
  try {
    const { activityId } = req.params;
    const shopId = req.user.shopId;

    // Atomic delete prevents duplicate reversal on concurrent delete requests
    const sale = await Activity.findOneAndDelete({ activityId, shopId, type: "sell" });
    if (!sale) {
      return apiError(res, "Sale record not found or already deleted", 404);
    }

    const isActiveSale = !['cancelled', 'returned'].includes(String(sale.status || 'completed').toLowerCase());
    if (isActiveSale && sale.itemId && Number(sale.quantity) > 0) {
      await Stock.findOneAndUpdate(
        { stockId: sale.itemId, shopId },
        { $inc: { quantity: Number(sale.quantity) } }
      );
    }

    return apiSuccess(res, null, `Sale entry deleted and ${sale.quantity} ${sale.unit || 'unit'} restored to inventory.`);
  } catch (e) {
    return handleRouteError(req, res, 'ROUTE_HANDLER', e);
  }
});

// 7. Activity Log Endpoints (Protected)
app.get('/api/activities', authenticateToken, async (req, res) => {
  try {
    const shopId = req.user.shopId;
    const { period, date, startDate, endDate, search, type, sort = "desc" } = req.query;

    let query = { shopId };

    if (type && type !== "all") {
      query.type = type;
    }

    let dateFilterStart = null;
    let dateFilterEnd = null;

    if (date) {
      const [year, month, day] = date.split('-').map(Number);
      dateFilterStart = new Date(Date.UTC(year, month - 1, day, 0, 0, 0, 0));
      dateFilterEnd = new Date(Date.UTC(year, month - 1, day, 23, 59, 59, 999));
    } else if (period && period !== "all") {
      const now = new Date();
      if (period === "day") {
        dateFilterStart = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0);
        dateFilterEnd = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 59, 999);
      } else if (period === "week") {
        dateFilterStart = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
        dateFilterEnd = now;
      } else if (period === "month") {
        dateFilterStart = new Date(now.getFullYear(), now.getMonth(), 1, 0, 0, 0);
        dateFilterEnd = new Date(now.getFullYear(), now.getMonth() + 1, 0, 23, 59, 59, 999);
      } else if (period === "year") {
        dateFilterStart = new Date(now.getFullYear(), 0, 1, 0, 0, 0);
        dateFilterEnd = new Date(now.getFullYear(), 11, 31, 23, 59, 59, 999);
      }
    } else if (startDate && endDate) {
      dateFilterStart = new Date(startDate);
      dateFilterEnd = new Date(endDate);
    }

    let activities = [];

    if (dateFilterStart && dateFilterEnd) {
      query.timestamp = { $gte: dateFilterStart, $lte: dateFilterEnd };
    }

    const sortDir = sort === "asc" ? 1 : -1;
    activities = await Activity.find(query).sort({ timestamp: sortDir }).limit(500);

    activities = activities.map(doc => ({
      id: doc.activityId,
      activityId: doc.activityId,
      shopId: doc.shopId,
      type: doc.type,
      productId: doc.productId || "",
      itemId: doc.itemId,
      itemName: doc.itemName,
      category: doc.category || "",
      colour: doc.colour,
      customColour: doc.customColour || "",
      quantity: doc.quantity,
      unit: doc.unit,
      price: doc.price,
      brandName: doc.brandName || "",
      dealerName: doc.dealerName || "",
      buyDate: doc.buyDate,
      saleDate: doc.saleDate,
      status: doc.status || "completed",
      discount: doc.discount || 0,
      refundAmount: doc.refundAmount || 0,
      transactionType: doc.transactionType || "",
      billNo: doc.billNo || "",
      challanNo: doc.challanNo || "",
      user: doc.user,
      role: doc.role || "owner",
      timestamp: doc.timestamp,
      notes: doc.notes,
      location: doc.location,
      ragNumber: doc.ragNumber
    }));

    if (search && search.trim()) {
      const q = search.trim().toLowerCase();
      activities = activities.filter(a =>
        (a.itemName && a.itemName.toLowerCase().includes(q)) ||
        (a.colour && a.colour.toLowerCase().includes(q)) ||
        (a.user && a.user.toLowerCase().includes(q)) ||
        (a.notes && a.notes.toLowerCase().includes(q)) ||
        (a.billNo && a.billNo.toLowerCase().includes(q)) ||
        (a.challanNo && a.challanNo.toLowerCase().includes(q)) ||
        (a.brandName && a.brandName.toLowerCase().includes(q)) ||
        (a.dealerName && a.dealerName.toLowerCase().includes(q))
      );
    }

    return apiSuccess(res, activities);
  } catch (e) {
    return handleRouteError(req, res, 'ROUTE_HANDLER', e);
  }
});

// 8. AI Business Analytics Assistant Endpoints (Protected, Owner & Partner Only, Read-Only Analytics)
app.get('/api/ai/insights', authenticateToken, requireRole("owner", "partner"), async (req, res) => {
  try {
    const shopId = req.user.shopId;
    const tzOffsetMinutes = Number(req.query.tzOffsetMinutes) || 0;
    const [todayRevenue, monthRevenue, categoryRevenue, topProducts, stockMovement, demandForecast, reorderRecs] = await Promise.all([
      analyticsService.getTotalRevenue({ shopId, period: 'today', tzOffsetMinutes }),
      analyticsService.getTotalRevenue({ shopId, period: 'month', tzOffsetMinutes }),
      analyticsService.getCategoryRevenue({ shopId, period: 'month', tzOffsetMinutes }),
      analyticsService.getTopSellingProducts({ shopId, period: 'month', limit: 6, tzOffsetMinutes }),
      analyticsService.getStockMovement({ shopId, days: 30 }),
      forecastService.predictProductDemand({ shopId, horizonDays: 30 }),
      forecastService.getReorderRecommendations({ shopId, horizonDays: 30 })
    ]);
    return apiSuccess(res, {
      todayRevenue,
      monthRevenue,
      categoryRevenue,
      topProducts,
      stockMovement: {
        windowDays: stockMovement.windowDays,
        totalProducts: stockMovement.totalProducts,
        fastCount: stockMovement.fastMoving.length,
        mediumCount: stockMovement.mediumMoving.length,
        slowCount: stockMovement.slowMoving.length,
        nonMovingCount: stockMovement.nonMoving.length
      },
      demandForecast,
      reorderRecs
    });
  } catch (e) {
    return handleRouteError(req, res, 'ROUTE_HANDLER', e);
  }
});

app.get('/api/ai/history', authenticateToken, requireRole("owner", "partner"), async (req, res) => {
  try {
    const messages = await ChatHistory.find({
      shopId: req.user.shopId,
      userId: req.user.userId
    })
      .sort({ timestamp: 1 })
      .limit(50)
      .lean();
    return apiSuccess(res, messages);
  } catch (e) {
    return handleRouteError(req, res, 'ROUTE_HANDLER', e);
  }
});

app.post('/api/ai/chat', authenticateToken, requireRole("owner", "partner"), async (req, res) => {
  try {
    const { message, lastIntent, tzOffsetMinutes } = req.body || {};
    const result = await handleChatQuery({
      shopId: req.user.shopId,
      message,
      lastIntent: lastIntent || null,
      tzOffsetMinutes: Number(tzOffsetMinutes) || 0
    });
    return apiSuccess(res, result);
  } catch (e) {
    const status = /required|must be|disallowed/i.test(e.message) ? 400 : 500;
    return apiError(res, e.message, status);
  }
});

app.delete('/api/ai/history', authenticateToken, requireRole("owner", "partner"), async (req, res) => {
  try {
    await ChatHistory.deleteMany({
      shopId: req.user.shopId,
      userId: req.user.userId
    });
    return apiSuccess(res, null, "Conversation cleared");
  } catch (e) {
    return handleRouteError(req, res, 'ROUTE_HANDLER', e);
  }
});

// Client SPA routing fallback for non-API routes (only serve built dist/index.html)
app.get('*', (req, res, next) => {
  if (req.path.startsWith('/api')) {
    return next();
  }
  const distIndex = path.join(__dirname, '../dist/index.html');
  if (fs.existsSync(distIndex)) {
    return res.sendFile(distIndex);
  }
  return res.status(404).send('Frontend build not found. Run npm run build.');
});

// Global Express error handler (prevents HTML/stack trace leaks on malformed JSON or middleware errors)
app.use((err, req, res, next) => {
  if (err && err.type === 'entity.parse.failed') {
    return apiError(res, 'Invalid JSON request body.', 400);
  }
  logServerError(req, 'unhandled_middleware', err);
  return apiError(res, 'Internal server error.', 500);
});

// Export Express App for Vercel Serverless Function & Local server execution
module.exports = app;

if (require.main === module) {
  const PORT = process.env.PORT || 3000;
  app.listen(PORT, () => {
    console.log(`Server listening on http://localhost:${PORT}`);
  });
}
