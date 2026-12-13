/* ============================================================
   NFT NEXUS — BACKEND  (matches app.js exactly)

   Every endpoint app.js calls exists here, with the exact
   response field names app.js reads. Nothing more, nothing less.

   MONEY MODEL
   -----------
   - Every amount on a wallet is in COINS.
   - nx_deposits.amount is USDT; nx_deposits.coin_amount is coins.
   - A deposit credits 100% to the available balance.
     locked_balance stays 0, locked_coins stays 0.
   - The platform's only revenue is the marketplace fee.
   - No daily reward engine. No reserve minting.

   The settings table still stores daily_reward_rate and
   daily_rewards_enabled because the admin form sends them, but
   nothing reads them for payouts. They are inert.
   ============================================================ */

"use strict";

const express = require("express");
const { Pool } = require("pg");
const crypto = require("crypto");
require("dotenv").config();

const app = express();

const PORT = Number(process.env.PORT || 5000);
const TOKEN_SECRET = process.env.TOKEN_SECRET || process.env.JWT_SECRET;
const SESSION_DAYS = 7;
const TOTAL_COIN_SUPPLY = 1000000000;

if (!TOKEN_SECRET || TOKEN_SECRET.length < 32) {
  throw new Error(
    "TOKEN_SECRET (or JWT_SECRET) must be at least 32 characters. Set it in .env"
  );
}

app.disable("x-powered-by");
app.set("trust proxy", 1);
app.use(express.json({ limit: "1mb" }));
app.use(express.urlencoded({ extended: true }));

/* ============================================================
   SECURITY HEADERS
   ============================================================ */

app.use((req, res, next) => {
  res.header("X-Content-Type-Options", "nosniff");
  res.header("X-Frame-Options", "DENY");
  res.header("Referrer-Policy", "no-referrer");
  res.header("Permissions-Policy", "geolocation=(), microphone=(), camera=()");
  next();
});

/* ============================================================
   CORS
   ============================================================ */

const allowedOrigins = String(process.env.FRONTEND_ORIGIN || "")
  .split(",")
  .map(value => value.trim())
  .filter(Boolean);

app.use((req, res, next) => {
  const origin = req.headers.origin;

  if (origin && (allowedOrigins.length === 0 || allowedOrigins.includes(origin))) {
    res.header("Access-Control-Allow-Origin", origin);
    res.header("Vary", "Origin");
  }

  res.header(
    "Access-Control-Allow-Methods",
    "GET, POST, PATCH, PUT, DELETE, OPTIONS"
  );
  res.header("Access-Control-Allow-Headers", "Content-Type, Authorization");

  if (req.method === "OPTIONS") return res.sendStatus(204);
  next();
});

/* ============================================================
   RATE LIMITING
   In-memory. Correct for a single process. Use Redis if you
   run more than one instance.
   ============================================================ */

const buckets = new Map();

setInterval(() => {
  const now = Date.now();
  for (const [key, entry] of buckets) {
    if (now > entry.reset) buckets.delete(key);
  }
}, 60000).unref();

function rateLimit({ windowMs, max, key }) {
  return (req, res, next) => {
    const bucketKey = key(req);
    const now = Date.now();

    let entry = buckets.get(bucketKey);

    if (!entry || now > entry.reset) {
      entry = { count: 0, reset: now + windowMs };
      buckets.set(bucketKey, entry);
    }

    entry.count += 1;

    if (entry.count > max) {
      res.set("Retry-After", String(Math.ceil((entry.reset - now) / 1000)));
      return res.status(429).json({
        success: false,
        message: "Too many attempts. Please try again later."
      });
    }

    next();
  };
}

const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 10,
  key: req => `login:${req.ip}:${cleanEmail(req.body && req.body.email)}`
});

const registerLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 5,
  key: req => `register:${req.ip}`
});

/* ============================================================
   DATABASE
   SSL is on by default when DATABASE_URL is used, because every
   hosted Postgres requires it. Set DATABASE_SSL=false to turn
   it off for a local URL.
   ============================================================ */

const useSsl =
  process.env.DATABASE_SSL === "false"
    ? false
    : Boolean(process.env.DATABASE_URL);

const pool = new Pool(
  process.env.DATABASE_URL
    ? {
        connectionString: process.env.DATABASE_URL,
        ssl: useSsl ? { rejectUnauthorized: false } : undefined,
        max: 10
      }
    : {
        host: process.env.DB_HOST || process.env.PGHOST || "localhost",
        port: Number(process.env.DB_PORT || process.env.PGPORT || 5432),
        database: process.env.DB_NAME || process.env.PGDATABASE,
        user: process.env.DB_USER || process.env.PGUSER,
        password: process.env.DB_PASSWORD || process.env.PGPASSWORD,
        max: 10,
        idleTimeoutMillis: 30000,
        connectionTimeoutMillis: 5000
      }
);

pool.on("error", error => {
  console.error("PostgreSQL pool error:", error.message);
});

/* ============================================================
   HELPERS
   ============================================================ */

function asyncHandler(handler) {
  return (req, res, next) => {
    Promise.resolve(handler(req, res, next)).catch(next);
  };
}

function cleanEmail(value) {
  return String(value || "").trim().toLowerCase();
}

function cleanText(value, maxLength = 200) {
  return String(value || "").trim().slice(0, maxLength);
}

function positiveAmount(value) {
  const number = Number(value);
  if (!Number.isFinite(number) || number <= 0 || number > 1000000000000) {
    return null;
  }
  return Number(number.toFixed(2));
}

function generateReferralCode() {
  return crypto.randomBytes(5).toString("hex").toUpperCase();
}

function publicUser(user) {
  return {
    id: user.id,
    name: user.name,
    full_name: user.name,
    email: user.email,
    referral_code: user.referral_code,
    role: user.role,
    status: user.status,
    created_at: user.created_at
  };
}

function pagination(req, defaultLimit = 100, maxLimit = 500) {
  const page = Math.max(1, Number(req.query.page) || 1);
  const limit = Math.min(maxLimit, Math.max(1, Number(req.query.limit) || defaultLimit));
  return { page, limit, offset: (page - 1) * limit };
}

function walletShape(wallet) {
  const balance = Number(wallet.balance || 0);
  const locked = Number(wallet.locked_balance || 0);

  return {
    balance,
    available_balance: balance,
    locked_balance: locked,
    total_balance: Number((balance + locked).toFixed(2)),
    total_deposit: Number(wallet.total_deposit || 0),
    total_withdrawal: Number(wallet.total_withdrawal || 0),
    total_earning: Number(wallet.total_earning || 0)
  };
}

/* ============================================================
   PASSWORD SECURITY
   ============================================================ */

function hashPassword(password) {
  return new Promise((resolve, reject) => {
    const salt = crypto.randomBytes(16).toString("hex");

    crypto.scrypt(password, salt, 64, (error, derivedKey) => {
      if (error) return reject(error);
      resolve(`${salt}:${derivedKey.toString("hex")}`);
    });
  });
}

function verifyPassword(password, storedHash) {
  return new Promise((resolve, reject) => {
    const [salt, key] = String(storedHash || "").split(":");

    if (!salt || !key) return resolve(false);

    crypto.scrypt(password, salt, 64, (error, derivedKey) => {
      if (error) return reject(error);

      const original = Buffer.from(key, "hex");

      resolve(
        original.length === derivedKey.length &&
          crypto.timingSafeEqual(original, derivedKey)
      );
    });
  });
}

/* ============================================================
   SESSION TOKEN
   ============================================================ */

function createToken(user) {
  const payload = Buffer.from(
    JSON.stringify({
      id: user.id,
      nonce: crypto.randomBytes(8).toString("hex"),
      expires: Date.now() + SESSION_DAYS * 24 * 60 * 60 * 1000
    })
  ).toString("base64url");

  const signature = crypto
    .createHmac("sha256", TOKEN_SECRET)
    .update(payload)
    .digest("hex");

  return `${payload}.${signature}`;
}

function verifyToken(token) {
  const parts = String(token || "").split(".");
  if (parts.length !== 2) return null;

  const [payload, signature] = parts;

  const expected = crypto
    .createHmac("sha256", TOKEN_SECRET)
    .update(payload)
    .digest("hex");

  const suppliedBuffer = Buffer.from(signature, "hex");
  const expectedBuffer = Buffer.from(expected, "hex");

  if (
    suppliedBuffer.length !== expectedBuffer.length ||
    !crypto.timingSafeEqual(suppliedBuffer, expectedBuffer)
  ) {
    return null;
  }

  try {
    const data = JSON.parse(Buffer.from(payload, "base64url").toString());
    if (!data.id || data.expires < Date.now()) return null;
    return data;
  } catch {
    return null;
  }
}

function tokenHash(token) {
  return crypto.createHash("sha256").update(token).digest("hex");
}

/* ============================================================
   DATABASE HELPERS
   ============================================================ */

async function getSetting(key, fallback = null, client = pool) {
  const result = await client.query(
    `SELECT setting_value FROM nx_settings WHERE setting_key = $1`,
    [key]
  );

  return result.rows.length ? result.rows[0].setting_value : fallback;
}

async function setSetting(client, key, value) {
  await client.query(
    `INSERT INTO nx_settings (setting_key, setting_value)
     VALUES ($1, $2)
     ON CONFLICT (setting_key)
     DO UPDATE SET setting_value = EXCLUDED.setting_value`,
    [key, String(value)]
  );
}

async function getWallet(client, userId) {
  const result = await client.query(
    `SELECT * FROM nx_wallets WHERE user_id = $1 FOR UPDATE`,
    [userId]
  );

  if (!result.rows.length) throw new Error("Wallet not found.");
  return result.rows[0];
}

async function addTransaction(client, userId, type, amount, status, description, reference = null) {
  await client.query(
    `INSERT INTO nx_transactions
       (user_id, type, amount, status, description, reference)
     VALUES ($1, $2, $3, $4, $5, $6)`,
    [userId, type, amount, status, description, reference]
  );
}

async function addLedger(client, userId, entryType, amount, direction, reference, description) {
  await client.query(
    `INSERT INTO nx_coin_ledger
       (user_id, entry_type, amount, direction, reference, description)
     VALUES ($1, $2, $3, $4, $5, $6)`,
    [userId, entryType, amount, direction, reference, description]
  );
}

async function withTransaction(callback) {
  const client = await pool.connect();

  try {
    await client.query("BEGIN");
    const result = await callback(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

/* ============================================================
   DATABASE INITIALISATION
   Additive only. Nothing is dropped, nothing is reset.
   ============================================================ */

async function initializeDatabase() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS nx_users (
      id BIGSERIAL PRIMARY KEY,
      name VARCHAR(120) NOT NULL,
      email VARCHAR(180) UNIQUE NOT NULL,
      password_hash TEXT NOT NULL,
      referral_code VARCHAR(30) UNIQUE NOT NULL,
      referred_by BIGINT REFERENCES nx_users(id),
      role VARCHAR(20) NOT NULL DEFAULT 'user',
      status VARCHAR(20) NOT NULL DEFAULT 'active',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS nx_sessions (
      id BIGSERIAL PRIMARY KEY,
      user_id BIGINT NOT NULL REFERENCES nx_users(id),
      token_hash TEXT UNIQUE NOT NULL,
      expires_at TIMESTAMPTZ NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS nx_wallets (
      id BIGSERIAL PRIMARY KEY,
      user_id BIGINT UNIQUE NOT NULL REFERENCES nx_users(id),
      balance NUMERIC(24,2) NOT NULL DEFAULT 0,
      locked_balance NUMERIC(24,2) NOT NULL DEFAULT 0,
      total_deposit NUMERIC(24,2) NOT NULL DEFAULT 0,
      total_withdrawal NUMERIC(24,2) NOT NULL DEFAULT 0,
      total_earning NUMERIC(24,2) NOT NULL DEFAULT 0,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS nx_transactions (
      id BIGSERIAL PRIMARY KEY,
      user_id BIGINT NOT NULL REFERENCES nx_users(id),
      type VARCHAR(40) NOT NULL,
      amount NUMERIC(24,2) NOT NULL,
      status VARCHAR(30) NOT NULL DEFAULT 'pending',
      reference VARCHAR(120),
      description TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS nx_deposits (
      id BIGSERIAL PRIMARY KEY,
      user_id BIGINT NOT NULL REFERENCES nx_users(id),
      amount NUMERIC(24,2) NOT NULL,
      coin_amount NUMERIC(24,2),
      unlocked_coins NUMERIC(24,2),
      locked_coins NUMERIC(24,2),
      network VARCHAR(30) NOT NULL DEFAULT 'TRC20',
      transaction_hash TEXT,
      status VARCHAR(20) NOT NULL DEFAULT 'pending',
      admin_note TEXT,
      reviewed_by BIGINT REFERENCES nx_users(id),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      reviewed_at TIMESTAMPTZ
    );

    CREATE TABLE IF NOT EXISTS nx_withdrawals (
      id BIGSERIAL PRIMARY KEY,
      user_id BIGINT NOT NULL REFERENCES nx_users(id),
      amount NUMERIC(24,2) NOT NULL,
      wallet_address TEXT NOT NULL,
      network VARCHAR(30) NOT NULL DEFAULT 'TRC20',
      transaction_hash TEXT,
      status VARCHAR(20) NOT NULL DEFAULT 'pending',
      admin_note TEXT,
      reviewed_by BIGINT REFERENCES nx_users(id),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      reviewed_at TIMESTAMPTZ
    );

    CREATE TABLE IF NOT EXISTS nx_nfts (
      id BIGSERIAL PRIMARY KEY,
      title VARCHAR(180) NOT NULL,
      description TEXT,
      image_url TEXT,
      price NUMERIC(24,2) NOT NULL,
      status VARCHAR(20) NOT NULL DEFAULT 'available',
      owner_id BIGINT REFERENCES nx_users(id),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS nx_orders (
      id BIGSERIAL PRIMARY KEY,
      buyer_id BIGINT NOT NULL REFERENCES nx_users(id),
      seller_id BIGINT REFERENCES nx_users(id),
      nft_id BIGINT NOT NULL REFERENCES nx_nfts(id),
      amount NUMERIC(24,2) NOT NULL,
      platform_fee NUMERIC(24,2) NOT NULL DEFAULT 0,
      status VARCHAR(20) NOT NULL DEFAULT 'completed',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS nx_settings (
      setting_key VARCHAR(100) PRIMARY KEY,
      setting_value TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS nx_coin_ledger (
      id BIGSERIAL PRIMARY KEY,
      user_id BIGINT REFERENCES nx_users(id),
      entry_type VARCHAR(50) NOT NULL,
      amount NUMERIC(24,2) NOT NULL,
      direction VARCHAR(10) NOT NULL,
      reference VARCHAR(120),
      description TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS nx_treasury (
      id INTEGER PRIMARY KEY,
      fee_balance NUMERIC(24,2) NOT NULL DEFAULT 0,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);

  /* ---------- additive migrations for older databases ---------- */

  await pool.query(`
    ALTER TABLE nx_wallets
      ADD COLUMN IF NOT EXISTS locked_balance NUMERIC(24,2) NOT NULL DEFAULT 0;

    ALTER TABLE nx_deposits
      ADD COLUMN IF NOT EXISTS coin_amount NUMERIC(24,2);

    ALTER TABLE nx_deposits
      ADD COLUMN IF NOT EXISTS unlocked_coins NUMERIC(24,2);

    ALTER TABLE nx_deposits
      ADD COLUMN IF NOT EXISTS locked_coins NUMERIC(24,2);

    ALTER TABLE nx_deposits
      ADD COLUMN IF NOT EXISTS reviewed_by BIGINT REFERENCES nx_users(id);

    ALTER TABLE nx_withdrawals
      ADD COLUMN IF NOT EXISTS transaction_hash TEXT;

    ALTER TABLE nx_withdrawals
      ADD COLUMN IF NOT EXISTS reviewed_by BIGINT REFERENCES nx_users(id);

    ALTER TABLE nx_treasury
      ADD COLUMN IF NOT EXISTS fee_balance NUMERIC(24,2) NOT NULL DEFAULT 0;
  `);

  await pool.query(`
    CREATE INDEX IF NOT EXISTS nx_users_email_idx ON nx_users(email);
    CREATE INDEX IF NOT EXISTS nx_sessions_user_idx ON nx_sessions(user_id);
    CREATE INDEX IF NOT EXISTS nx_sessions_expiry_idx ON nx_sessions(expires_at);
    CREATE INDEX IF NOT EXISTS nx_transactions_user_idx ON nx_transactions(user_id);
    CREATE INDEX IF NOT EXISTS nx_deposits_user_idx ON nx_deposits(user_id);
    CREATE INDEX IF NOT EXISTS nx_deposits_hash_idx ON nx_deposits(transaction_hash);
    CREATE INDEX IF NOT EXISTS nx_withdrawals_user_idx ON nx_withdrawals(user_id);
    CREATE INDEX IF NOT EXISTS nx_orders_buyer_idx ON nx_orders(buyer_id);
    CREATE INDEX IF NOT EXISTS nx_nfts_status_idx ON nx_nfts(status);
  `);

  /* ---------- default settings ---------- */

  const defaults = [
    ["minimum_deposit", "100"],
    ["minimum_withdrawal", "50"],
    ["token_rate", "1"],
    ["platform_fee_percent", "3"],
    ["deposit_address", ""],
    ["deposit_network", "TRC20"],
    ["frontend_url", ""],
    ["referrals_enabled", "false"],
    ["daily_reward_rate", "0"],
    ["daily_rewards_enabled", "false"],
    ["referral_level_1", "0"],
    ["referral_level_2", "0"],
    ["referral_level_3", "0"]
  ];

  for (const [key, value] of defaults) {
    await pool.query(
      `INSERT INTO nx_settings (setting_key, setting_value)
       VALUES ($1, $2)
       ON CONFLICT (setting_key) DO NOTHING`,
      [key, value]
    );
  }

  await pool.query(
    `INSERT INTO nx_treasury (id, fee_balance)
     VALUES (1, 0)
     ON CONFLICT (id) DO NOTHING`
  );

  await pool.query(`DELETE FROM nx_sessions WHERE expires_at <= NOW()`);

  console.log("NFT Nexus database initialised.");
}

/* ============================================================
   AUTHENTICATION MIDDLEWARE
   ============================================================ */

async function authenticateToken(req, res, next) {
  try {
    const header = req.headers.authorization || "";

    if (!header.startsWith("Bearer ")) {
      return res.status(401).json({
        success: false,
        message: "Authentication required."
      });
    }

    const token = header.slice(7);
    const tokenData = verifyToken(token);

    if (!tokenData) {
      return res.status(401).json({
        success: false,
        message: "Invalid or expired session."
      });
    }

    const session = await pool.query(
      `SELECT s.id AS session_id, u.*
       FROM nx_sessions s
       JOIN nx_users u ON u.id = s.user_id
       WHERE s.token_hash = $1
         AND s.user_id = $2
         AND s.expires_at > NOW()
       LIMIT 1`,
      [tokenHash(token), tokenData.id]
    );

    if (!session.rows.length) {
      return res.status(401).json({
        success: false,
        message: "Session expired. Please login again."
      });
    }

    const user = session.rows[0];

    if (user.status !== "active") {
      return res.status(403).json({
        success: false,
        message: "Your account is not active."
      });
    }

    req.user = user;
    req.token = token;
    req.sessionId = user.session_id;

    next();
  } catch (error) {
    console.error("Authentication error:", error);
    return res.status(500).json({
      success: false,
      message: "Authentication failed."
    });
  }
}

function requireAdmin(req, res, next) {
  const role = String(req.user && req.user.role).toLowerCase();

  if (!["admin", "owner"].includes(role)) {
    return res.status(403).json({
      success: false,
      message: "Administrator access required."
    });
  }

  next();
}

/* ============================================================
   AUTH ROUTES
   ============================================================ */

app.post(
  "/api/register",
  registerLimiter,
  asyncHandler(async (req, res) => {
    const name = cleanText(req.body.name || req.body.full_name, 120);
    const email = cleanEmail(req.body.email);
    const password = String(req.body.password || "");
    const referralCode = cleanText(
      req.body.referral_code || req.body.ref,
      30
    ).toUpperCase();

    if (name.length < 2) {
      return res.status(400).json({
        success: false,
        message: "Please enter your full name."
      });
    }

    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return res.status(400).json({
        success: false,
        message: "Please enter a valid email."
      });
    }

    if (password.length < 8 || password.length > 128) {
      return res.status(400).json({
        success: false,
        message: "Password must be between 8 and 128 characters."
      });
    }

    const existing = await pool.query(
      `SELECT id FROM nx_users WHERE email = $1`,
      [email]
    );

    if (existing.rows.length) {
      return res.status(409).json({
        success: false,
        message: "An account with this email already exists."
      });
    }

    const passwordHash = await hashPassword(password);

    const user = await withTransaction(async client => {
      let referredBy = null;

      if (referralCode) {
        const referral = await client.query(
          `SELECT id FROM nx_users
           WHERE referral_code = $1 AND status = 'active'
           LIMIT 1`,
          [referralCode]
        );

        if (!referral.rows.length) throw new Error("Invalid referral code.");
        referredBy = referral.rows[0].id;
      }

      let newCode = null;

      for (let attempt = 0; attempt < 5 && !newCode; attempt++) {
        const candidate = generateReferralCode();
        const clash = await client.query(
          `SELECT id FROM nx_users WHERE referral_code = $1`,
          [candidate]
        );
        if (!clash.rows.length) newCode = candidate;
      }

      if (!newCode) throw new Error("Unable to generate referral code.");

      const inserted = await client.query(
        `INSERT INTO nx_users
           (name, email, password_hash, referral_code, referred_by)
         VALUES ($1, $2, $3, $4, $5)
         RETURNING *`,
        [name, email, passwordHash, newCode, referredBy]
      );

      const created = inserted.rows[0];

      await client.query(
        `INSERT INTO nx_wallets (user_id) VALUES ($1)
         ON CONFLICT (user_id) DO NOTHING`,
        [created.id]
      );

      return created;
    });

    res.status(201).json({
      success: true,
      message: "Account created successfully. Please login.",
      user: publicUser(user)
    });
  })
);

app.post(
  "/api/login",
  loginLimiter,
  asyncHandler(async (req, res) => {
    const email = cleanEmail(req.body.email);
    const password = String(req.body.password || "");

    if (!email || !password) {
      return res.status(400).json({
        success: false,
        message: "Email and password are required."
      });
    }

    const result = await pool.query(
      `SELECT * FROM nx_users WHERE email = $1 LIMIT 1`,
      [email]
    );

    const user = result.rows[0] || null;

    const storedHash = user
      ? user.password_hash
      : "00000000000000000000000000000000:00";

    const valid = await verifyPassword(password, storedHash);

    if (!user || !valid) {
      return res.status(401).json({
        success: false,
        message: "Invalid email or password."
      });
    }

    if (user.status !== "active") {
      return res.status(403).json({
        success: false,
        message: "Your account is inactive or suspended."
      });
    }

    const token = createToken(user);

    await pool.query(
      `INSERT INTO nx_sessions (user_id, token_hash, expires_at)
       VALUES ($1, $2, NOW() + ($3 || ' days')::interval)`,
      [user.id, tokenHash(token), SESSION_DAYS]
    );

    res.json({
      success: true,
      message: "Login successful.",
      token,
      user: publicUser(user)
    });
  })
);

app.post(
  "/api/logout",
  authenticateToken,
  asyncHandler(async (req, res) => {
    await pool.query(`DELETE FROM nx_sessions WHERE token_hash = $1`, [
      tokenHash(req.token)
    ]);

    res.json({ success: true, message: "Logged out successfully." });
  })
);

app.get(
  "/api/me",
  authenticateToken,
  asyncHandler(async (req, res) => {
    res.json({ success: true, user: publicUser(req.user) });
  })
);

/* ============================================================
   PUBLIC CONFIG
   ============================================================ */

app.get(
  "/api/config",
  asyncHandler(async (req, res) => {
    const [
      network,
      address,
      minDeposit,
      minWithdrawal,
      rate,
      fee,
      rewardRate,
      rewardsEnabled
    ] = await Promise.all([
      getSetting("deposit_network", "TRC20"),
      getSetting("deposit_address", ""),
      getSetting("minimum_deposit", "100"),
      getSetting("minimum_withdrawal", "50"),
      getSetting("token_rate", "1"),
      getSetting("platform_fee_percent", "3"),
      getSetting("daily_reward_rate", "0"),
      getSetting("daily_rewards_enabled", "false")
    ]);

    res.json({
      success: true,
      network,
      deposit_network: network,
      deposit_address: address,
      minimum_deposit: Number(minDeposit),
      minimum_withdrawal: Number(minWithdrawal),
      token_rate: Number(rate),
      platform_fee_percent: Number(fee),
      daily_reward_rate: Number(rewardRate),
      daily_rewards_enabled: rewardsEnabled === "true",
      total_coin_supply: TOTAL_COIN_SUPPLY
    });
  })
);

/* ============================================================
   WALLET
   ============================================================ */

app.get(
  "/api/wallet",
  authenticateToken,
  asyncHandler(async (req, res) => {
    const result = await pool.query(
      `SELECT * FROM nx_wallets WHERE user_id = $1`,
      [req.user.id]
    );

    if (!result.rows.length) {
      return res.status(404).json({
        success: false,
        message: "Wallet not found."
      });
    }

    res.json({
      success: true,
      wallet: walletShape(result.rows[0])
    });
  })
);

/* ============================================================
   DASHBOARD
   ============================================================ */

app.get(
  "/api/dashboard",
  authenticateToken,
  asyncHandler(async (req, res) => {
    const [walletResult, deposits, withdrawals, orders, nfts] =
      await Promise.all([
        pool.query(`SELECT * FROM nx_wallets WHERE user_id = $1`, [req.user.id]),
        pool.query(
          `SELECT COUNT(*) AS total,
                  COUNT(*) FILTER (WHERE status = 'pending') AS pending
           FROM nx_deposits WHERE user_id = $1`,
          [req.user.id]
        ),
        pool.query(
          `SELECT COUNT(*) AS total,
                  COUNT(*) FILTER (WHERE status = 'pending') AS pending
           FROM nx_withdrawals WHERE user_id = $1`,
          [req.user.id]
        ),
        pool.query(
          `SELECT COUNT(*) AS total, COALESCE(SUM(amount), 0) AS total_amount
           FROM nx_orders WHERE buyer_id = $1 OR seller_id = $1`,
          [req.user.id]
        ),
        pool.query(
          `SELECT COUNT(*) AS total FROM nx_nfts WHERE owner_id = $1`,
          [req.user.id]
        )
      ]);

    res.json({
      success: true,
      user: publicUser(req.user),
      wallet: walletShape(walletResult.rows[0] || {}),
      deposits: {
        total: Number(deposits.rows[0].total),
        pending: Number(deposits.rows[0].pending)
      },
      withdrawals: {
        total: Number(withdrawals.rows[0].total),
        pending: Number(withdrawals.rows[0].pending)
      },
      orders: {
        total: Number(orders.rows[0].total),
        total_amount: Number(orders.rows[0].total_amount)
      },
      nfts: { total: Number(nfts.rows[0].total) }
    });
  })
);

/* ============================================================
   DEPOSITS
   ============================================================ */

app.post(
  "/api/deposit",
  authenticateToken,
  asyncHandler(async (req, res) => {
    const amount = positiveAmount(req.body.amount_usdt || req.body.amount);
    const txid = cleanText(req.body.transaction_hash || req.body.txid, 180);

    if (!amount || !txid) {
      return res.status(400).json({
        success: false,
        message: "Valid amount and transaction hash are required."
      });
    }

    const minimum = Number(await getSetting("minimum_deposit", "100"));

    if (amount < minimum) {
      return res.status(400).json({
        success: false,
        message: `Minimum deposit is ${minimum} USDT.`
      });
    }

    const duplicate = await pool.query(
      `SELECT id FROM nx_deposits WHERE transaction_hash = $1 LIMIT 1`,
      [txid]
    );

    if (duplicate.rows.length) {
      return res.status(409).json({
        success: false,
        message: "This transaction hash has already been submitted."
      });
    }

    const network = await getSetting("deposit_network", "TRC20");

    const result = await pool.query(
      `INSERT INTO nx_deposits
         (user_id, amount, network, transaction_hash, status)
       VALUES ($1, $2, $3, $4, 'pending')
       RETURNING *`,
      [req.user.id, amount, network, txid]
    );

    await addTransaction(
      pool,
      req.user.id,
      "deposit_request",
      amount,
      "pending",
      "Deposit request submitted (USDT).",
      String(result.rows[0].id)
    );

    res.status(201).json({
      success: true,
      message: "Deposit request submitted for admin verification.",
      deposit: result.rows[0]
    });
  })
);

app.get(
  "/api/deposits",
  authenticateToken,
  asyncHandler(async (req, res) => {
    const { limit, offset, page } = pagination(req);

    const result = await pool.query(
      `SELECT d.*,
              d.amount AS amount_usdt,
              d.transaction_hash AS txid
       FROM nx_deposits d
       WHERE d.user_id = $1
       ORDER BY d.created_at DESC
       LIMIT $2 OFFSET $3`,
      [req.user.id, limit, offset]
    );

    res.json({
      success: true,
      page,
      deposits: result.rows,
      requests: result.rows
    });
  })
);

async function reviewDeposit(req, res) {
  const depositId = Number(req.params.id);
  const action = String(req.body.action || req.body.status || "").toLowerCase();
  const note = cleanText(req.body.admin_note || req.body.note, 500);

  if (!Number.isSafeInteger(depositId) || depositId <= 0) {
    return res.status(400).json({
      success: false,
      message: "Invalid deposit ID."
    });
  }

  if (!["approve", "approved", "reject", "rejected"].includes(action)) {
    return res.status(400).json({
      success: false,
      message: "Action must be approve or reject."
    });
  }

  const approving = action === "approve" || action === "approved";

  const deposit = await withTransaction(async client => {
    const found = await client.query(
      `SELECT * FROM nx_deposits WHERE id = $1 FOR UPDATE`,
      [depositId]
    );

    if (!found.rows.length) throw new Error("Deposit not found.");

    const row = found.rows[0];

    if (row.status !== "pending") {
      throw new Error("This deposit has already been reviewed.");
    }

    if (!approving) {
      const updated = await client.query(
        `UPDATE nx_deposits
         SET status = 'rejected',
             admin_note = $2,
             reviewed_by = $3,
             reviewed_at = NOW()
         WHERE id = $1
         RETURNING *`,
        [depositId, note, req.user.id]
      );

      await addTransaction(
        client,
        row.user_id,
        "deposit",
        row.amount,
        "rejected",
        note || "Deposit request rejected.",
        String(depositId)
      );

      return updated.rows[0];
    }

    const rate = Number(await getSetting("token_rate", "1", client));

    if (!Number.isFinite(rate) || rate <= 0) {
      throw new Error("Invalid coin conversion rate.");
    }

    const coinAmount = Number((Number(row.amount) * rate).toFixed(2));

    await getWallet(client, row.user_id);

    await client.query(
      `UPDATE nx_wallets
       SET balance = balance + $2,
           total_deposit = total_deposit + $2,
           updated_at = NOW()
       WHERE user_id = $1`,
      [row.user_id, coinAmount]
    );

    await client.query(
      `UPDATE nx_deposits
       SET status = 'approved',
           coin_amount = $2,
           unlocked_coins = $2,
           locked_coins = 0,
           reviewed_by = $3,
           reviewed_at = NOW(),
           admin_note = $4
       WHERE id = $1`,
      [depositId, coinAmount, req.user.id, note]
    );

    await addLedger(
      client,
      row.user_id,
      "deposit",
      coinAmount,
      "in",
      String(depositId),
      "Deposit approved"
    );

    await addTransaction(
      client,
      row.user_id,
      "deposit",
      coinAmount,
      "approved",
      "Deposit approved and credited.",
      String(depositId)
    );

    return { ...row, status: "approved", coin_amount: coinAmount };
  });

  res.json({
    success: true,
    message: approving ? "Deposit approved and credited." : "Deposit rejected.",
    deposit
  });
}

app.patch(
  "/api/admin/deposits/:id/review",
  authenticateToken,
  requireAdmin,
  asyncHandler(reviewDeposit)
);

app.patch(
  "/api/admin/deposits/:id/approve",
  authenticateToken,
  requireAdmin,
  asyncHandler((req, res) => {
    req.body.action = "approve";
    return reviewDeposit(req, res);
  })
);

app.patch(
  "/api/admin/deposits/:id/reject",
  authenticateToken,
  requireAdmin,
  asyncHandler((req, res) => {
    req.body.action = "reject";
    return reviewDeposit(req, res);
  })
);

/* ============================================================
   WITHDRAWALS
   ============================================================ */

app.post(
  "/api/withdraw",
  authenticateToken,
  asyncHandler(async (req, res) => {
    const amount = positiveAmount(
      req.body.amount_coins || req.body.amount || req.body.amount_usdt
    );
    const address = cleanText(req.body.wallet_address || req.body.address, 250);

    if (!amount || !address) {
      return res.status(400).json({
        success: false,
        message: "Valid amount and wallet address are required."
      });
    }

    const minimum = Number(await getSetting("minimum_withdrawal", "50"));

    if (amount < minimum) {
      return res.status(400).json({
        success: false,
        message: `Minimum withdrawal is ${minimum} coins.`
      });
    }

    const withdrawal = await withTransaction(async client => {
      const wallet = await getWallet(client, req.user.id);

      if (Number(wallet.balance) < amount) {
        throw new Error("Insufficient available coin balance.");
      }

      const recent = await client.query(
        `SELECT id FROM nx_withdrawals
         WHERE user_id = $1
           AND created_at > NOW() - INTERVAL '24 hours'
           AND status IN ('pending', 'approved', 'paid')
         LIMIT 1`,
        [req.user.id]
      );

      if (recent.rows.length) {
        throw new Error("Only one withdrawal request is allowed within 24 hours.");
      }

      await client.query(
        `UPDATE nx_wallets
         SET balance = balance - $2, updated_at = NOW()
         WHERE user_id = $1`,
        [req.user.id, amount]
      );

      const inserted = await client.query(
        `INSERT INTO nx_withdrawals
           (user_id, amount, wallet_address, network, status)
         VALUES ($1, $2, $3, $4, 'pending')
         RETURNING *`,
        [
          req.user.id,
          amount,
          address,
          await getSetting("deposit_network", "TRC20", client)
        ]
      );

      await addLedger(
        client,
        req.user.id,
        "withdrawal_hold",
        amount,
        "out",
        String(inserted.rows[0].id),
        "Withdrawal requested; balance reserved"
      );

      await addTransaction(
        client,
        req.user.id,
        "withdrawal",
        amount,
        "pending",
        "Withdrawal request submitted; amount reserved.",
        String(inserted.rows[0].id)
      );

      return inserted.rows[0];
    });

    res.status(201).json({
      success: true,
      message: "Withdrawal request submitted for manual review.",
      withdrawal
    });
  })
);

app.get(
  "/api/withdrawals",
  authenticateToken,
  asyncHandler(async (req, res) => {
    const { limit, offset, page } = pagination(req);

    const result = await pool.query(
      `SELECT w.*,
              w.wallet_address AS address,
              w.amount AS amount_coins
       FROM nx_withdrawals w
       WHERE w.user_id = $1
       ORDER BY w.created_at DESC
       LIMIT $2 OFFSET $3`,
      [req.user.id, limit, offset]
    );

    res.json({
      success: true,
      page,
      withdrawals: result.rows,
      requests: result.rows
    });
  })
);

async function reviewWithdrawal(req, res) {
  const id = Number(req.params.id);
  const action = String(req.body.action || req.body.status || "").toLowerCase();
  const note = cleanText(req.body.admin_note || req.body.note, 500);
  const txid = cleanText(req.body.transaction_hash || req.body.txid, 180);

  if (!Number.isSafeInteger(id) || id <= 0) {
    return res.status(400).json({
      success: false,
      message: "Invalid withdrawal ID."
    });
  }

  if (!["approve", "approved", "reject", "rejected", "paid"].includes(action)) {
    return res.status(400).json({
      success: false,
      message: "Invalid withdrawal action."
    });
  }

  const result = await withTransaction(async client => {
    const found = await client.query(
      `SELECT * FROM nx_withdrawals WHERE id = $1 FOR UPDATE`,
      [id]
    );

    if (!found.rows.length) throw new Error("Withdrawal not found.");

    const withdrawal = found.rows[0];

    if (action === "reject" || action === "rejected") {
      if (withdrawal.status !== "pending") {
        throw new Error("This withdrawal has already been reviewed.");
      }

      await client.query(
        `UPDATE nx_wallets
         SET balance = balance + $2, updated_at = NOW()
         WHERE user_id = $1`,
        [withdrawal.user_id, withdrawal.amount]
      );

      await client.query(
        `UPDATE nx_withdrawals
         SET status = 'rejected',
             admin_note = $2,
             reviewed_by = $3,
             reviewed_at = NOW()
         WHERE id = $1`,
        [id, note, req.user.id]
      );

      await addLedger(
        client,
        withdrawal.user_id,
        "withdrawal_refund",
        withdrawal.amount,
        "in",
        String(id),
        "Withdrawal rejected; balance restored"
      );

      await addTransaction(
        client,
        withdrawal.user_id,
        "withdrawal",
        withdrawal.amount,
        "rejected",
        note || "Withdrawal rejected; reserved balance restored.",
        String(id)
      );

      return { ...withdrawal, status: "rejected" };
    }

    if (action === "paid") {
      if (withdrawal.status !== "approved") {
        throw new Error("Only an approved withdrawal can be marked paid.");
      }

      if (!txid) {
        throw new Error("Enter the external payment transaction hash before marking paid.");
      }

      await client.query(
        `UPDATE nx_withdrawals
         SET status = 'paid',
             transaction_hash = $2,
             admin_note = $3,
             reviewed_by = $4,
             reviewed_at = NOW()
         WHERE id = $1`,
        [id, txid, note, req.user.id]
      );

      await client.query(
        `UPDATE nx_wallets
         SET total_withdrawal = total_withdrawal + $2, updated_at = NOW()
         WHERE user_id = $1`,
        [withdrawal.user_id, withdrawal.amount]
      );

      await addLedger(
        client,
        withdrawal.user_id,
        "withdrawal_paid",
        withdrawal.amount,
        "out",
        txid,
        "Withdrawal paid externally"
      );

      await addTransaction(
        client,
        withdrawal.user_id,
        "withdrawal",
        withdrawal.amount,
        "paid",
        "Admin confirmed external withdrawal payment.",
        txid
      );

      return { ...withdrawal, status: "paid", transaction_hash: txid };
    }

    if (withdrawal.status !== "pending") {
      throw new Error("This withdrawal has already been reviewed.");
    }

    await client.query(
      `UPDATE nx_withdrawals
       SET status = 'approved',
           admin_note = $2,
           reviewed_by = $3,
           reviewed_at = NOW()
       WHERE id = $1`,
      [id, note, req.user.id]
    );

    await addTransaction(
      client,
      withdrawal.user_id,
      "withdrawal",
      withdrawal.amount,
      "approved",
      "Withdrawal approved; awaiting manual external payment.",
      String(id)
    );

    return { ...withdrawal, status: "approved" };
  });

  res.json({
    success: true,
    message: "Withdrawal review completed.",
    withdrawal: result
  });
}

app.patch(
  "/api/admin/withdrawals/:id/review",
  authenticateToken,
  requireAdmin,
  asyncHandler(reviewWithdrawal)
);

app.patch(
  "/api/admin/withdrawals/:id/approve",
  authenticateToken,
  requireAdmin,
  asyncHandler((req, res) => {
    req.body.action = "approve";
    return reviewWithdrawal(req, res);
  })
);

app.patch(
  "/api/admin/withdrawals/:id/reject",
  authenticateToken,
  requireAdmin,
  asyncHandler((req, res) => {
    req.body.action = "reject";
    return reviewWithdrawal(req, res);
  })
);

/* ============================================================
   TRANSACTIONS
   ============================================================ */

app.get(
  "/api/transactions",
  authenticateToken,
  asyncHandler(async (req, res) => {
    const { limit, offset, page } = pagination(req, 200, 500);

    const result = await pool.query(
      `SELECT * FROM nx_transactions
       WHERE user_id = $1
       ORDER BY created_at DESC
       LIMIT $2 OFFSET $3`,
      [req.user.id, limit, offset]
    );

    res.json({
      success: true,
      page,
      transactions: result.rows
    });
  })
);

/* ============================================================
   NFT MARKETPLACE
   ============================================================ */

app.get(
  "/api/nfts",
  asyncHandler(async (req, res) => {
    const { limit, offset, page } = pagination(req, 200, 500);

    const result = await pool.query(
      `SELECT n.*, u.name AS seller_name
       FROM nx_nfts n
       LEFT JOIN nx_users u ON u.id = n.owner_id
       WHERE n.status = 'available'
       ORDER BY n.created_at DESC
       LIMIT $1 OFFSET $2`,
      [limit, offset]
    );

    res.json({
      success: true,
      page,
      nfts: result.rows,
      items: result.rows
    });
  })
);

app.post(
  "/api/nfts",
  authenticateToken,
  asyncHandler(async (req, res) => {
    const title = cleanText(req.body.title, 180);
    const description = cleanText(req.body.description, 5000);
    const imageUrl = cleanText(req.body.image_url || req.body.image, 1000);
    const price = positiveAmount(req.body.price || req.body.price_coins);

    if (!title || !price) {
      return res.status(400).json({
        success: false,
        message: "NFT title and a valid price are required."
      });
    }

    if (imageUrl && !/^https?:\/\/\S+$/i.test(imageUrl)) {
      return res.status(400).json({
        success: false,
        message: "Image must be a valid HTTP or HTTPS URL."
      });
    }

    const result = await pool.query(
      `INSERT INTO nx_nfts
         (title, description, image_url, price, status, owner_id)
       VALUES ($1, $2, $3, $4, 'available', $5)
       RETURNING *`,
      [title, description, imageUrl, price, req.user.id]
    );

    res.status(201).json({
      success: true,
      message: "NFT listing created.",
      nft: result.rows[0]
    });
  })
);

app.post(
  "/api/nfts/:id/buy",
  authenticateToken,
  asyncHandler(async (req, res) => {
    const nftId = Number(req.params.id);

    if (!Number.isSafeInteger(nftId) || nftId <= 0) {
      return res.status(400).json({
        success: false,
        message: "Invalid NFT ID."
      });
    }

    const order = await withTransaction(async client => {
      const nftResult = await client.query(
        `SELECT * FROM nx_nfts WHERE id = $1 FOR UPDATE`,
        [nftId]
      );

      if (!nftResult.rows.length) throw new Error("NFT not found.");

      const nft = nftResult.rows[0];

      if (nft.status !== "available") {
        throw new Error("This NFT is no longer available.");
      }

      if (Number(nft.owner_id) === Number(req.user.id)) {
        throw new Error("You cannot purchase your own NFT.");
      }

      const buyerWallet = await getWallet(client, req.user.id);
      const price = Number(nft.price);

      if (Number(buyerWallet.balance) < price) {
        throw new Error("Insufficient available coin balance.");
      }

      const feeRate = Number(
        await getSetting("platform_fee_percent", "3", client)
      );

      if (!Number.isFinite(feeRate) || feeRate < 0 || feeRate > 100) {
        throw new Error("Invalid marketplace fee.");
      }

      const fee = Number((price * feeRate / 100).toFixed(2));
      const sellerAmount = Number((price - fee).toFixed(2));

      await client.query(
        `UPDATE nx_wallets
         SET balance = balance - $2, updated_at = NOW()
         WHERE user_id = $1`,
        [req.user.id, price]
      );

      if (nft.owner_id) {
        await client.query(
          `UPDATE nx_wallets
           SET balance = balance + $2,
               total_earning = total_earning + $2,
               updated_at = NOW()
           WHERE user_id = $1`,
          [nft.owner_id, sellerAmount]
        );
      }

      await client.query(
        `UPDATE nx_nfts
         SET owner_id = $2, status = 'available'
         WHERE id = $1`,
        [nft.id, req.user.id]
      );

      const orderResult = await client.query(
        `INSERT INTO nx_orders
           (buyer_id, seller_id, nft_id, amount, platform_fee, status)
         VALUES ($1, $2, $3, $4, $5, 'completed')
         RETURNING *`,
        [req.user.id, nft.owner_id, nft.id, price, fee]
      );

      const orderId = String(orderResult.rows[0].id);

      await addLedger(
        client,
        req.user.id,
        "nft_purchase",
        price,
        "out",
        orderId,
        `Purchased NFT: ${nft.title}`
      );

      if (nft.owner_id) {
        await addLedger(
          client,
          nft.owner_id,
          "nft_sale",
          sellerAmount,
          "in",
          orderId,
          `Sold NFT: ${nft.title}`
        );
      }

      if (fee > 0) {
        await client.query(
          `UPDATE nx_treasury
           SET fee_balance = fee_balance + $1, updated_at = NOW()
           WHERE id = 1`,
          [fee]
        );

        await addLedger(
          client,
          null,
          "marketplace_fee",
          fee,
          "internal",
          orderId,
          `Marketplace fee on NFT #${nft.id}`
        );
      }

      await addTransaction(
        client,
        req.user.id,
        "nft_purchase",
        price,
        "completed",
        `Purchased NFT: ${nft.title}`,
        orderId
      );

      if (nft.owner_id) {
        await addTransaction(
          client,
          nft.owner_id,
          "nft_sale",
          sellerAmount,
          "completed",
          `NFT sold: ${nft.title}`,
          orderId
        );
      }

      return {
        ...orderResult.rows[0],
        nft_title: nft.title,
        seller_amount: sellerAmount,
        platform_fee: fee
      };
    });

    res.json({
      success: true,
      message: "NFT purchased successfully.",
      order
    });
  })
);

app.post(
  "/api/marketplace/buy/:id",
  authenticateToken,
  asyncHandler(async (req, res, next) => {
    req.url = `/api/nfts/${encodeURIComponent(req.params.id)}/buy`;
    return app._router.handle(req, res, next);
  })
);

/* ============================================================
   ORDERS
   ============================================================ */

app.get(
  "/api/orders",
  authenticateToken,
  asyncHandler(async (req, res) => {
    const { limit, offset, page } = pagination(req);

    const result = await pool.query(
      `SELECT o.*,
              n.title AS nft_title,
              n.image_url,
              buyer.name AS buyer_name,
              buyer.email AS buyer_email,
              seller.name AS seller_name,
              seller.email AS seller_email,
              o.amount AS price_usdt,
              o.platform_fee AS commission_usdt
       FROM nx_orders o
       LEFT JOIN nx_nfts n ON n.id = o.nft_id
       LEFT JOIN nx_users buyer ON buyer.id = o.buyer_id
       LEFT JOIN nx_users seller ON seller.id = o.seller_id
       WHERE o.buyer_id = $1 OR o.seller_id = $1
       ORDER BY o.created_at DESC
       LIMIT $2 OFFSET $3`,
      [req.user.id, limit, offset]
    );

    res.json({
      success: true,
      page,
      orders: result.rows
    });
  })
);

/* ============================================================
   REFERRALS
   ============================================================ */

app.get(
  "/api/referrals",
  authenticateToken,
  asyncHandler(async (req, res) => {
    const referrals = await pool.query(
      `SELECT id, name, email, status, created_at
       FROM nx_users
       WHERE referred_by = $1
       ORDER BY created_at DESC`,
      [req.user.id]
    );

    const frontendUrl = String(
      await getSetting("frontend_url", "")
    ).replace(/\/+$/, "");

    const code = encodeURIComponent(req.user.referral_code);

    const rewardsEnabled =
      String(await getSetting("referrals_enabled", "false")) === "true";

    res.json({
      success: true,
      referral_code: req.user.referral_code,
      referral_link: frontendUrl
        ? `${frontendUrl}/#register?ref=${code}`
        : `/#register?ref=${code}`,
      total_referrals: referrals.rows.length,
      active_referrals: referrals.rows.filter(r => r.status === "active").length,
      referrals: referrals.rows,
      rewards_enabled: rewardsEnabled,
      commission_paid: 0,
      message: "Referral links work. No commission is paid on referrals."
    });
  })
);

/* ============================================================
   ADMIN — DASHBOARD
   ============================================================ */

app.get(
  "/api/admin/dashboard",
  authenticateToken,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const [users, deposits, withdrawals, nfts, orders, treasury, held] =
      await Promise.all([
        pool.query(
          `SELECT COUNT(*) AS total,
                  COUNT(*) FILTER (WHERE status = 'active') AS active
           FROM nx_users`
        ),
        pool.query(
          `SELECT COUNT(*) AS total,
                  COUNT(*) FILTER (WHERE status = 'pending') AS pending,
                  COALESCE(SUM(amount) FILTER (WHERE status = 'approved'), 0) AS approved_amount
           FROM nx_deposits`
        ),
        pool.query(
          `SELECT COUNT(*) AS total,
                  COUNT(*) FILTER (WHERE status = 'pending') AS pending,
                  COALESCE(SUM(amount) FILTER (WHERE status = 'paid'), 0) AS paid_amount
           FROM nx_withdrawals`
        ),
        pool.query(
          `SELECT COUNT(*) AS active FROM nx_nfts WHERE status = 'available'`
        ),
        pool.query(
          `SELECT COUNT(*) AS total,
                  COUNT(*) FILTER (WHERE status = 'completed') AS completed,
                  COALESCE(SUM(amount), 0) AS volume
           FROM nx_orders`
        ),
        pool.query(`SELECT * FROM nx_treasury WHERE id = 1`),
        pool.query(
          `SELECT COALESCE(SUM(balance), 0) AS user_coins FROM nx_wallets`
        )
      ]);

    const userCoins = Number(held.rows[0].user_coins);

    res.json({
      success: true,
      users: {
        total: Number(users.rows[0].total),
        active: Number(users.rows[0].active)
      },
      deposits: {
        total: Number(deposits.rows[0].total),
        pending: Number(deposits.rows[0].pending),
        approved_amount: Number(deposits.rows[0].approved_amount)
      },
      withdrawals: {
        total: Number(withdrawals.rows[0].total),
        pending: Number(withdrawals.rows[0].pending),
        paid_amount: Number(withdrawals.rows[0].paid_amount)
      },
      marketplace: {
        active_nfts: Number(nfts.rows[0].active)
      },
      orders: {
        total: Number(orders.rows[0].total),
        completed: Number(orders.rows[0].completed),
        volume: Number(orders.rows[0].volume)
      },
      treasury: {
        total_supply: TOTAL_COIN_SUPPLY,
        reserve_balance: Number((TOTAL_COIN_SUPPLY - userCoins).toFixed(2)),
        fee_balance: Number(treasury.rows[0]?.fee_balance || 0)
      },
      total_rewards_paid: 0,
      completed_orders: Number(orders.rows[0].completed)
    });
  })
);

/* ============================================================
   ADMIN — PENDING REQUESTS
   ============================================================ */

app.get(
  "/api/admin/requests",
  authenticateToken,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const [deposits, withdrawals] = await Promise.all([
      pool.query(
        `SELECT d.*, d.amount AS amount_usdt, d.transaction_hash AS txid,
                u.name AS user_name, u.email AS user_email
         FROM nx_deposits d
         JOIN nx_users u ON u.id = d.user_id
         WHERE d.status = 'pending'
         ORDER BY d.created_at ASC`
      ),
      pool.query(
        `SELECT w.*, w.wallet_address AS address, w.amount AS amount_coins,
                u.name AS user_name, u.email AS user_email
         FROM nx_withdrawals w
         JOIN nx_users u ON u.id = w.user_id
         WHERE w.status = 'pending'
         ORDER BY w.created_at ASC`
      )
    ]);

    res.json({
      success: true,
      deposits: {
        requests: deposits.rows,
        total: deposits.rows.length
      },
      withdrawals: {
        requests: withdrawals.rows,
        total: withdrawals.rows.length
      }
    });
  })
);

/* ============================================================
   ADMIN — DEPOSITS
   ============================================================ */

app.get(
  "/api/admin/deposits",
  authenticateToken,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const { limit, offset, page } = pagination(req);

    const result = await pool.query(
      `SELECT d.*, d.amount AS amount_usdt, d.transaction_hash AS txid,
              u.name AS user_name, u.email AS user_email
       FROM nx_deposits d
       JOIN nx_users u ON u.id = d.user_id
       ORDER BY d.created_at DESC
       LIMIT $1 OFFSET $2`,
      [limit, offset]
    );

    res.json({
      success: true,
      page,
      deposits: result.rows,
      requests: result.rows
    });
  })
);

/* ============================================================
   ADMIN — WITHDRAWALS
   ============================================================ */

app.get(
  "/api/admin/withdrawals",
  authenticateToken,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const { limit, offset, page } = pagination(req);

    const result = await pool.query(
      `SELECT w.*, w.wallet_address AS address, w.amount AS amount_coins,
              u.name AS user_name, u.email AS user_email
       FROM nx_withdrawals w
       JOIN nx_users u ON u.id = w.user_id
       ORDER BY w.created_at DESC
       LIMIT $1 OFFSET $2`,
      [limit, offset]
    );

    res.json({
      success: true,
      page,
      withdrawals: result.rows,
      requests: result.rows
    });
  })
);

/* ============================================================
   ADMIN — USERS
   ============================================================ */

app.get(
  "/api/admin/users",
  authenticateToken,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const { limit, offset, page } = pagination(req);

    const result = await pool.query(
      `SELECT u.id, u.name, u.name AS full_name, u.email, u.role, u.status,
              u.referral_code, u.created_at,
              COALESCE(w.balance, 0) AS balance,
              COALESCE(w.locked_balance, 0) AS locked_balance,
              COALESCE(w.total_deposit, 0) AS total_deposit
       FROM nx_users u
       LEFT JOIN nx_wallets w ON w.user_id = u.id
       ORDER BY u.created_at DESC
       LIMIT $1 OFFSET $2`,
      [limit, offset]
    );

    res.json({
      success: true,
      page,
      users: result.rows
    });
  })
);

app.patch(
  "/api/admin/users/:id/status",
  authenticateToken,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const id = Number(req.params.id);
    const status = String(req.body.status || "").toLowerCase();

    if (!Number.isSafeInteger(id) || id <= 0) {
      return res.status(400).json({
        success: false,
        message: "Invalid user ID."
      });
    }

    if (!["active", "suspended"].includes(status)) {
      return res.status(400).json({
        success: false,
        message: "Status must be active or suspended."
      });
    }

    if (Number(req.user.id) === id) {
      return res.status(400).json({
        success: false,
        message: "You cannot suspend your own account."
      });
    }

    const result = await pool.query(
      `UPDATE nx_users SET status = $2
       WHERE id = $1 AND role NOT IN ('admin', 'owner')
       RETURNING id, name, email, status`,
      [id, status]
    );

    if (!result.rows.length) {
      return res.status(404).json({
        success: false,
        message: "User not found or protected administrator account."
      });
    }

    if (status === "suspended") {
      await pool.query(`DELETE FROM nx_sessions WHERE user_id = $1`, [id]);
    }

    res.json({
      success: true,
      message: "User status updated.",
      user: result.rows[0]
    });
  })
);

/* ============================================================
   ADMIN — ORDERS
   ============================================================ */

app.get(
  "/api/admin/orders",
  authenticateToken,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const { limit, offset, page } = pagination(req);

    const result = await pool.query(
      `SELECT o.*, n.title AS nft_title,
              buyer.email AS buyer_email, seller.email AS seller_email,
              o.amount AS price_usdt, o.platform_fee AS commission_usdt
       FROM nx_orders o
       LEFT JOIN nx_nfts n ON n.id = o.nft_id
       LEFT JOIN nx_users buyer ON buyer.id = o.buyer_id
       LEFT JOIN nx_users seller ON seller.id = o.seller_id
       ORDER BY o.created_at DESC
       LIMIT $1 OFFSET $2`,
      [limit, offset]
    );

    res.json({
      success: true,
      page,
      orders: result.rows
    });
  })
);

/* ============================================================
   ADMIN — NFTs
   ============================================================ */

app.get(
  "/api/admin/nfts",
  authenticateToken,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const { limit, offset, page } = pagination(req);

    const result = await pool.query(
      `SELECT n.*, u.name AS owner_name, u.email AS owner_email
       FROM nx_nfts n
       LEFT JOIN nx_users u ON u.id = n.owner_id
       ORDER BY n.created_at DESC
       LIMIT $1 OFFSET $2`,
      [limit, offset]
    );

    res.json({
      success: true,
      page,
      nfts: result.rows
    });
  })
);

/* ============================================================
   ADMIN — TREASURY
   ============================================================ */

app.get(
  "/api/admin/treasury",
  authenticateToken,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const treasury = await pool.query(
      `SELECT * FROM nx_treasury WHERE id = 1`
    );

    const held = await pool.query(
      `SELECT COALESCE(SUM(balance), 0) AS user_coins FROM nx_wallets`
    );

    const userCoins = Number(held.rows[0].user_coins);

    res.json({
      success: true,
      treasury: {
        total_supply: TOTAL_COIN_SUPPLY,
        reserve_balance: Number((TOTAL_COIN_SUPPLY - userCoins).toFixed(2)),
        fee_balance: Number(treasury.rows[0]?.fee_balance || 0)
      },
      user_wallet_coins: userCoins,
      total_rewards_paid: 0
    });
  })
);

app.post(
  "/api/admin/treasury/add-reserve",
  authenticateToken,
  requireAdmin,
  asyncHandler(async (req, res) => {
    return res.status(400).json({
      success: false,
      message:
        "The coin supply is fixed at 1,000,000,000 and cannot be increased. New coins are never created."
    });
  })
);

/* ============================================================
   ADMIN — SETTINGS
   ============================================================ */

app.get(
  "/api/admin/settings",
  authenticateToken,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const result = await pool.query(
      `SELECT setting_key, setting_value FROM nx_settings ORDER BY setting_key`
    );

    const settings = {};
    for (const row of result.rows) {
      settings[row.setting_key] = row.setting_value;
    }

    res.json({ success: true, settings });
  })
);

app.patch(
  "/api/admin/settings",
  authenticateToken,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const body = req.body.settings || req.body;

    const numericKeys = [
      "minimum_deposit",
      "minimum_withdrawal",
      "token_rate",
      "platform_fee_percent",
      "daily_reward_rate",
      "referral_level_1",
      "referral_level_2",
      "referral_level_3"
    ];

    const booleanKeys = ["daily_rewards_enabled", "referrals_enabled"];
    const textKeys = ["deposit_address", "deposit_network", "frontend_url"];

    const updates = [];

    for (const [key, raw] of Object.entries(body)) {
      if (numericKeys.includes(key)) {
        const value = Number(raw);

        if (!Number.isFinite(value) || value < 0) {
          return res.status(400).json({
            success: false,
            message: `Invalid value for ${key}.`
          });
        }

        if (key === "token_rate" && value <= 0) {
          return res.status(400).json({
            success: false,
            message: "Token rate must be greater than zero."
          });
        }

        if (key === "platform_fee_percent" && value > 100) {
          return res.status(400).json({
            success: false,
            message: "Platform fee cannot exceed 100%."
          });
        }

        if (key === "daily_reward_rate" && value > 100) {
          return res.status(400).json({
            success: false,
            message: "Daily reward rate cannot exceed 100%."
          });
        }

        updates.push([key, String(value)]);
        continue;
      }

      if (booleanKeys.includes(key)) {
        if (![true, false, "true", "false"].includes(raw)) {
          return res.status(400).json({
            success: false,
            message: `Invalid boolean setting: ${key}.`
          });
        }

        updates.push([key, String(raw === true || raw === "true")]);
        continue;
      }

      if (textKeys.includes(key)) {
        const text = cleanText(raw, 1000);

        if (key === "frontend_url" && text) {
          try {
            const url = new URL(text);
            if (!["http:", "https:"].includes(url.protocol)) throw new Error();
          } catch {
            return res.status(400).json({
              success: false,
              message: "Frontend URL must be a valid HTTP or HTTPS URL."
            });
          }
        }

        updates.push([key, text]);
      }
    }

    await withTransaction(async client => {
      for (const [key, value] of updates) {
        await setSetting(client, key, value);
      }
    });

    res.json({
      success: true,
      message: "Settings updated.",
      updated: updates.map(item => item[0])
    });
  })
);

/* ============================================================
   HEALTH & ROOT
   ============================================================ */

app.get(
  "/api/health",
  asyncHandler(async (req, res) => {
    await pool.query("SELECT 1");

    res.json({
      success: true,
      status: "healthy",
      service: "NFT NEXUS BACKEND",
      database: "connected",
      timestamp: new Date().toISOString()
    });
  })
);

app.get("/", (req, res) => {
  res.json({
    success: true,
    message: "NFT NEXUS BACKEND IS RUNNING",
    version: "2.0.0"
  });
});

/* ============================================================
   404 & ERROR HANDLING
   ============================================================ */

app.use((req, res) => {
  res.status(404).json({
    success: false,
    message: "API route not found.",
    path: req.originalUrl
  });
});

app.use((error, req, res, next) => {
  if (res.headersSent) return next(error);

  if (error.type === "entity.parse.failed" || error instanceof SyntaxError) {
    return res.status(400).json({
      success: false,
      message: "Malformed JSON in request body."
    });
  }

  if (error.type === "entity.too.large") {
    return res.status(413).json({
      success: false,
      message: "Request body is too large."
    });
  }

  console.error("API error:", error.message);

  const message = String(error.message || "");

  let status = 500;

  if (message === "Invalid referral code.") status = 400;
  else if (message.includes("not found")) status = 404;
  else if (message.includes("already")) status = 409;
  else if (message.includes("Insufficient")) status = 400;
  else if (message.includes("Only one withdrawal")) status = 429;
  else if (message.includes("cannot purchase your own")) status = 400;
  else if (message.includes("no longer available")) status = 409;
  else if (message.includes("Invalid")) status = 400;

  res.status(status).json({
    success: false,
    message: status === 500 ? "Internal server error." : message
  });
});

/* ============================================================
   START
   ============================================================ */

async function startServer() {
  try {
    await initializeDatabase();

    const server = app.listen(PORT, () => {
      console.log("");
      console.log("======================================");
      console.log(" NFT NEXUS BACKEND IS RUNNING");
      console.log(` http://localhost:${PORT}`);
      console.log(" PostgreSQL connected");
      console.log("======================================");
      console.log("");
    });

    const shutdown = signal => {
      console.log(`${signal} received, shutting down.`);
      server.close(() => pool.end().then(() => process.exit(0)));
    };

    process.on("SIGTERM", () => shutdown("SIGTERM"));
    process.on("SIGINT", () => shutdown("SIGINT"));
  } catch (error) {
    console.error("Startup failed:", error);
    process.exit(1);
  }
}

startServer();
