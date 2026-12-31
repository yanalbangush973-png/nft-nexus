/* ============================================================
   NFT NEXUS — BACKEND  (matches app.js exactly)

   Every endpoint app.js calls exists here, with the exact
   response field names app.js reads.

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
const { verifyDeposit } = require("../nx-chains");
const path = require("path");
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
   STATIC FRONTEND
   Serves the folder one level up (index.html, app.js).
   ============================================================ */

app.use(express.static(path.join(__dirname, "..")));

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
   PASSWORD RESET
   ============================================================ */

app.post(
  "/api/auth/forgot-password",
  asyncHandler(async (req, res) => {
    const email = cleanText(req.body.email, 200).toLowerCase();

    if (!email) {
      return res.status(400).json({ success: false, message: "Email is required." });
    }

    const found = await pool.query(
      `SELECT id, name, email FROM nx_users WHERE LOWER(email) = $1 LIMIT 1`,
      [email]
    );

    if (!found.rows.length) {
      return res.json({
        success: true,
        message: "If that email is registered, a reset link has been sent."
      });
    }

    const user = found.rows[0];
    const token = crypto.randomBytes(32).toString("hex");

    await pool.query(
      `UPDATE nx_users
          SET reset_token = $2,
              reset_expires = NOW() + INTERVAL '30 minutes'
        WHERE id = $1`,
      [user.id, token]
    );

    const origin = process.env.APP_URL || `${req.protocol}://${req.get("host")}`;
    const link = `${origin}/#reset?token=${token}`;

      const gmailUser = process.env.GMAIL_USER;
    const gmailPass = process.env.GMAIL_APP_PASSWORD;

    if (!gmailUser || !gmailPass) {
      return res.status(500).json({ success: false, message: "Email service is not configured." });
    }

    const transporter = nodemailer.createTransport({
      service: "gmail",
      auth: { user: gmailUser, pass: gmailPass }
    });

    try {
      await transporter.sendMail({
        from: `"NFT Nexus" <${gmailUser}>`,
        to: user.email,
        subject: "Reset your NFT Nexus password",
        html: `
          <div style="font-family:Arial,sans-serif;max-width:520px;margin:0 auto">
            <h2>Reset your password</h2>
            <p>Hi ${user.name || "there"},</p>
            <p>Click the button below to set a new password. This link expires in 30 minutes.</p>
            <p style="margin:24px 0">
              <a href="${link}" style="background:#f5b301;color:#0b1220;padding:12px 22px;border-radius:8px;text-decoration:none;font-weight:bold">Reset Password</a>
            </p>
            <p style="color:#64748b;font-size:13px">If you did not request this, you can ignore this email.</p>
          </div>
        `
      });
    } catch (err) {
      console.error("Mail error:", err.message);
      return res.status(500).json({ success: false, message: "Could not send the reset email. Try again shortly." });
    }

    if (!mail.ok) {
      const err = await mail.text();
      console.error("Resend error:", err);
      return res.status(500).json({ success: false, message: "Could not send the reset email. Try again shortly." });
    }

    return res.json({
      success: true,
      message: "If that email is registered, a reset link has been sent."
    });
  })
);

app.post(
  "/api/auth/reset-password",
  asyncHandler(async (req, res) => {
    const token = cleanText(req.body.token, 200);
    const password = String(req.body.password || "");

    if (!token) {
      return res.status(400).json({ success: false, message: "Reset token is required." });
    }

    if (password.length < 8) {
      return res.status(400).json({ success: false, message: "Password must be at least 8 characters." });
    }

    const found = await pool.query(
      `SELECT id FROM nx_users
        WHERE reset_token = $1
          AND reset_expires > NOW()
        LIMIT 1`,
      [token]
    );

    if (!found.rows.length) {
      return res.status(400).json({ success: false, message: "This reset link is invalid or has expired." });
    }

    const passwordHash = await hashPassword(password);

    await pool.query(
      `UPDATE nx_users
          SET password_hash = $2,
              reset_token = NULL,
              reset_expires = NULL
        WHERE id = $1`,
      [found.rows[0].id, passwordHash]
    );

    return res.json({ success: true, message: "Password updated. You can now log in." });
  })
);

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
      network VARCHAR(30) NOT NULL DEFAULT 'TRC20',
      transaction_hash TEXT,
      status VARCHAR(20) NOT NULL DEFAULT 'pending',
      admin_note TEXT,
      coin_amount NUMERIC(24,2),
      unlocked_coins NUMERIC(24,2),
      locked_coins NUMERIC(24,2),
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
      status VARCHAR(20) NOT NULL DEFAULT 'pending',
      admin_note TEXT,
      transaction_hash TEXT,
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
      total_supply NUMERIC(24,2) NOT NULL DEFAULT 0,
      reserve_balance NUMERIC(24,2) NOT NULL DEFAULT 0,
      fee_balance NUMERIC(24,2) NOT NULL DEFAULT 0,
      initialized BOOLEAN NOT NULL DEFAULT FALSE,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);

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
    `INSERT INTO nx_treasury (id, total_supply, reserve_balance, initialized)
     VALUES (1, $1, $1, TRUE)
     ON CONFLICT (id) DO NOTHING`,
    [TOTAL_COIN_SUPPLY]
  );

  await pool.query(`DELETE FROM nx_sessions WHERE expires_at <= NOW()`);

  console.log("Database tables ready.");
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
    const [network, address, minDeposit, minWithdrawal, rate, fee,
           rewardRate, rewardsEnabled] = await Promise.all([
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
   WALLET & DASHBOARD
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

    const wallet = walletResult.rows[0] || {};

    res.json({
      success: true,
      user: publicUser(req.user),
      wallet: walletShape(wallet),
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
   DEPOSITS — BLOCKCHAIN VERIFIED
   ============================================================ */

app.get(
  "/api/deposits/config",
  authenticateToken,
  asyncHandler(async (req, res) => {
    const result = await pool.query(
      `SELECT network_code, display_name, token_symbol,
              treasury_address, explorer_url, confirmations_required
         FROM nx_networks
        WHERE is_enabled = TRUE
        ORDER BY network_code`
    );

    const minimum = Number(await getSetting("minimum_deposit", "100"));

    res.json({
      success: true,
      minimum_deposit: minimum,
      networks: result.rows.map(r => ({
        code: r.network_code,
        name: r.display_name,
        token: r.token_symbol,
        address: r.treasury_address,
        explorer: r.explorer_url,
        confirmations: r.confirmations_required
      }))
    });
  })
);
/* ---------- Deposit config ---------- */

app.get(
  "/api/deposits/config",
  authenticateToken,
  asyncHandler(async (req, res) => {
    const result = await pool.query(
      `SELECT network_code, display_name, token_symbol,
              treasury_address, explorer_url, confirmations_required
         FROM nx_networks
        WHERE is_enabled = TRUE
        ORDER BY network_code`
    );

    const minimum = Number(await getSetting("minimum_deposit", "100"));

    res.json({
      success: true,
      minimum_deposit: minimum,
      networks: result.rows.map(r => ({
        code: r.network_code,
        name: r.display_name,
        token: r.token_symbol,
        address: r.treasury_address,
        explorer: r.explorer_url,
        confirmations: r.confirmations_required
      }))
    });
  })
);

/* ---------- Core verification + credit ---------- */
/* ============================================================
   REWARDS — deposit bonus, referral bonus, membership upgrade
   ============================================================ */

async function nxSettingNumber(client, key, fallback = 0) {
  const r = await client.query(
    `SELECT setting_value FROM nx_settings WHERE setting_key = $1 LIMIT 1`,
    [key]
  );
  if (!r.rows.length) return fallback;
  const n = Number(r.rows[0].setting_value);
  return Number.isFinite(n) ? n : fallback;
}

async function nxSettingBool(client, key, fallback = false) {
  const r = await client.query(
    `SELECT setting_value FROM nx_settings WHERE setting_key = $1 LIMIT 1`,
    [key]
  );
  if (!r.rows.length) return fallback;
  const s = String(r.rows[0].setting_value).toLowerCase();
  return s === "true" || s === "1";
}

async function nxTeamStats(client, userId) {
  const direct = await client.query(
    `SELECT COUNT(*)::int AS total
       FROM nx_referral_tree
      WHERE referrer_id = $1`,
    [userId]
  );

  const volume = await client.query(
    `SELECT COALESCE(SUM(d.amount), 0) AS total
       FROM nx_deposits d
       JOIN nx_referral_tree t ON t.user_id = d.user_id
      WHERE t.referrer_id = $1
        AND d.status IN ('approved', 'credited')`,
    [userId]
  );

  return {
    direct: Number(direct.rows[0] && direct.rows[0].total || 0),
    volume: Number(volume.rows[0] && volume.rows[0].total || 0)
  };
}

async function nxGrantUpgradeGift(client, userId, level) {
  const enabled = await nxSettingBool(client, "upgrade_gifts_enabled", false);
  if (!enabled) return null;

  const r = await client.query(
    `SELECT gift_coins, gift_label
       FROM nx_upgrade_gifts
      WHERE level = $1 AND active = TRUE
      LIMIT 1`,
    [level]
  );
  if (!r.rows.length) return null;

  const coins = Number(r.rows[0].gift_coins || 0);
  if (coins <= 0) return null;

  await getWallet(client, userId);

  await client.query(
    `UPDATE nx_wallets
        SET balance = balance + $2, updated_at = NOW()
      WHERE user_id = $1`,
    [userId, coins]
  );

  await addLedger(
    client, userId, "upgrade_gift", coins, "in",
    "LV" + level, "Membership upgrade gift (LV" + level + ")"
  );

  await addTransaction(
    client, userId, "upgrade_gift", coins, "approved",
    "Membership upgrade gift (LV" + level + ")", "LV" + level
  );

  return { coins: coins, label: r.rows[0].gift_label || null };
}

async function nxEvaluateMembershipUpgrade(client, userId) {
  const membership = await client.query(
    `SELECT level FROM nx_user_memberships WHERE user_id = $1 LIMIT 1`,
    [userId]
  );

  const currentLevel = Number(
    membership.rows[0] && membership.rows[0].level || 1
  );

  const stats = await nxTeamStats(client, userId);

  const levels = await client.query(
    `SELECT level, required_direct, required_volume
       FROM nx_membership_levels
      ORDER BY level ASC`
  );

  let target = currentLevel;

  for (const row of levels.rows) {
    const lvl = Number(row.level);
    if (lvl <= target) continue;

    const needDirect = Number(row.required_direct || 0);
    const needVolume = Number(row.required_volume || 0);

    if (stats.direct >= needDirect && stats.volume >= needVolume) {
      target = lvl;
    }
  }

  if (target <= currentLevel) {
    return { upgraded: false, level: currentLevel, stats: stats };
  }

  await client.query(
    `UPDATE nx_user_memberships SET level = $2 WHERE user_id = $1`,
    [userId, target]
  );

  const gift = await nxGrantUpgradeGift(client, userId, target);

  return {
    upgraded: true,
    from: currentLevel,
    to: target,
    gift: gift,
    stats: stats
  };
}

async function nxCalculateDepositBonus(client, userId, amount) {
  const enabled = await nxSettingBool(client, "deposit_bonus_enabled", false);
  if (!enabled) return 0;

  const membership = await client.query(
    `SELECT level FROM nx_user_memberships WHERE user_id = $1 LIMIT 1`,
    [userId]
  );
  const level = Number(membership.rows[0] && membership.rows[0].level || 1);

  const r = await client.query(
    `SELECT bonus_percent, min_amount, max_bonus
       FROM nx_deposit_bonus_rules
      WHERE active = TRUE
        AND (level IS NULL OR level = $1)
        AND min_amount <= $2
      ORDER BY level NULLS LAST, bonus_percent DESC
      LIMIT 1`,
    [level, amount]
  );

  if (!r.rows.length) return 0;

  const pct = Number(r.rows[0].bonus_percent || 0);
  let bonus = Math.round(amount * pct) / 100;

  const maxBonus = r.rows[0].max_bonus;
  if (maxBonus !== null && maxBonus !== undefined) {
    bonus = Math.min(bonus, Number(maxBonus));
  }

  return Math.round(bonus * 100) / 100;
}

async function nxGrantReferralBonus(client, referredUserId, depositId, amount) {
  const enabled = await nxSettingBool(client, "referral_bonus_enabled", false);
  if (!enabled) return null;

  const tree = await client.query(
    `SELECT referrer_id FROM nx_referral_tree WHERE user_id = $1 LIMIT 1`,
    [referredUserId]
  );
  if (!tree.rows.length) return null;

  const referrerId = tree.rows[0].referrer_id;
  if (!referrerId || String(referrerId) === String(referredUserId)) return null;

  const approved = await client.query(
    `SELECT COUNT(*)::int AS total
       FROM nx_deposits
      WHERE user_id = $1
        AND status IN ('approved', 'credited')`,
    [referredUserId]
  );
  if (Number(approved.rows[0] && approved.rows[0].total || 0) > 1) return null;

  const coins = await nxSettingNumber(client, "referral_bonus_coins", 0);
  if (coins <= 0) return null;

  const ins = await client.query(
    `INSERT INTO nx_referral_bonuses
       (referrer_id, referred_id, deposit_id, amount, reason, status)
     VALUES ($1, $2, $3, $4, 'first_deposit', 'pending')
     ON CONFLICT (referrer_id, referred_id, reason) DO NOTHING
     RETURNING id`,
    [referrerId, referredUserId, depositId, coins]
  );

  if (!ins.rows.length) return null;

  return { referrerId: referrerId, coins: coins, bonusId: ins.rows[0].id };
}
/* ============================================================
   CAMPAIGN — referral activation rewards
   ============================================================ */

async function nxCreateCampaignReward(
  client,
  referredUserId,
  depositId,
  fundingAmount
) {
  const enabled = await nxSettingBool(client, "campaign_enabled", true);
  if (!enabled) return null;

  const camp = await client.query(
    `SELECT * FROM nx_campaigns
      WHERE kind = 'referral_activation'
        AND active = TRUE
        AND NOW() BETWEEN starts_at AND ends_at
      ORDER BY id DESC
      LIMIT 1`
  );
  if (!camp.rows.length) return null;

  const campaign = camp.rows[0];

  const tree = await client.query(
    `SELECT referrer_id FROM nx_referral_tree WHERE user_id = $1 LIMIT 1`,
    [referredUserId]
  );
  if (!tree.rows.length) return null;

  const inviterId = tree.rows[0].referrer_id;
  if (!inviterId || String(inviterId) === String(referredUserId)) return null;

  const approved = await client.query(
    `SELECT COUNT(*)::int AS total
       FROM nx_deposits
      WHERE user_id = $1
        AND status IN ('approved', 'credited')`,
    [referredUserId]
  );
  if (Number(approved.rows[0] && approved.rows[0].total || 0) > 1) return null;

  const tier = await client.query(
    `SELECT id, min_funding, bonus_amount
       FROM nx_campaign_tiers
      WHERE campaign_id = $1
        AND active = TRUE
        AND min_funding <= $2
      ORDER BY min_funding DESC
      LIMIT 1`,
    [campaign.id, fundingAmount]
  );
  if (!tier.rows.length) return null;

  const t = tier.rows[0];

  const ins = await client.query(
    `INSERT INTO nx_campaign_rewards
       (campaign_id, tier_id, inviter_id, referred_id, deposit_id,
        funding_amount, bonus_amount, status)
     VALUES ($1, $2, $3, $4, $5, $6, $7, 'pending')
     ON CONFLICT (campaign_id, referred_id) DO NOTHING
     RETURNING id`,
    [
      campaign.id,
      t.id,
      inviterId,
      referredUserId,
      depositId,
      fundingAmount,
      t.bonus_amount
    ]
  );

  if (!ins.rows.length) return null;

  return {
    rewardId: ins.rows[0].id,
    inviterId: inviterId,
    bonus: Number(t.bonus_amount),
    tier: Number(t.min_funding)
  };
}

async function verifyAndCreditDeposit(client, depositId, userId, txHash) {
  txHash = String(txHash || "").trim();

  if (!txHash || /^(null|undefined|none|0x?0*)$/i.test(txHash)) {
    throw new Error(
      "Invalid transaction hash. Please paste the real TxID from your wallet."
    );
  }

  if (txHash.length < 32) {
    throw new Error(
      "Transaction hash is too short. Please paste the complete TxID."
    );
  }

  const found = await client.query(

    `SELECT * FROM nx_deposits
      WHERE id = $1 AND user_id = $2
      FOR UPDATE`,
    [depositId, userId]
  );

  if (!found.rows.length) throw new Error("Deposit not found.");

  const dep = found.rows[0];

  if (["credited", "rejected"].includes(dep.status)) {
    throw new Error(`This deposit is already ${dep.status}.`);
  }

  const dup = await client.query(
    `SELECT id FROM nx_deposits
      WHERE network = $1
        AND transaction_hash = $2
        AND id <> $3
      LIMIT 1`,
    [dep.network, txHash, depositId]
  );

  if (dup.rows.length) {
    throw new Error("This transaction hash has already been used.");
  }

  const netRow = await client.query(
    `SELECT * FROM nx_networks WHERE network_code = $1 LIMIT 1`,
    [dep.network]
  );

  if (!netRow.rows.length) throw new Error("Network configuration missing.");

   const n = netRow.rows[0];

  if (n.network_code === "TRC20" && !/^[0-9a-f]{64}$/i.test(txHash)) {
    throw new Error(
      "Invalid TRC20 transaction hash. It must be 64 hexadecimal characters."
    );
  }

  if (n.network_code === "BEP20" && !/^0x[0-9a-f]{64}$/i.test(txHash)) {
    throw new Error(
      "Invalid BEP20 transaction hash. It must start with 0x and be 66 characters."
    );
  }

  await client.query(
    `UPDATE nx_deposits
        SET transaction_hash = $2,

            status = 'verifying',
            verification_message = NULL
      WHERE id = $1`,
    [depositId, txHash]
  );

  let check;

  try {
    check = await verifyDeposit({
      network: n.network_code,
      txHash,
      treasuryAddress: n.treasury_address,
      tokenContract: n.token_contract,
      minAmount: Number(dep.requested_amount || dep.amount),
      confirmationsRequired: Number(n.confirmations_required || 19)
    });
  } catch (err) {
    await client.query(
      `UPDATE nx_deposits
          SET status = 'submitted',
              verification_message = $2
        WHERE id = $1`,
      [depositId, `Provider error: ${err.message}`]
    );

    throw new Error(
      "Blockchain provider is unavailable. Please try again shortly."
    );
  }

  if (!check.ok) {
    if (check.retry) {
      await client.query(
        `UPDATE nx_deposits
            SET status = 'submitted',
                confirmations = $2,
                verification_message = $3
          WHERE id = $1`,
        [depositId, check.confirmations || 0, check.reason]
      );

      return { status: "submitted", message: check.reason };
    }

    if (check.review) {
      await client.query(
        `UPDATE nx_deposits
            SET status = 'verifying',
                received_amount = $2,
                confirmations = $3,
                verification_message = $4
          WHERE id = $1`,
        [depositId, check.received || 0, check.confirmations || 0, check.reason]
      );

      return { status: "verifying", message: check.reason };
    }

    await client.query(
      `UPDATE nx_deposits
          SET status = 'rejected',
              verification_message = $2
        WHERE id = $1`,
      [depositId, check.reason]
    );

    throw new Error(check.reason);
  }

  const received = Number(check.amount);
  const rate = Number(await getSetting("token_rate", "1", client));

  if (!Number.isFinite(rate) || rate <= 0) {
    throw new Error("Invalid coin conversion rate.");
  }

  const coinAmount = Number((received * rate).toFixed(2));

  await getWallet(client, userId);

  await client.query(
    `UPDATE nx_wallets
        SET balance = balance + $2,
            total_deposit = total_deposit + $2,
            updated_at = NOW()
      WHERE user_id = $1`,
    [userId, coinAmount]
  );

  await client.query(
    `UPDATE nx_deposits
        SET status = 'credited',
            received_amount = $2,
            coin_amount = $3,
            unlocked_coins = $3,
            locked_coins = 0,
            transfer_event_index = $4,
            confirmations = $5,
            verified_at = NOW(),
            credited_at = NOW(),
            verification_message = NULL
      WHERE id = $1`,
    [depositId, received, coinAmount, check.eventIndex, check.confirmations]
  );

  await addLedger(
    client,
    userId,
    "deposit",
    coinAmount,
    "in",
    String(depositId),
    `Deposit credited (${n.network_code})`
  );

  await addTransaction(
    client,
    userId,
    "deposit",
    coinAmount,
    "approved",
    `Deposit credited via ${n.network_code}`,
    String(depositId)
  );

  /* ---------- REWARD HOOKS ---------- */
  let bonusCoins = 0;
  let referralBonus = null;
  let upgrade = null;
  let campaignReward = null;

  try {
    bonusCoins = await nxCalculateDepositBonus(client, userId, received);

    if (bonusCoins > 0) {
      await getWallet(client, userId);

      await client.query(
        `UPDATE nx_wallets
            SET balance = balance + $2, updated_at = NOW()
          WHERE user_id = $1`,
        [userId, bonusCoins]
      );

      await addLedger(
        client, userId, "deposit_bonus", bonusCoins, "in",
        String(depositId), "Deposit bonus"
      );
    }

    referralBonus = await nxGrantReferralBonus(
      client, userId, depositId, received
    );
    upgrade = await nxEvaluateMembershipUpgrade(client, userId);

    campaignReward = await nxCreateCampaignReward(
      client, userId, depositId, received
    );
  } catch (hookErr) {
    console.error("Reward hook error:", hookErr.message);
  }

   return {
    status: "credited",
    bonusCoins: bonusCoins,
    referralBonus: referralBonus,
    upgrade: upgrade,
    campaignReward: campaignReward,

    amount: received,
    coins: coinAmount,
    message: "Deposit verified and credited."
  };
}

/* ---------- Submit transaction hash ---------- */

app.post(
  "/api/deposits/:id/submit",
  authenticateToken,
  asyncHandler(async (req, res) => {
    const id = Number(req.params.id);
    const txHash = cleanText(
      req.body.transaction_hash || req.body.txid,
      200
    );

    if (!Number.isSafeInteger(id) || id <= 0) {
      return res.status(400).json({
        success: false,
        message: "Invalid deposit ID."
      });
    }

    if (!txHash) {
      return res.status(400).json({
        success: false,
        message: "Transaction hash is required."
      });
    }
    try {
      const result = await withTransaction(async client => {
        return verifyAndCreditDeposit(client, id, req.user.id, txHash);
      });

      return res.json({ success: true, ...result });
    } catch (err) {
      return res.status(400).json({
        success: false,
        message: err.message || "Verification failed."
      });
    }

  })
);

app.post(
  "/api/deposits",
  authenticateToken,
  asyncHandler(async (req, res) => {
    const network = cleanText(req.body.network, 20).toUpperCase();
    const amount = positiveAmount(req.body.amount);

    if (!network || !amount) {
      return res.status(400).json({
        success: false,
        message: "Network and amount are required."
      });
    }

    const minimum = Number(await getSetting("minimum_deposit", "100"));

    if (amount < minimum) {
      return res.status(400).json({
        success: false,
        message: `Minimum deposit is ${minimum} USDT.`
      });
    }

    const net = await pool.query(
      `SELECT * FROM nx_networks
        WHERE network_code = $1 AND is_enabled = TRUE
        LIMIT 1`,
      [network]
    );

    if (!net.rows.length) {
      return res.status(400).json({
        success: false,
        message: "This network is not available."
      });
    }

    const n = net.rows[0];
    const expiryHours = Number(await getSetting("deposit_expiry_hours", "24"));

    const inserted = await pool.query(
      `INSERT INTO nx_deposits
         (user_id, amount, network, token_symbol, requested_amount,
          receiving_address, status, expires_at)
       VALUES ($1, $2, $3, $4, $2, $5, 'pending',
               NOW() + ($6 || ' hours')::interval)
       RETURNING *`,
      [
        req.user.id,
        amount,
        n.network_code,
        n.token_symbol,
        n.treasury_address,
        String(expiryHours)
      ]
    );

    res.status(201).json({
      success: true,
      deposit: inserted.rows[0],
      payment: {
        network: n.network_code,
        network_name: n.display_name,
        address: n.treasury_address,
        amount,
        token: n.token_symbol,
        expires_at: inserted.rows[0].expires_at
      }
    });
  })
);

app.post(
  "/api/deposits/:id/submit",
  authenticateToken,
  asyncHandler(async (req, res) => {
    const id = Number(req.params.id);
    const txHash = cleanText(
      req.body.transaction_hash || req.body.txid,
      200
    );

    if (!Number.isSafeInteger(id) || id <= 0) {
      return res.status(400).json({
        success: false,
        message: "Invalid deposit ID."
      });
    }

    if (!txHash) {
      return res.status(400).json({
        success: false,
        message: "Transaction hash is required."
      });
    }

    const result = await withTransaction(async client => {
      const found = await client.query(
        `SELECT * FROM nx_deposits
          WHERE id = $1 AND user_id = $2
          FOR UPDATE`,
        [id, req.user.id]
      );

      if (!found.rows.length) throw new Error("Deposit not found.");

      const dep = found.rows[0];

      if (["credited", "rejected"].includes(dep.status)) {
        throw new Error(`This deposit is already ${dep.status}.`);
      }

      const dup = await client.query(
        `SELECT id FROM nx_deposits
          WHERE network = $1
            AND transaction_hash = $2
            AND id <> $3
          LIMIT 1`,
        [dep.network, txHash, id]
      );

      if (dup.rows.length) {
        throw new Error("This transaction hash has already been used.");
      }

      const netRow = await client.query(
        `SELECT * FROM nx_networks WHERE network_code = $1 LIMIT 1`,
        [dep.network]
      );

      if (!netRow.rows.length) throw new Error("Network configuration missing.");

      const n = netRow.rows[0];

      await client.query(
        `UPDATE nx_deposits
            SET transaction_hash = $2,
                status = 'verifying',
                verification_message = NULL
          WHERE id = $1`,
        [id, txHash]
      );

      let check;

      try {
        check = await verifyDeposit({
          network: n.network_code,
          txHash,
          treasuryAddress: n.treasury_address,
          tokenContract: n.token_contract,
          minAmount: Number(dep.requested_amount || dep.amount),
          confirmationsRequired: Number(n.confirmations_required || 19)
        });
      } catch (err) {
        await client.query(
          `UPDATE nx_deposits
              SET status = 'submitted',
                  verification_message = $2
            WHERE id = $1`,
          [id, `Provider error: ${err.message}`]
        );

        throw new Error(
          "Blockchain provider is unavailable. Please try again shortly."
        );
      }

      if (!check.ok) {
        if (check.retry) {
          await client.query(
            `UPDATE nx_deposits
                SET status = 'submitted',
                    confirmations = $2,
                    verification_message = $3
              WHERE id = $1`,
            [id, check.confirmations || 0, check.reason]
          );

          return { status: "submitted", message: check.reason };
        }

        if (check.review) {
          await client.query(
            `UPDATE nx_deposits
                SET status = 'verifying',
                    received_amount = $2,
                    confirmations = $3,
                    verification_message = $4
              WHERE id = $1`,
            [id, check.received || 0, check.confirmations || 0, check.reason]
          );

          return { status: "verifying", message: check.reason };
        }

        await client.query(
          `UPDATE nx_deposits
              SET status = 'rejected',
                  verification_message = $2
            WHERE id = $1`,
          [id, check.reason]
        );

        throw new Error(check.reason);
      }

      const creditAmount = Number(check.amount);

      await client.query(
        `UPDATE nx_deposits
            SET status = 'credited',
                received_amount = $2,
                transfer_event_index = $3,
                confirmations = $4,
                verified_at = NOW(),
                credited_at = NOW(),
                verification_message = NULL
          WHERE id = $1`,
        [id, creditAmount, check.eventIndex, check.confirmations]
      );

      await client.query(
        `UPDATE nx_wallets
            SET balance = balance + $2, updated_at = NOW()
          WHERE user_id = $1`,
        [req.user.id, creditAmount]
      );

      await addLedger(
        client,
        req.user.id,
        "deposit_credit",
        creditAmount,
        "in",
        String(id),
        `Deposit credited (${n.network_code})`
      );

      await addTransaction(
        client,
        req.user.id,
        "deposit",
        creditAmount,
        "completed",
        `Deposit credited via ${n.network_code}`,
        String(id)
      );

      return {
        status: "credited",
        amount: creditAmount,
        message: "Deposit credited successfully."
      };
    });

    res.json({ success: true, ...result });
  })
);
app.post(
  "/api/deposit",
  authenticateToken,
  asyncHandler(async (req, res) => {
    const amount = positiveAmount(req.body.amount_usdt || req.body.amount);
    const txid = cleanText(req.body.transaction_hash || req.body.txid, 200);
    const networkCode = cleanText(req.body.network, 20).toUpperCase();

    if (!amount) {
      return res.status(400).json({
        success: false,
        message: "Valid amount is required."
      });
    }

    const minimum = Number(await getSetting("minimum_deposit", "100"));

    if (amount < minimum) {
      return res.status(400).json({
        success: false,
        message: `Minimum deposit is ${minimum} USDT.`
      });
    }

    const fallback = await getSetting("deposit_network", "TRC20");
    const wanted = networkCode || String(fallback).toUpperCase();

    const net = await pool.query(
      `SELECT * FROM nx_networks
        WHERE network_code = $1 AND is_enabled = TRUE
        LIMIT 1`,
      [wanted]
    );

    if (!net.rows.length) {
      return res.status(400).json({
        success: false,
        message: "This network is not available for deposits."
      });
    }

    const n = net.rows[0];
    const expiryHours = Number(await getSetting("deposit_expiry_hours", "24"));

    const inserted = await pool.query(
      `INSERT INTO nx_deposits
         (user_id, amount, network, token_symbol, requested_amount,
          receiving_address, transaction_hash, status, expires_at)
       VALUES ($1, $2, $3, $4, $2, $5, $6, $7,
               NOW() + ($8 || ' hours')::interval)
       RETURNING *`,
      [
        req.user.id,
        amount,
        n.network_code,
        n.token_symbol,
        n.treasury_address,
        txid || null,
        txid ? "submitted" : "pending",
        String(expiryHours)
      ]
    );

    const deposit = inserted.rows[0];

    await addTransaction(
      pool,
      req.user.id,
      "deposit_request",
      amount,
      "pending",
      `Deposit request created (${n.network_code}).`,
      String(deposit.id)
    );

    let verification = null;

    if (txid) {
      try {
        verification = await withTransaction(async client => {
          return verifyAndCreditDeposit(client, deposit.id, req.user.id, txid);
        });
      } catch (err) {
        verification = { status: "error", message: err.message };
      }
    }

    res.status(201).json({
      success: true,
      message: txid
        ? "Deposit submitted for verification."
        : "Deposit request created. Send USDT to the address below.",
      deposit,
      payment: {
        network: n.network_code,
        network_name: n.display_name,
        address: n.treasury_address,
        amount,
        token: n.token_symbol,
        expires_at: deposit.expires_at
      },
      verification
    });
  })
);

app.post(
  "/api/admin/deposits/:id/recheck",
  authenticateToken,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const id = Number(req.params.id);

    if (!Number.isSafeInteger(id) || id <= 0) {
      return res.status(400).json({
        success: false,
        message: "Invalid deposit ID."
      });
    }

    const found = await pool.query(
      `SELECT id, user_id, transaction_hash
         FROM nx_deposits
        WHERE id = $1`,
      [id]
    );

    if (!found.rows.length) {
      return res.status(404).json({
        success: false,
        message: "Deposit not found."
      });
    }

    const dep = found.rows[0];

      const txHash = String(dep.transaction_hash || "").trim();
      const hasRealTx = txHash.length > 0 && !/^(null|undefined|none|0x?0*)$/i.test(txHash);

      if (!hasRealTx) {

        try {
          const result = await withTransaction(async client =>
            manualCreditDeposit(client, dep.id, dep.user_id, adminNote)
          );
          return res.json({ success: true, ...result });
        } catch (err) {
          return res.status(400).json({
            success: false,
            message: err.message || "Manual credit failed."
          });
        }
      }


        const result = await withTransaction(async client => {
        return verifyAndCreditDeposit(
          client,
          dep.id,
          dep.user_id,
          txHash
        );

    });

    res.json({ success: true, ...result });
  })
);

/* ---------- Manual credit (no blockchain verification) ---------- */

async function manualCreditDeposit(client, depositId, userId, adminNote) {
  const found = await client.query(
    `SELECT * FROM nx_deposits
      WHERE id = $1 AND user_id = $2
      FOR UPDATE`,
    [depositId, userId]
  );

  if (!found.rows.length) throw new Error("Deposit not found.");

  const dep = found.rows[0];
  const st = String(dep.status).toLowerCase();

  if (st === "credited") throw new Error("This deposit is already credited.");
  if (st === "rejected") throw new Error("This deposit is already rejected.");

  const received = Number(dep.requested_amount || dep.amount);

  if (!Number.isFinite(received) || received <= 0) {
    throw new Error("Invalid deposit amount.");
  }

  const rate = Number(await getSetting("token_rate", "1", client));

  if (!Number.isFinite(rate) || rate <= 0) {
    throw new Error("Invalid coin conversion rate.");
  }

  const coinAmount = Number((received * rate).toFixed(2));

  await getWallet(client, userId);

  await client.query(
    `UPDATE nx_wallets
        SET balance = balance + $2,
            total_deposit = total_deposit + $2,
            updated_at = NOW()
      WHERE user_id = $1`,
    [userId, coinAmount]
  );

  await client.query(
    `UPDATE nx_deposits
        SET status = 'credited',
            received_amount = $2,
            coin_amount = $3,
            unlocked_coins = $3,
            locked_coins = 0,
            verified_at = NOW(),
            credited_at = NOW(),
            verification_message = $4
      WHERE id = $1`,
    [
      depositId,
      received,
      coinAmount,
      adminNote || "Manual credit by admin (no blockchain verification)."
    ]
  );

  await addLedger(
    client, userId, "deposit", coinAmount, "in",
    String(depositId), "Deposit credited manually by admin"
  );

  await addTransaction(
    client, userId, "deposit", coinAmount, "approved",
    "Deposit credited manually by admin", String(depositId)
  );

  let bonusCoins = 0;
  let referralBonus = null;
  let upgrade = null;
  let campaignReward = null;

  try {
    bonusCoins = await nxCalculateDepositBonus(client, userId, received);

    if (bonusCoins > 0) {
      await getWallet(client, userId);
      await client.query(
        `UPDATE nx_wallets
            SET balance = balance + $2, updated_at = NOW()
          WHERE user_id = $1`,
        [userId, bonusCoins]
      );
      await addLedger(
        client, userId, "deposit_bonus", bonusCoins, "in",
        String(depositId), "Deposit bonus"
      );
    }

    referralBonus = await nxGrantReferralBonus(client, userId, depositId, received);
    upgrade = await nxEvaluateMembershipUpgrade(client, userId);
    campaignReward = await nxCreateCampaignReward(client, userId, depositId, received);
  } catch (hookErr) {
    console.error("Reward hook error:", hookErr.message);
  }

  return {
    status: "credited",
    amount: received,
    coins: coinAmount,
    bonusCoins,
    referralBonus,
    upgrade,
    campaignReward,
    message: "Deposit credited manually by admin."
  };
}

/* ---------- Admin: review deposit ---------- */

app.patch(
  "/api/admin/deposits/:id/review",
  authenticateToken,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const id = Number(req.params.id);
    const action = String(req.body.action || "").toLowerCase();
    const adminNote = cleanText(req.body.admin_note || "", 500);

    if (!Number.isSafeInteger(id) || id <= 0) {
      return res.status(400).json({ success: false, message: "Invalid deposit ID." });
    }
    if (!["approve", "reject"].includes(action)) {
      return res.status(400).json({ success: false, message: "Action must be approve or reject." });
    }

    /* ---------- APPROVE ---------- */
    if (action === "approve") {
      const found = await pool.query(
        `SELECT id, user_id, transaction_hash, status
           FROM nx_deposits WHERE id = $1`,
        [id]
      );

      if (!found.rows.length) {
        return res.status(404).json({ success: false, message: "Deposit not found." });
      }

      const dep = found.rows[0];

      if (String(dep.status).toLowerCase() === "credited") {
        return res.status(400).json({ success: false, message: "This deposit is already credited." });
      }


      try {
        const result = await withTransaction(async client =>
          verifyAndCreditDeposit(client, dep.id, dep.user_id, dep.transaction_hash)
        );
        return res.json({ success: true, ...result });
      } catch (err) {
        return res.status(400).json({
          success: false,
          message: err.message || "Verification failed."
        });
      }
    }

    /* ---------- REJECT ---------- */
    try {
      const result = await withTransaction(async client => {
        const found = await client.query(
          `SELECT id, status FROM nx_deposits WHERE id = $1 FOR UPDATE`,
          [id]
        );

        if (!found.rows.length) throw new Error("Deposit not found.");

        const st = String(found.rows[0].status).toLowerCase();

        if (st === "credited") throw new Error("This deposit is already credited and cannot be rejected.");
        if (st === "rejected") throw new Error("This deposit is already rejected.");

        await client.query(
          `UPDATE nx_deposits
              SET status = 'rejected',
                  verification_message = $2
            WHERE id = $1`,
          [id, adminNote || "Rejected by admin."]
        );

        return { status: "rejected" };
      });

      return res.json({ success: true, message: "Deposit rejected.", ...result });
    } catch (err) {
      return res.status(400).json({ success: false, message: err.message });
    }
  })
);
/* ---------- Admin: review deposit ---------- */

app.patch(
  "/api/admin/deposits/:id/review",
  authenticateToken,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const id = Number(req.params.id);
    const action = String(req.body.action || "").toLowerCase();
    const adminNote = cleanText(req.body.admin_note || "", 500);

    if (!Number.isSafeInteger(id) || id <= 0) {
      return res.status(400).json({
        success: false,
        message: "Invalid deposit ID."
      });
    }

    if (!["approve", "reject"].includes(action)) {
      return res.status(400).json({
        success: false,
        message: "Action must be approve or reject."
      });
    }

    /* ---------- APPROVE ---------- */
    if (action === "approve") {
      const found = await pool.query(
        `SELECT id, user_id, transaction_hash, status
           FROM nx_deposits
          WHERE id = $1`,
        [id]
      );

      if (!found.rows.length) {
        return res.status(404).json({
          success: false,
          message: "Deposit not found."
        });
      }

      const dep = found.rows[0];

      if (String(dep.status).toLowerCase() === "credited") {
        return res.status(400).json({
          success: false,
          message: "This deposit is already credited."
        });
      }
      const txHash = String(dep.transaction_hash || "").trim();
      const hasRealTx = txHash.length > 0 && !/^(null|undefined|none|0x?0*)$/i.test(txHash);

      if (!hasRealTx) {

        try {
          const result = await withTransaction(async client =>
            manualCreditDeposit(client, dep.id, dep.user_id, adminNote)
          );
          return res.json({ success: true, ...result });
        } catch (err) {
          return res.status(400).json({
            success: false,
            message: err.message || "Manual credit failed."
          });
        }
      }


      try {
              const result = await withTransaction(async client =>
          verifyAndCreditDeposit(
            client,
            dep.id,
            dep.user_id,
            txHash
          )
        );


        return res.json({ success: true, ...result });
      } catch (err) {
        return res.status(400).json({
          success: false,
          message: err.message || "Deposit verification failed."
        });
      }
    }

    /* ---------- REJECT ---------- */
    try {
      const result = await withTransaction(async client => {
        const found = await client.query(
          `SELECT id, status FROM nx_deposits
            WHERE id = $1
            FOR UPDATE`,
          [id]
        );

        if (!found.rows.length) {
          throw new Error("Deposit not found.");
        }

        const current = String(found.rows[0].status).toLowerCase();

        if (current === "credited") {
          throw new Error("This deposit is already credited and cannot be rejected.");
        }

        if (current === "rejected") {
          throw new Error("This deposit is already rejected.");
        }

        await client.query(
          `UPDATE nx_deposits
              SET status = 'rejected',
                  verification_message = $2
            WHERE id = $1`,
          [id, adminNote || "Rejected by admin."]
        );

        return {
          status: "rejected",
          message: "Deposit rejected."
        };
      });

      return res.json({ success: true, ...result });
    } catch (err) {
      return res.status(400).json({
        success: false,
        message: err.message || "Deposit review failed."
      });
    }
  })
);

/* ============================================================
   BLIND BOXES
   ============================================================ */

app.get(
  "/api/blind-boxes",
  authenticateToken,
  asyncHandler(async (req, res) => {
    const enabled = await nxSettingBool(pool, "blind_box_enabled", false);

    const boxes = await pool.query(
      `SELECT id, name, description, price_coins, image_url
         FROM nx_blind_boxes
        WHERE active = TRUE
        ORDER BY sort_order ASC, id ASC`
    );

    const opens = await pool.query(
      `SELECT o.id, o.box_id, o.reward_coins, o.created_at,
              b.name AS box_name
         FROM nx_blind_box_opens o
         LEFT JOIN nx_blind_boxes b ON b.id = o.box_id
        WHERE o.user_id = $1
        ORDER BY o.created_at DESC
        LIMIT 20`,
      [req.user.id]
    );

    res.json({
      success: true,
      enabled: enabled,
      boxes: boxes.rows,
      history: opens.rows
    });
  })
);

app.post(
  "/api/blind-boxes/:id/open",
  authenticateToken,
  asyncHandler(async (req, res) => {
    const boxId = Number(req.params.id);

    if (!Number.isSafeInteger(boxId) || boxId <= 0) {
      return res.status(400).json({
        success: false,
        message: "Invalid box ID."
      });
    }

    try {
      const result = await withTransaction(async client => {
        const enabled = await nxSettingBool(client, "blind_box_enabled", false);
        if (!enabled) throw new Error("Blind boxes are currently disabled.");

        const box = await client.query(
          `SELECT * FROM nx_blind_boxes
            WHERE id = $1 AND active = TRUE
            LIMIT 1`,
          [boxId]
        );
        if (!box.rows.length) throw new Error("Box not found or disabled.");

        const b = box.rows[0];
        const price = Number(b.price_coins || 0);

        const prizes = await client.query(
          `SELECT * FROM nx_blind_box_prizes
            WHERE box_id = $1 AND active = TRUE AND weight > 0`,
          [boxId]
        );
        if (!prizes.rows.length) {
          throw new Error("This box has no prizes configured.");
        }

        const wallet = await getWallet(client, req.user.id);
        if (Number(wallet.balance) < price) {
          throw new Error("Insufficient balance to open this box.");
        }

        const totalWeight = prizes.rows.reduce(
          (s, p) => s + Number(p.weight || 0), 0
        );

        let roll = Math.random() * totalWeight;
        let picked = prizes.rows[prizes.rows.length - 1];

        for (const p of prizes.rows) {
          roll -= Number(p.weight || 0);
          if (roll <= 0) { picked = p; break; }
        }

        const reward = Number(picked.reward_coins || 0);

        await client.query(
          `UPDATE nx_wallets
              SET balance = balance - $2, updated_at = NOW()
            WHERE user_id = $1`,
          [req.user.id, price]
        );

        if (reward > 0) {
          await client.query(
            `UPDATE nx_wallets
                SET balance = balance + $2, updated_at = NOW()
              WHERE user_id = $1`,
            [req.user.id, reward]
          );
        }

        const ins = await client.query(
          `INSERT INTO nx_blind_box_opens
             (user_id, box_id, prize_id, price_paid, reward_coins)
           VALUES ($1, $2, $3, $4, $5)
           RETURNING id`,
          [req.user.id, boxId, picked.id, price, reward]
        );

        await addLedger(
          client, req.user.id, "blind_box_open", price, "out",
          String(ins.rows[0].id), "Opened " + b.name
        );

        if (reward > 0) {
          await addLedger(
            client, req.user.id, "blind_box_reward", reward, "in",
            String(ins.rows[0].id), "Blind box reward: " + picked.label
          );
        }

        await addTransaction(
          client, req.user.id, "blind_box", reward, "approved",
          "Opened " + b.name + " — " + picked.label,
          String(ins.rows[0].id)
        );

        return {
          openId: ins.rows[0].id,
          boxName: b.name,
          prizeLabel: picked.label,
          rewardCoins: reward,
          pricePaid: price
        };
      });

      res.json({ success: true, ...result });
    } catch (err) {
      res.status(400).json({
        success: false,
        message: err.message || "Open failed."
      });
    }
  })
);

/* ---------------- admin ---------------- */

app.get(
  "/api/admin/blind-boxes",
  authenticateToken,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const enabled = await nxSettingBool(pool, "blind_box_enabled", false);

    const boxes = await pool.query(
      `SELECT * FROM nx_blind_boxes ORDER BY sort_order ASC, id ASC`
    );

    const prizes = await pool.query(
      `SELECT * FROM nx_blind_box_prizes ORDER BY box_id, id`
    );

    res.json({
      success: true,
      enabled: enabled,
      boxes: boxes.rows,
      prizes: prizes.rows
    });
  })
);

app.patch(
  "/api/admin/blind-boxes/settings",
  authenticateToken,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const enabled = !!req.body.enabled;
    await nxSetSetting(pool, "blind_box_enabled", enabled ? "true" : "false");
    res.json({ success: true, enabled: enabled });
  })
);

app.post(
  "/api/admin/blind-boxes",
  authenticateToken,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const name = cleanText(req.body.name, 120);
    const description = cleanText(req.body.description, 500);
    const price = Number(req.body.price_coins);
    const imageUrl = cleanText(req.body.image_url, 500);

    if (!name) {
      return res.status(400).json({ success: false, message: "Name required." });
    }

    if (!Number.isFinite(price) || price < 0) {
      return res.status(400).json({ success: false, message: "Invalid price." });
    }

    const ins = await pool.query(
      `INSERT INTO nx_blind_boxes (name, description, price_coins, image_url)
       VALUES ($1, $2, $3, $4)
       RETURNING *`,
      [name, description, price, imageUrl]
    );

    res.status(201).json({ success: true, box: ins.rows[0] });
  })
);

app.patch(
  "/api/admin/blind-boxes/:id",
  authenticateToken,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const id = Number(req.params.id);

    if (!Number.isSafeInteger(id) || id <= 0) {
      return res.status(400).json({ success: false, message: "Invalid ID." });
    }

    const active = req.body.active;

    const upd = await pool.query(
      `UPDATE nx_blind_boxes
          SET active = COALESCE($2, active)
        WHERE id = $1
        RETURNING *`,
      [id, typeof active === "boolean" ? active : null]
    );

    if (!upd.rows.length) {
      return res.status(404).json({ success: false, message: "Box not found." });
    }

    res.json({ success: true, box: upd.rows[0] });
  })
);

app.delete(
  "/api/admin/blind-boxes/:id",
  authenticateToken,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const id = Number(req.params.id);

    if (!Number.isSafeInteger(id) || id <= 0) {
      return res.status(400).json({ success: false, message: "Invalid ID." });
    }

    await pool.query(`DELETE FROM nx_blind_boxes WHERE id = $1`, [id]);
    res.json({ success: true });
  })
);

app.post(
  "/api/admin/blind-boxes/:id/prizes",
  authenticateToken,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const boxId = Number(req.params.id);
    const label = cleanText(req.body.label, 120);
    const weight = Number(req.body.weight);
    const reward = Number(req.body.reward_coins);

    if (!Number.isSafeInteger(boxId) || boxId <= 0) {
      return res.status(400).json({ success: false, message: "Invalid box." });
    }

    if (!label) {
      return res.status(400).json({ success: false, message: "Label required." });
    }

    if (!Number.isFinite(weight) || weight <= 0) {
      return res.status(400).json({ success: false, message: "Weight must be > 0." });
    }

    if (!Number.isFinite(reward) || reward < 0) {
      return res.status(400).json({ success: false, message: "Invalid reward." });
    }

    const ins = await pool.query(
      `INSERT INTO nx_blind_box_prizes (box_id, label, weight, reward_coins)
       VALUES ($1, $2, $3, $4)
       RETURNING *`,
      [boxId, label, weight, reward]
    );

    res.status(201).json({ success: true, prize: ins.rows[0] });
  })
);

app.delete(
  "/api/admin/blind-box-prizes/:id",
  authenticateToken,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const id = Number(req.params.id);

    if (!Number.isSafeInteger(id) || id <= 0) {
      return res.status(400).json({ success: false, message: "Invalid ID." });
    }

    await pool.query(`DELETE FROM nx_blind_box_prizes WHERE id = $1`, [id]);
    res.json({ success: true });
  })
);

/* ============================================================
   PROMOTIONS
   ============================================================ */

app.get(
  "/api/promotions",
  authenticateToken,
  asyncHandler(async (req, res) => {
    const result = await pool.query(
      `SELECT id, kind, title, body, image_url, link_url, sort_order
         FROM nx_promotions
        WHERE active = TRUE
          AND (starts_at IS NULL OR starts_at <= NOW())
          AND (ends_at IS NULL OR ends_at >= NOW())
        ORDER BY sort_order ASC, id DESC`
    );

    res.json({ success: true, promotions: result.rows });
  })
);

app.get(
  "/api/admin/promotions",
  authenticateToken,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const result = await pool.query(
      `SELECT * FROM nx_promotions ORDER BY sort_order ASC, id DESC`
    );

    res.json({ success: true, promotions: result.rows });
  })
);

app.post(
  "/api/admin/promotions",
  authenticateToken,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const kind = cleanText(req.body.kind, 40) || "general";
    const title = cleanText(req.body.title, 160);
    const body = cleanText(req.body.body, 1000);
    const imageUrl = cleanText(req.body.image_url, 500);
    const linkUrl = cleanText(req.body.link_url, 500);
    const sortOrder = Number(req.body.sort_order || 0);

    if (!title) {
      return res.status(400).json({ success: false, message: "Title required." });
    }

    const ins = await pool.query(
      `INSERT INTO nx_promotions
         (kind, title, body, image_url, link_url, sort_order)
       VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING *`,
      [
        kind,
        title,
        body,
        imageUrl,
        linkUrl,
        Number.isFinite(sortOrder) ? sortOrder : 0
      ]
    );

    res.status(201).json({ success: true, promotion: ins.rows[0] });
  })
);

app.patch(
  "/api/admin/promotions/:id",
  authenticateToken,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const id = Number(req.params.id);

    if (!Number.isSafeInteger(id) || id <= 0) {
      return res.status(400).json({ success: false, message: "Invalid ID." });
    }

    const active = req.body.active;

    const upd = await pool.query(
      `UPDATE nx_promotions
          SET active = COALESCE($2, active)
        WHERE id = $1
        RETURNING *`,
      [id, typeof active === "boolean" ? active : null]
    );

    if (!upd.rows.length) {
      return res.status(404).json({
        success: false,
        message: "Promotion not found."
      });
    }

    res.json({ success: true, promotion: upd.rows[0] });
  })
);

app.delete(
  "/api/admin/promotions/:id",
  authenticateToken,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const id = Number(req.params.id);

    if (!Number.isSafeInteger(id) || id <= 0) {
      return res.status(400).json({ success: false, message: "Invalid ID." });
    }

    await pool.query(`DELETE FROM nx_promotions WHERE id = $1`, [id]);
    res.json({ success: true });
  })
);

/* ============================================================
   ADMIN — DAILY CLAIMS
   ============================================================ */

async function nxSetSetting(client, key, value) {
  const upd = await client.query(
    `UPDATE nx_settings SET setting_value = $2 WHERE setting_key = $1`,
    [key, String(value)]
  );

  if (upd.rowCount === 0) {
    await client.query(
      `INSERT INTO nx_settings (setting_key, setting_value) VALUES ($1, $2)`,
      [key, String(value)]
    );
  }
}

app.get(
  "/api/admin/daily-claims",
  authenticateToken,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const enabled = await nxSettingBool(pool, "daily_claims_enabled", false);
    const coins = await nxSettingNumber(pool, "daily_claim_coins", 0);

    const stats = await pool.query(
      `SELECT COUNT(*)::int AS total,
              COALESCE(SUM(amount), 0) AS total_paid
         FROM nx_daily_claims`
    );

    const recent = await pool.query(
      `SELECT c.id, c.user_id, c.claim_date, c.amount, c.created_at,
              u.email
         FROM nx_daily_claims c
         LEFT JOIN nx_users u ON u.id = c.user_id
        ORDER BY c.created_at DESC
        LIMIT 50`
    );

    res.json({
      success: true,
      enabled: enabled,
      coins: coins,
      stats: {
        total: Number(stats.rows[0] && stats.rows[0].total || 0),
        totalPaid: Number(stats.rows[0] && stats.rows[0].total_paid || 0)
      },
      recent: recent.rows
    });
  })
);

app.patch(
  "/api/admin/daily-claims",
  authenticateToken,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const enabled = req.body.enabled;
    const coins = Number(req.body.coins);

    if (!Number.isFinite(coins) || coins < 0) {
      return res.status(400).json({
        success: false,
        message: "Invalid daily claim amount."
      });
    }

    await nxSetSetting(pool, "daily_claims_enabled", enabled ? "true" : "false");
    await nxSetSetting(pool, "daily_claim_coins", String(coins));

    res.json({ success: true, enabled: !!enabled, coins: coins });
  })
);

/* ============================================================
   DAILY CLAIMS
   ============================================================ */

app.get(
  "/api/daily-claim/status",
  authenticateToken,
  asyncHandler(async (req, res) => {
    const enabled = await nxSettingBool(pool, "daily_claims_enabled", false);
    const coins = await nxSettingNumber(pool, "daily_claim_coins", 0);

    const last = await pool.query(
      `SELECT claim_date, amount
         FROM nx_daily_claims
        WHERE user_id = $1
        ORDER BY claim_date DESC
        LIMIT 1`,
      [req.user.id]
    );

    const today = new Date().toISOString().slice(0, 10);
    const lastDate = last.rows.length
      ? String(last.rows[0].claim_date).slice(0, 10)
      : null;

    const claimedToday = lastDate === today;

    const dep = await pool.query(
      `SELECT COUNT(*)::int AS total
         FROM nx_deposits
        WHERE user_id = $1
          AND status IN ('approved', 'credited')`,
      [req.user.id]
    );

    const depositCount = Number(dep.rows[0] && dep.rows[0].total || 0);

    res.json({
      success: true,
      enabled: enabled,
      coins: coins,
      eligible: depositCount > 0,
      claimedToday: claimedToday,
      lastClaimDate: lastDate,
      lastClaimAmount: last.rows.length ? Number(last.rows[0].amount) : 0
    });
  })
);

app.post(
  "/api/daily-claim",
  authenticateToken,
  asyncHandler(async (req, res) => {
    try {
      const result = await withTransaction(async client => {
        const enabled = await nxSettingBool(client, "daily_claims_enabled", false);
        if (!enabled) throw new Error("Daily claims are currently disabled.");

        const coins = await nxSettingNumber(client, "daily_claim_coins", 0);
        if (coins <= 0) throw new Error("Daily claim amount is not configured.");

        const dep = await client.query(
          `SELECT COUNT(*)::int AS total
             FROM nx_deposits
            WHERE user_id = $1
              AND status IN ('approved', 'credited')`,
          [req.user.id]
        );

        if (Number(dep.rows[0] && dep.rows[0].total || 0) === 0) {
          throw new Error(
            "You need at least one approved deposit to claim daily rewards."
          );
        }

        const today = new Date().toISOString().slice(0, 10);

        const existing = await client.query(
          `SELECT id FROM nx_daily_claims
            WHERE user_id = $1 AND claim_date = $2
            LIMIT 1`,
          [req.user.id, today]
        );

        if (existing.rows.length) {
          throw new Error("You have already claimed today. Come back tomorrow.");
        }

        await client.query(
          `INSERT INTO nx_daily_claims (user_id, claim_date, amount)
           VALUES ($1, $2, $3)`,
          [req.user.id, today, coins]
        );

        await getWallet(client, req.user.id);

        await client.query(
          `UPDATE nx_wallets
              SET balance = balance + $2, updated_at = NOW()
            WHERE user_id = $1`,
          [req.user.id, coins]
        );

        await addLedger(
          client, req.user.id, "daily_claim", coins, "in",
          today, "Daily earning claim"
        );

        await addTransaction(
          client, req.user.id, "daily_claim", coins, "approved",
          "Daily earning claim", today
        );

        return { coins: coins, date: today };
      });

      res.json({
        success: true,
        message: "Daily reward claimed.",
        ...result
      });
    } catch (err) {
      res.status(400).json({
        success: false,
        message: err.message || "Claim failed."
      });
    }
  })
);

/* ============================================================
   CAMPAIGN — user view
   ============================================================ */

app.get(
  "/api/campaigns/my-rewards",
  authenticateToken,
  asyncHandler(async (req, res) => {
    const camp = await pool.query(
      `SELECT id, name, starts_at, ends_at, active
         FROM nx_campaigns
        WHERE kind = 'referral_activation' AND active = TRUE
        ORDER BY id DESC
        LIMIT 1`
    );

    if (!camp.rows.length) {
      return res.json({
        success: true,
        campaign: null,
        tiers: [],
        rewards: [],
        totals: { pending: 0, paid: 0 }
      });
    }

    const campaign = camp.rows[0];

    const tiers = await pool.query(
      `SELECT min_funding, bonus_amount
         FROM nx_campaign_tiers
        WHERE campaign_id = $1 AND active = TRUE
        ORDER BY min_funding ASC`,
      [campaign.id]
    );

    const rewards = await pool.query(
      `SELECT id, referred_id, funding_amount, bonus_amount, status, created_at
         FROM nx_campaign_rewards
        WHERE campaign_id = $1 AND inviter_id = $2
        ORDER BY created_at DESC
        LIMIT 50`,
      [campaign.id, req.user.id]
    );

    const totals = await pool.query(
      `SELECT
         COALESCE(SUM(CASE WHEN status = 'pending' THEN bonus_amount ELSE 0 END), 0) AS pending,
         COALESCE(SUM(CASE WHEN status = 'paid' THEN bonus_amount ELSE 0 END), 0) AS paid
       FROM nx_campaign_rewards
       WHERE campaign_id = $1 AND inviter_id = $2`,
      [campaign.id, req.user.id]
    );

    res.json({
      success: true,
      campaign: campaign,
      tiers: tiers.rows,
      rewards: rewards.rows,
      totals: {
        pending: Number(totals.rows[0].pending || 0),
        paid: Number(totals.rows[0].paid || 0)
      }
    });
  })
);

/* ============================================================
   ADMIN — CAMPAIGN
   ============================================================ */

app.get(
  "/api/admin/campaigns",
  authenticateToken,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const camps = await pool.query(
      `SELECT * FROM nx_campaigns ORDER BY id DESC`
    );

    const tiers = await pool.query(
      `SELECT * FROM nx_campaign_tiers ORDER BY campaign_id, min_funding`
    );

    res.json({
      success: true,
      campaigns: camps.rows,
      tiers: tiers.rows
    });
  })
);

app.get(
  "/api/admin/campaign-rewards",
  authenticateToken,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const status = cleanText(req.query.status, 20).toLowerCase();

    const params = [];
    let where = "";

    if (status && ["pending", "paid", "rejected"].includes(status)) {
      params.push(status);
      where = "WHERE r.status = $1";
    }

    const result = await pool.query(
      `SELECT r.*,
              iu.email AS inviter_email,
              ru.email AS referred_email
         FROM nx_campaign_rewards r
         LEFT JOIN nx_users iu ON iu.id = r.inviter_id
         LEFT JOIN nx_users ru ON ru.id = r.referred_id
         ${where}
         ORDER BY r.created_at DESC
         LIMIT 200`,
      params
    );

    res.json({ success: true, rewards: result.rows });
  })
);

app.patch(
  "/api/admin/campaign-rewards/:id/review",
  authenticateToken,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const id = Number(req.params.id);
    const action = String(req.body.action || "").toLowerCase();
    const note = cleanText(req.body.note, 500);

    if (!Number.isSafeInteger(id) || id <= 0) {
      return res.status(400).json({
        success: false,
        message: "Invalid reward ID."
      });
    }

    if (!["approve", "reject"].includes(action)) {
      return res.status(400).json({
        success: false,
        message: "Action must be approve or reject."
      });
    }

    try {
      const result = await withTransaction(async client => {
        const found = await client.query(
          `SELECT * FROM nx_campaign_rewards WHERE id = $1 FOR UPDATE`,
          [id]
        );

        if (!found.rows.length) throw new Error("Reward not found.");

        const reward = found.rows[0];

        if (reward.status !== "pending") {
          throw new Error("This reward has already been reviewed.");
        }

        if (action === "reject") {
          await client.query(
            `UPDATE nx_campaign_rewards
                SET status = 'rejected',
                    approved_by = $2,
                    approved_at = NOW(),
                    note = $3
              WHERE id = $1`,
            [id, req.user.id, note]
          );

          return { status: "rejected" };
        }

        const coins = Number(reward.bonus_amount);

        await getWallet(client, reward.inviter_id);

        await client.query(
          `UPDATE nx_wallets
              SET balance = balance + $2, updated_at = NOW()
            WHERE user_id = $1`,
          [reward.inviter_id, coins]
        );

        await client.query(
          `UPDATE nx_campaign_rewards
              SET status = 'paid',
                  approved_by = $2,
                  approved_at = NOW(),
                  note = $3
            WHERE id = $1`,
          [id, req.user.id, note]
        );

        await addLedger(
          client,
          reward.inviter_id,
          "campaign_reward",
          coins,
          "in",
          String(id),
          "Referral activation campaign reward"
        );

        await addTransaction(
          client,
          reward.inviter_id,
          "campaign_reward",
          coins,
          "approved",
          "Referral activation campaign reward",
          String(id)
        );

        return { status: "paid", coins: coins };
      });

      res.json({ success: true, ...result });
    } catch (err) {
      res.status(400).json({
        success: false,
        message: err.message || "Review failed."
      });
    }
  })
);

/* ============================================================
   ADMIN — DEPOSIT NETWORKS
   ============================================================ */

app.get(
  "/api/admin/networks",
  authenticateToken,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const result = await pool.query(
      `SELECT * FROM nx_networks ORDER BY network_code`
    );

    res.json({ success: true, networks: result.rows });
  })
);

app.patch(
  "/api/admin/networks/:code",
  authenticateToken,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const code = String(req.params.code || "").toUpperCase();
    const address = cleanText(req.body.treasury_address, 250);
    const enabled = req.body.is_enabled;
    const confirmations = req.body.confirmations_required;

    if (!code) {
      return res.status(400).json({
        success: false,
        message: "Invalid network code."
      });
    }

    if (!address) {
      return res.status(400).json({
        success: false,
        message: "Treasury address is required."
      });
    }

    if (code === "TRC20" && !/^T[1-9A-HJ-NP-Za-km-z]{33}$/.test(address)) {
      return res.status(400).json({
        success: false,
        message: "Invalid TRON address. It must start with T and be 34 characters."
      });
    }

    if (code === "BEP20" && !/^0x[0-9a-fA-F]{40}$/.test(address)) {
      return res.status(400).json({
        success: false,
        message: "Invalid BSC address. It must start with 0x and be 42 characters."
      });
    }

    const updated = await pool.query(
      `UPDATE nx_networks
          SET treasury_address = $2,
              is_enabled = COALESCE($3, is_enabled),
              confirmations_required = COALESCE($4, confirmations_required),
              updated_at = NOW()
        WHERE network_code = $1
        RETURNING *`,
      [
        code,
        address,
        typeof enabled === "boolean" ? enabled : null,
        Number.isFinite(Number(confirmations)) ? Number(confirmations) : null
      ]
    );

    if (!updated.rows.length) {
      return res.status(404).json({
        success: false,
        message: "Network not found."
      });
    }

    res.json({ success: true, network: updated.rows[0] });
  })
);

/* ============================================================
   WITHDRAWALS
   ============================================================ */

async function getWithdrawalContext(client, userId) {
  const membership = await client.query(
    `SELECT m.level,
            l.name             AS level_name,
            l.withdrawal_limit AS withdrawal_limit
       FROM nx_user_memberships m
       LEFT JOIN nx_membership_levels l ON l.level = m.level
      WHERE m.user_id = $1
      LIMIT 1`,
    [userId]
  );

  let level = 1;
  let levelName = null;
  let limit = 500;

  if (membership.rows.length) {
    level = Number(membership.rows[0].level || 1);
    levelName = membership.rows[0].level_name || null;
    limit = Number(membership.rows[0].withdrawal_limit || 500);
  } else {
    const lvl = await client.query(
      `SELECT name, withdrawal_limit
         FROM nx_membership_levels
        WHERE level = 1
        LIMIT 1`
    );
    if (lvl.rows.length) {
      levelName = lvl.rows[0].name || null;
      limit = Number(lvl.rows[0].withdrawal_limit || 500);
    }
  }

  const feePercent = Number(
    await getSetting("withdrawal_fee_percent", "3", client)
  );
  const minWithdrawal = Number(
    await getSetting("minimum_withdrawal", "30", client)
  );
  const processingHours = Number(
    await getSetting("withdrawal_processing_hours", "24", client)
  );
  const onePending =
    String(await getSetting("one_pending_withdrawal", "true", client)).toLowerCase() === "true";

  return {
    level,
    levelName,
    limit,
    feePercent,
    minWithdrawal,
    processingHours,
    onePending
  };
}

app.get(
  "/api/withdraw/limits",
  authenticateToken,
  asyncHandler(async (req, res) => {
      const ctx = await withTransaction(async client => {
      return getWithdrawalContext(client, req.user.id);
    });
    res.json({ success: true, ...ctx });

  })
);

app.post(
  "/api/withdraw",
  authenticateToken,
  asyncHandler(async (req, res) => {
    const amount = positiveAmount(
      req.body.amount_coins || req.body.amount || req.body.amount_usdt
    );
    const address = cleanText(
      req.body.wallet_address || req.body.address,
      250
    );

    if (!amount || !address) {
      return res.status(400).json({
        success: false,
        message: "Valid amount and wallet address are required."
      });
    }

    const withdrawal = await withTransaction(async client => {
      const ctx = await getWithdrawalContext(client, req.user.id);

      if (amount < ctx.minWithdrawal) {
        throw new Error(
          `Minimum withdrawal is ${ctx.minWithdrawal} USDT.`
        );
      }

      if (amount > ctx.limit) {
        throw new Error(
          `LV${ctx.level} single withdrawal limit is ${ctx.limit} USDT. Reduce the amount or upgrade your membership.`
        );
      }

      if (ctx.onePending) {
        const pending = await client.query(
          `SELECT id FROM nx_withdrawals
            WHERE user_id = $1
              AND status = 'pending'
            LIMIT 1`,
          [req.user.id]
        );

        if (pending.rows.length) {
          throw new Error(
            "You already have a pending withdrawal. Please wait for it to be processed."
          );
        }
      }

      const wallet = await getWallet(client, req.user.id);

      if (Number(wallet.balance) < amount) {
        throw new Error("Insufficient available coin balance.");
      }

      const fee = Math.round(amount * ctx.feePercent) / 100;
      const net = Math.round((amount - fee) * 100) / 100;

      await client.query(
        `UPDATE nx_wallets
         SET balance = balance - $2, updated_at = NOW()
         WHERE user_id = $1`,
        [req.user.id, amount]
      );

      const inserted = await client.query(
        `INSERT INTO nx_withdrawals
           (user_id, amount, fee_amount, net_amount, wallet_address,
            network, level_at_request, limit_at_request, status)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'pending')
         RETURNING *`,
        [
          req.user.id,
          amount,
          fee,
          net,
          address,
          await getSetting("deposit_network", "TRC20", client),
          ctx.level,
          ctx.limit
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

      return {
        ...inserted.rows[0],
        fee_percent: ctx.feePercent,
        processing_hours: ctx.processingHours,
        level: ctx.level,
        limit: ctx.limit
      };
    });

    res.status(201).json({
      success: true,
      message: `Withdrawal request submitted. Processing time: ${withdrawal.processing_hours} hours.`,
      withdrawal
    });
  })
);

/* ============================================================
   TRANSACTIONS
   ============================================================ */

app.get(
  "/api/transactions",
  authenticateToken,
  asyncHandler(async (req, res) => {
    const { limit, offset, page } = pagination(req, 100, 500);

    const result = await pool.query(
      `SELECT * FROM nx_transactions
       WHERE user_id = $1
       ORDER BY created_at DESC
       LIMIT $2 OFFSET $3`,
      [req.user.id, limit, offset]
    );

    res.json({ success: true, page, transactions: result.rows });
  })
);

/* ============================================================
   NFT MARKETPLACE
   ============================================================ */

app.get(
  "/api/nfts",
  asyncHandler(async (req, res) => {
    const { limit, offset, page } = pagination(req, 60, 200);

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

      const feeRate = Number(await getSetting("platform_fee_percent", "3", client));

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

app.get(
  "/api/orders",
  authenticateToken,
  asyncHandler(async (req, res) => {
    const { limit, offset, page } = pagination(req);

    const result = await pool.query(
      `SELECT o.*, n.title AS nft_title, n.image_url,
              buyer.name AS buyer_name, buyer.email AS buyer_email,
              seller.name AS seller_name, seller.email AS seller_email,
              o.amount AS price_usdt, o.platform_fee AS commission_usdt
       FROM nx_orders o
       LEFT JOIN nx_nfts n ON n.id = o.nft_id
       LEFT JOIN nx_users buyer ON buyer.id = o.buyer_id
       LEFT JOIN nx_users seller ON seller.id = o.seller_id
       WHERE o.buyer_id = $1 OR o.seller_id = $1
       ORDER BY o.created_at DESC
       LIMIT $2 OFFSET $3`,
      [req.user.id, limit, offset]
    );

    res.json({ success: true, page, orders: result.rows });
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

    res.json({
      success: true,
      referral_code: req.user.referral_code,
      referral_link: frontendUrl
        ? `${frontendUrl}/#register?ref=${code}`
        : `/#register?ref=${code}`,
      total_referrals: referrals.rows.length,
      active_referrals: referrals.rows.filter(r => r.status === "active").length,
      referrals: referrals.rows,
      rewards_enabled: false,
      commission_paid: 0,
      message: "Referral links work. No commission is paid on referrals."
    });
  })
);

/* ============================================================
   ADMIN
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
        pool.query(`SELECT COALESCE(SUM(balance), 0) AS user_coins FROM nx_wallets`)
      ]);

    const t = treasury.rows[0] || { fee_balance: 0 };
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
      marketplace: { active_nfts: Number(nfts.rows[0].active) },
      orders: {
        total: Number(orders.rows[0].total),
        completed: Number(orders.rows[0].completed),
        volume: Number(orders.rows[0].volume)
      },
      treasury: {
        total_supply: TOTAL_COIN_SUPPLY,
        reserve_balance: Number((TOTAL_COIN_SUPPLY - userCoins).toFixed(2)),
        fee_balance: Number(t.fee_balance || 0)
      },
      total_rewards_paid: 0,
      completed_orders: Number(orders.rows[0].completed)
    });
  })
);

app.get(
  "/api/admin/requests",
  authenticateToken,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const [deposits, withdrawals] = await Promise.all([
      pool.query(
        `SELECT d.*, d.amount AS amount_usdt,
                u.name AS user_name, u.email AS user_email
         FROM nx_deposits d
         JOIN nx_users u ON u.id = d.user_id
         WHERE d.status = 'pending'
         ORDER BY d.created_at ASC`
      ),
      pool.query(
        `SELECT w.*, w.amount AS amount_coins,
                u.name AS user_name, u.email AS user_email
         FROM nx_withdrawals w
         JOIN nx_users u ON u.id = w.user_id
         WHERE w.status = 'pending'
         ORDER BY w.created_at ASC`
      )
    ]);

    res.json({
      success: true,
      deposits: { requests: deposits.rows, total: deposits.rows.length },
      withdrawals: { requests: withdrawals.rows, total: withdrawals.rows.length }
    });
  })
);

app.get(
  "/api/admin/deposits",
  authenticateToken,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const { limit, offset, page } = pagination(req, 100, 500);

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

app.get(
  "/api/admin/withdrawals",
  authenticateToken,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const { limit, offset, page } = pagination(req, 100, 500);

    const result = await pool.query(
      `SELECT w.*, w.wallet_address AS address,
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

app.get(
  "/api/admin/users",
  authenticateToken,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const { limit, offset, page } = pagination(req, 100, 500);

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

    res.json({ success: true, page, users: result.rows });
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

app.get(
  "/api/admin/orders",
  authenticateToken,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const { limit, offset, page } = pagination(req, 100, 500);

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

    res.json({ success: true, page, orders: result.rows });
  })
);

app.get(
  "/api/admin/nfts",
  authenticateToken,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const { limit, offset, page } = pagination(req, 100, 500);

    const result = await pool.query(
      `SELECT n.*, u.name AS owner_name, u.email AS owner_email
       FROM nx_nfts n
       LEFT JOIN nx_users u ON u.id = n.owner_id
       ORDER BY n.created_at DESC
       LIMIT $1 OFFSET $2`,
      [limit, offset]
    );

    res.json({ success: true, page, nfts: result.rows });
  })
);

app.get(
  "/api/admin/treasury",
  authenticateToken,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const treasury = await pool.query(`SELECT * FROM nx_treasury WHERE id = 1`);

    if (!treasury.rows.length) {
      return res.status(404).json({
        success: false,
        message: "Treasury not initialised."
      });
    }

    const held = await pool.query(
      `SELECT COALESCE(SUM(balance), 0) AS user_coins FROM nx_wallets`
    );

    const userCoins = Number(held.rows[0].user_coins);

    res.json({
      success: true,
      treasury: {
        total_supply: TOTAL_COIN_SUPPLY,
        reserve_balance: Number((TOTAL_COIN_SUPPLY - userCoins).toFixed(2)),
        fee_balance: Number(treasury.rows[0].fee_balance || 0)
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
      message: "The coin supply is fixed at 1,000,000,000 and cannot be increased."
    });
  })
);

app.get(
  "/api/admin/settings",
  authenticateToken,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const result = await pool.query(
      `SELECT setting_key, setting_value FROM nx_settings ORDER BY setting_key`
    );

    const settings = {};
    for (const row of result.rows) settings[row.setting_key] = row.setting_value;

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

    const textKeys = ["deposit_address", "deposit_network", "frontend_url"];
    const booleanKeys = ["referrals_enabled", "daily_rewards_enabled"];

    const updates = [];

    for (const [key, raw] of Object.entries(body)) {
      if (numericKeys.includes(key)) {
        const number = Number(raw);

        if (!Number.isFinite(number) || number < 0) {
          return res.status(400).json({
            success: false,
            message: `Invalid value for ${key}.`
          });
        }

        if (key === "token_rate" && number <= 0) {
          return res.status(400).json({
            success: false,
            message: "Token rate must be greater than zero."
          });
        }

        if (key === "platform_fee_percent" && number > 100) {
          return res.status(400).json({
            success: false,
            message: "Platform fee cannot exceed 100%."
          });
        }

        updates.push([key, String(number)]);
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
/* ---------- Admin: review withdrawal ---------- */

app.patch(
  "/api/admin/withdrawals/:id/review",
  authenticateToken,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const id = Number(req.params.id);
    const action = String(req.body.action || "").toLowerCase();
    const adminNote = cleanText(req.body.admin_note || "", 500);
    const txHash = cleanText(
      req.body.transaction_hash || req.body.txid,
      200
    );

    if (!Number.isSafeInteger(id) || id <= 0) {
      return res.status(400).json({
        success: false,
        message: "Invalid withdrawal ID."
      });
    }

    if (!["approve", "reject", "paid"].includes(action)) {
      return res.status(400).json({
        success: false,
        message: "Action must be approve, reject or paid."
      });
    }

    try {
      const result = await withTransaction(async client => {
        const found = await client.query(
          `SELECT * FROM nx_withdrawals
            WHERE id = $1
            FOR UPDATE`,
          [id]
        );

        if (!found.rows.length) {
          throw new Error("Withdrawal request not found.");
        }

        const w = found.rows[0];
        const current = String(w.status).toLowerCase();
        const amount = Number(w.amount);

        /* ---------- APPROVE ---------- */
        if (action === "approve") {
          if (current !== "pending") {
            throw new Error(`This withdrawal is already ${current}.`);
          }

          await client.query(
            `UPDATE nx_withdrawals
                SET status = 'approved'
              WHERE id = $1`,
            [id]
          );

          await addTransaction(
            client,
            w.user_id,
            "withdrawal",
            amount,
            "approved",
            adminNote || "Withdrawal approved by admin.",
            String(id)
          );

          return {
            status: "approved",
            amount,
            message: "Withdrawal approved. Send the payment, then use Mark Paid."
          };
        }

        /* ---------- MARK PAID ---------- */
        if (action === "paid") {
          if (current !== "approved") {
            throw new Error(
              `Only approved withdrawals can be marked paid. This one is ${current}.`
            );
          }

          if (!txHash) {
            throw new Error("A payment transaction hash is required.");
          }

          if (txHash.length < 32) {
            throw new Error(
              "Transaction hash is too short. Paste the complete payment TxID."
            );
          }

          await client.query(
            `UPDATE nx_withdrawals
                SET status = 'paid',
                    transaction_hash = $2
              WHERE id = $1`,
            [id, txHash]
          );

          await addTransaction(
            client,
            w.user_id,
            "withdrawal",
            amount,
            "paid",
            `Withdrawal paid. TX: ${txHash}`,
            String(id)
          );

          return {
            status: "paid",
            amount,
            transaction_hash: txHash,
            message: "Withdrawal marked as paid."
          };
        }

        /* ---------- REJECT ---------- */
        if (current !== "pending") {
          throw new Error(`This withdrawal is already ${current}.`);
        }

        await client.query(
          `UPDATE nx_wallets
              SET balance = balance + $2,
                  updated_at = NOW()
            WHERE user_id = $1`,
          [w.user_id, amount]
        );

        await client.query(
          `UPDATE nx_withdrawals
              SET status = 'rejected'
            WHERE id = $1`,
          [id]
        );

        await addLedger(
          client,
          w.user_id,
          "withdrawal_refund",
          amount,
          "in",
          String(id),
          "Withdrawal rejected; balance restored"
        );

        await addTransaction(
          client,
          w.user_id,
          "withdrawal",
          amount,
          "rejected",
          adminNote || "Withdrawal rejected by admin; balance restored.",
          String(id)
        );

        return {
          status: "rejected",
          amount,
          message: "Withdrawal rejected. Balance restored to the user."
        };
      });

      return res.json({ success: true, ...result });
    } catch (err) {
      return res.status(400).json({
        success: false,
        message: err.message || "Withdrawal review failed."
      });
    }
  })
);

/* ============================================================
   HEALTH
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
require("../nx-features")(app, {
  pool,
  authenticateToken,
  requireAdmin,
  asyncHandler,
  withTransaction,
  addLedger,
  getSetting,
  setSetting,
  positiveAmount,
  cleanText,
  pagination,
  getWallet,
  TOTAL_COIN_SUPPLY
});

/* ============================================================
   404 & ERROR HANDLING
   ============================================================ */

app.use("/api", (req, res) => {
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
  else if (message.includes("Minimum withdrawal")) status = 400;
  else if (message.includes("Minimum deposit")) status = 400;
  else if (message.includes("withdrawal limit")) status = 400;
  else if (message.includes("pending withdrawal")) status = 409;
  else if (message.includes("are required")) status = 400;
  else if (message.includes("is required")) status = 400;
  else if (message.includes("not available")) status = 400;
  else if (message.includes("Transaction hash")) status = 400;
  else if (message.includes("Underpaid")) status = 400;
  else if (message.includes("Waiting for confirmations")) status = 400;
  else if (message.includes("Only approved withdrawals")) status = 400;
  else if (message.includes("Action must be")) status = 400;
  else if (message.includes("provider is unavailable")) status = 503;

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
      console.log("----------------------------------");
      console.log("NFT NEXUS BACKEND IS RUNNING");
      console.log(`http://localhost:${PORT}`);
      console.log("PostgreSQL connected.");
      console.log("Database tables ready.");
      console.log("----------------------------------");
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

module.exports = app;
