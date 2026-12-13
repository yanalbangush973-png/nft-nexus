
/* ============================================================
   NFT NEXUS — COMPLETE BACKEND
   PART 1 OF 5

   CORE | DATABASE | SECURITY | HELPERS | TREASURY

   IMPORTANT:
   - Existing users and records are preserved.
   - No DROP TABLE or database reset.
   - Deposit principal: 3% unlocked + 97% locked.
   - Daily rewards are separate from deposit principal.
   - Fixed maximum supply: 1,000,000,000 NFT Coins.
   - No automatic blockchain payments.
   ============================================================ */

"use strict";

const express = require("express");
const { Pool } = require("pg");
const crypto = require("crypto");
require("dotenv").config();

const app = express();

const PORT = Number(process.env.PORT || 5000);
const TOKEN_SECRET =
  process.env.TOKEN_SECRET ||
  process.env.JWT_SECRET;

const TOTAL_COIN_SUPPLY = 1000000000;

if (!TOKEN_SECRET || TOKEN_SECRET.length < 32) {
  throw new Error(
    "TOKEN_SECRET or JWT_SECRET must contain at least 32 characters in .env"
  );
}

app.disable("x-powered-by");
app.use(express.json({ limit: "2mb" }));
app.use(express.urlencoded({ extended: true }));

/* ============================================================
   CORS
   ============================================================ */

const allowedOrigins = String(
  process.env.FRONTEND_ORIGIN || ""
)
  .split(",")
  .map(value => value.trim())
  .filter(Boolean);

app.use((req, res, next) => {
  const origin = req.headers.origin;

  if (
    !origin ||
    allowedOrigins.length === 0 ||
    allowedOrigins.includes(origin)
  ) {
    res.header(
      "Access-Control-Allow-Origin",
      origin || "*"
    );
  }

  res.header(
    "Access-Control-Allow-Methods",
    "GET, POST, PATCH, PUT, DELETE, OPTIONS"
  );

  res.header(
    "Access-Control-Allow-Headers",
    "Content-Type, Authorization"
  );

  res.header("Vary", "Origin");

  if (req.method === "OPTIONS") {
    return res.sendStatus(204);
  }

  next();
});

/* ============================================================
   DATABASE CONNECTION
   ============================================================ */

const pool = new Pool(
  process.env.DATABASE_URL
    ? {
        connectionString: process.env.DATABASE_URL,
        ssl:
          process.env.DATABASE_SSL === "true"
            ? { rejectUnauthorized: false }
            : undefined,
        max: 10
      }
    : {
        host:
          process.env.DB_HOST ||
          process.env.PGHOST ||
          "localhost",

        port: Number(
          process.env.DB_PORT ||
          process.env.PGPORT ||
          5432
        ),

        database:
          process.env.DB_NAME ||
          process.env.PGDATABASE,

        user:
          process.env.DB_USER ||
          process.env.PGUSER,

        password:
          process.env.DB_PASSWORD ||
          process.env.PGPASSWORD,

        max: 10,
        idleTimeoutMillis: 30000,
        connectionTimeoutMillis: 5000
      }
);

pool.on("error", error => {
  console.error(
    "NFT Nexus PostgreSQL pool error:",
    error.message
  );
});

/* ============================================================
   GENERAL HELPERS
   ============================================================ */

function asyncHandler(handler) {
  return (req, res, next) => {
    Promise.resolve(
      handler(req, res, next)
    ).catch(next);
  };
}

function cleanEmail(value) {
  return String(value || "")
    .trim()
    .toLowerCase();
}

function cleanText(value, maxLength = 200) {
  return String(value || "")
    .trim()
    .slice(0, maxLength);
}

function money(value) {
  const number = Number(value);

  if (
    !Number.isFinite(number) ||
    number < 0 ||
    number > 1000000000000
  ) {
    throw new Error("Invalid amount.");
  }

  return Number(number.toFixed(2));
}

function positiveAmount(value) {
  const number = Number(value);

  if (
    !Number.isFinite(number) ||
    number <= 0 ||
    number > 1000000000000
  ) {
    return null;
  }

  return Number(number.toFixed(2));
}

function generateReferralCode() {
  return crypto
    .randomBytes(5)
    .toString("hex")
    .toUpperCase();
}

function pakistanDate() {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Karachi",
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  }).format(new Date());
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

/* ============================================================
   PASSWORD SECURITY
   ============================================================ */

function hashPassword(password) {
  return new Promise((resolve, reject) => {
    const salt = crypto
      .randomBytes(16)
      .toString("hex");

    crypto.scrypt(
      password,
      salt,
      64,
      (error, derivedKey) => {
        if (error) return reject(error);

        resolve(
          `${salt}:${derivedKey.toString("hex")}`
        );
      }
    );
  });
}

function verifyPassword(password, storedHash) {
  return new Promise((resolve, reject) => {
    const [salt, key] = String(
      storedHash || ""
    ).split(":");

    if (!salt || !key) {
      return resolve(false);
    }

    crypto.scrypt(
      password,
      salt,
      64,
      (error, derivedKey) => {
        if (error) return reject(error);

        const original = Buffer.from(key, "hex");

        resolve(
          original.length === derivedKey.length &&
          crypto.timingSafeEqual(
            original,
            derivedKey
          )
        );
      }
    );
  });
}

/* ============================================================
   SESSION TOKEN
   ============================================================ */

function createToken(user) {
  const payload = Buffer.from(
    JSON.stringify({
      id: user.id,
      expires:
        Date.now() + 7 * 24 * 60 * 60 * 1000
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

  const suppliedBuffer = Buffer.from(
    signature,
    "hex"
  );

  const expectedBuffer = Buffer.from(
    expected,
    "hex"
  );

  if (
    suppliedBuffer.length !== expectedBuffer.length ||
    !crypto.timingSafeEqual(
      suppliedBuffer,
      expectedBuffer
    )
  ) {
    return null;
  }

  try {
    const data = JSON.parse(
      Buffer.from(payload, "base64url").toString()
    );

    if (!data.id || data.expires < Date.now()) {
      return null;
    }

    return data;
  } catch {
    return null;
  }
}

/* ============================================================
   DATABASE HELPERS
   ============================================================ */

async function getSetting(
  key,
  fallback = null,
  client = pool
) {
  const result = await client.query(
    `SELECT setting_value
     FROM nx_settings
     WHERE setting_key = $1`,
    [key]
  );

  return result.rows.length
    ? result.rows[0].setting_value
    : fallback;
}

async function setSetting(
  client,
  key,
  value
) {
  await client.query(
    `INSERT INTO nx_settings
     (setting_key, setting_value)
     VALUES ($1, $2)
     ON CONFLICT (setting_key)
     DO UPDATE SET
       setting_value = EXCLUDED.setting_value`,
    [key, String(value)]
  );
}

async function getWallet(client, userId) {
  const result = await client.query(
    `SELECT *
     FROM nx_wallets
     WHERE user_id = $1
     FOR UPDATE`,
    [userId]
  );

  if (!result.rows.length) {
    throw new Error("Wallet not found.");
  }

  return result.rows[0];
}

async function addTransaction(
  client,
  userId,
  type,
  amount,
  status,
  description,
  reference = null
) {
  await client.query(
    `INSERT INTO nx_transactions
     (user_id, type, amount, status, description, reference)
     VALUES ($1, $2, $3, $4, $5, $6)`,
    [
      userId,
      type,
      amount,
      status,
      description,
      reference
    ]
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
   DATABASE INITIALIZATION
   Safe additive setup. Existing data is not deleted.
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

    CREATE TABLE IF NOT EXISTS nx_referral_rewards (
      id BIGSERIAL PRIMARY KEY,
      order_id BIGINT NOT NULL REFERENCES nx_orders(id),
      user_id BIGINT NOT NULL REFERENCES nx_users(id),
      generation INTEGER NOT NULL,
      amount NUMERIC(24,2) NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE(order_id, user_id, generation)
    );

    CREATE TABLE IF NOT EXISTS nx_settings (
      setting_key VARCHAR(100) PRIMARY KEY,
      setting_value TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS nx_daily_rewards (
      id BIGSERIAL PRIMARY KEY,
      user_id BIGINT NOT NULL REFERENCES nx_users(id),
      reward_date DATE NOT NULL,
      reward_base NUMERIC(24,2) NOT NULL,
      reward_rate NUMERIC(8,4) NOT NULL,
      reward_amount NUMERIC(24,2) NOT NULL,
      status VARCHAR(20) NOT NULL DEFAULT 'paid',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE(user_id, reward_date)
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
      total_supply NUMERIC(24,2) NOT NULL,
      reserve_balance NUMERIC(24,2) NOT NULL,
      initialized BOOLEAN NOT NULL DEFAULT FALSE,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);

  /* ==========================================================
     ADDITIVE MIGRATIONS
     ========================================================== */

  await pool.query(`
    ALTER TABLE nx_wallets
      ADD COLUMN IF NOT EXISTS locked_balance
      NUMERIC(24,2) NOT NULL DEFAULT 0;

    ALTER TABLE nx_deposits
      ADD COLUMN IF NOT EXISTS coin_amount
      NUMERIC(24,2);

    ALTER TABLE nx_deposits
      ADD COLUMN IF NOT EXISTS unlocked_coins
      NUMERIC(24,2);

    ALTER TABLE nx_deposits
      ADD COLUMN IF NOT EXISTS locked_coins
      NUMERIC(24,2);

    ALTER TABLE nx_withdrawals
      ADD COLUMN IF NOT EXISTS transaction_hash TEXT;
  `);

  await pool.query(`
    CREATE INDEX IF NOT EXISTS nx_users_email_idx
      ON nx_users(email);

    CREATE INDEX IF NOT EXISTS nx_sessions_user_idx
      ON nx_sessions(user_id);

    CREATE INDEX IF NOT EXISTS nx_transactions_user_idx
      ON nx_transactions(user_id);

    CREATE INDEX IF NOT EXISTS nx_deposits_user_idx
      ON nx_deposits(user_id);

    CREATE INDEX IF NOT EXISTS nx_withdrawals_user_idx
      ON nx_withdrawals(user_id);

    CREATE INDEX IF NOT EXISTS nx_orders_buyer_idx
      ON nx_orders(buyer_id);

    CREATE INDEX IF NOT EXISTS nx_daily_rewards_user_date_idx
      ON nx_daily_rewards(user_id, reward_date);
  `);

  /* ==========================================================
     DEFAULT SETTINGS
     Existing admin settings are never overwritten.
     ========================================================== */

  const defaults = [
    ["minimum_deposit", "100"],
    ["minimum_withdrawal", "50"],
    ["token_rate", "1"],

    // Marketplace fee only.
    // Deposit and withdrawal commission are always zero.
    ["platform_fee_percent", "3"],

    ["deposit_address", ""],
    ["deposit_network", "TRC20"],
    ["frontend_url", ""],

    ["referrals_enabled", "false"],
    ["referral_level_1", "0"],
    ["referral_level_2", "0"],
    ["referral_level_3", "0"],

    ["daily_reward_rate", "3"],
    ["daily_rewards_enabled", "true"],

    ["coin_supply_total", String(TOTAL_COIN_SUPPLY)]
  ];

  for (const [key, value] of defaults) {
    await pool.query(
      `INSERT INTO nx_settings
       (setting_key, setting_value)
       VALUES ($1, $2)
       ON CONFLICT (setting_key) DO NOTHING`,
      [key, value]
    );
  }

  /* ==========================================================
     FIXED SUPPLY INITIALIZATION — ONCE ONLY

     Existing user balances and locked balances count as
     already issued coins.

     Treasury reserve = 1 billion - already issued coins.

     This block never resets an existing treasury.
     ========================================================== */

  await withTransaction(async client => {

    const existingTreasury = await client.query(
      `SELECT *
       FROM nx_treasury
       WHERE id = 1
       FOR UPDATE`
    );

    if (existingTreasury.rows.length === 0) {

      const issued = await client.query(`
        SELECT COALESCE(
          SUM(balance + locked_balance),
          0
        ) AS issued_coins
        FROM nx_wallets
      `);

      const alreadyIssued = Number(
        issued.rows[0].issued_coins || 0
      );

      const reserve = Math.max(
        0,
        Number(
          (TOTAL_COIN_SUPPLY - alreadyIssued).toFixed(2)
        )
      );

      await client.query(
        `INSERT INTO nx_treasury
         (id, total_supply, reserve_balance, initialized)
         VALUES (1, $1, $2, TRUE)
         ON CONFLICT (id) DO NOTHING`,
        [TOTAL_COIN_SUPPLY, reserve]
      );

      console.log(
        "NFT Nexus fixed coin supply initialized."
      );
    }
  });

  console.log("NFT Nexus database initialized safely.");
}

/* ============================================================
   END OF PART 1 OF 5

   PART 2 WILL CONTINUE IN THIS SAME FILE:

   - Authentication middleware
   - Admin permission middleware
   - Signup
   - Login
   - Logout
   - Current user
   - Dashboard
   - Wallet summary
   - Public configuration
   ============================================================ */

/* ============================================================
   NFT NEXUS — COMPLETE BACKEND
   PART 2 OF 5

   AUTHENTICATION | SIGNUP | LOGIN | LOGOUT
   USER PROFILE | DASHBOARD | WALLET SUMMARY
   ============================================================ */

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

    const tokenHash = crypto
      .createHash("sha256")
      .update(token)
      .digest("hex");

    const session = await pool.query(
      `SELECT
         s.id AS session_id,
         s.expires_at,
         u.*
       FROM nx_sessions s
       JOIN nx_users u ON u.id = s.user_id
       WHERE s.token_hash = $1
         AND s.user_id = $2
         AND s.expires_at > NOW()
       LIMIT 1`,
      [tokenHash, tokenData.id]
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

/* ============================================================
   ADMIN SECURITY
   ============================================================ */

function requireAdmin(req, res, next) {
  if (
    !req.user ||
    !["admin", "owner"].includes(
      String(req.user.role).toLowerCase()
    )
  ) {
    return res.status(403).json({
      success: false,
      message: "Administrator access required."
    });
  }

  next();
}

function requireOwner(req, res, next) {
  if (
    !req.user ||
    String(req.user.role).toLowerCase() !== "owner"
  ) {
    return res.status(403).json({
      success: false,
      message: "Owner access required."
    });
  }

  next();
}

/* ============================================================
   AUTH ROUTES — SIGNUP
   ============================================================ */

app.post(
  "/api/register",
  asyncHandler(async (req, res) => {

    const name = cleanText(
      req.body.name || req.body.full_name,
      120
    );

    const email = cleanEmail(req.body.email);

    const password = String(
      req.body.password || ""
    );

    const referralCode = cleanText(
      req.body.referral_code ||
      req.body.ref ||
      "",
      30
    ).toUpperCase();

    if (name.length < 2) {
      return res.status(400).json({
        success: false,
        message: "Please enter your full name."
      });
    }

    if (
      !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)
    ) {
      return res.status(400).json({
        success: false,
        message: "Please enter a valid email."
      });
    }

    if (password.length < 8) {
      return res.status(400).json({
        success: false,
        message: "Password must contain at least 8 characters."
      });
    }

    if (password.length > 128) {
      return res.status(400).json({
        success: false,
        message: "Password is too long."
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

    const result = await withTransaction(
      async client => {

        let referredBy = null;

        if (referralCode) {
          const referral = await client.query(
            `SELECT id
             FROM nx_users
             WHERE referral_code = $1
               AND status = 'active'
             LIMIT 1`,
            [referralCode]
          );

          if (!referral.rows.length) {
            throw new Error("Invalid referral code.");
          }

          referredBy = referral.rows[0].id;
        }

        let newReferralCode;

        for (let attempt = 0; attempt < 5; attempt++) {
          const candidate = generateReferralCode();

          const exists = await client.query(
            `SELECT id
             FROM nx_users
             WHERE referral_code = $1`,
            [candidate]
          );

          if (!exists.rows.length) {
            newReferralCode = candidate;
            break;
          }
        }

        if (!newReferralCode) {
          throw new Error(
            "Unable to generate referral code."
          );
        }

        const inserted = await client.query(
          `INSERT INTO nx_users
           (name, email, password_hash, referral_code, referred_by)
           VALUES ($1, $2, $3, $4, $5)
           RETURNING *`,
          [
            name,
            email,
            passwordHash,
            newReferralCode,
            referredBy
          ]
        );

        const user = inserted.rows[0];

        await client.query(
          `INSERT INTO nx_wallets (user_id)
           VALUES ($1)
           ON CONFLICT (user_id) DO NOTHING`,
          [user.id]
        );

        return user;
      }
    );

    res.status(201).json({
      success: true,
      message: "Account created successfully.",
      user: publicUser(result)
    });

  })
);

/* ============================================================
   AUTH ROUTES — LOGIN
   ============================================================ */

app.post(
  "/api/login",
  asyncHandler(async (req, res) => {

    const email = cleanEmail(req.body.email);

    const password = String(
      req.body.password || ""
    );

    if (!email || !password) {
      return res.status(400).json({
        success: false,
        message: "Email and password are required."
      });
    }

    const result = await pool.query(
      `SELECT *
       FROM nx_users
       WHERE email = $1
       LIMIT 1`,
      [email]
    );

    if (!result.rows.length) {
      return res.status(401).json({
        success: false,
        message: "Invalid email or password."
      });
    }

    const user = result.rows[0];

    const valid = await verifyPassword(
      password,
      user.password_hash
    );

    if (!valid) {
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

    const tokenHash = crypto
      .createHash("sha256")
      .update(token)
      .digest("hex");

    const expiresAt = new Date(
      Date.now() + 7 * 24 * 60 * 60 * 1000
    );

    await pool.query(
      `INSERT INTO nx_sessions
       (user_id, token_hash, expires_at)
       VALUES ($1, $2, $3)`,
      [user.id, tokenHash, expiresAt]
    );

    res.json({
      success: true,
      message: "Login successful.",
      token,
      user: publicUser(user)
    });

  })
);

/* ============================================================
   AUTH ROUTES — LOGOUT
   ============================================================ */

app.post(
  "/api/logout",
  authenticateToken,
  asyncHandler(async (req, res) => {

    const tokenHash = crypto
      .createHash("sha256")
      .update(req.token)
      .digest("hex");

    await pool.query(
      `DELETE FROM nx_sessions
       WHERE token_hash = $1`,
      [tokenHash]
    );

    res.json({
      success: true,
      message: "Logged out successfully."
    });

  })
);

/* ============================================================
   CURRENT USER
   ============================================================ */

app.get(
  "/api/me",
  authenticateToken,
  asyncHandler(async (req, res) => {

    res.json({
      success: true,
      user: publicUser(req.user)
    });

  })
);

/* ============================================================
   PUBLIC CONFIGURATION
   ============================================================ */

app.get(
  "/api/config",
  asyncHandler(async (req, res) => {

    const [
      network,
      depositAddress,
      minimumDeposit,
      minimumWithdrawal,
      tokenRate,
      marketplaceFee,
      dailyRewardRate,
      dailyRewardsEnabled
    ] = await Promise.all([

      getSetting("deposit_network", "TRC20"),

      getSetting("deposit_address", ""),

      getSetting("minimum_deposit", "100"),

      getSetting("minimum_withdrawal", "50"),

      getSetting("token_rate", "1"),

      getSetting("platform_fee_percent", "3"),

      getSetting("daily_reward_rate", "3"),

      getSetting("daily_rewards_enabled", "true")
    ]);

    res.json({
      success: true,

      network,

      deposit_network: network,

      deposit_address: depositAddress,

      minimum_deposit: Number(minimumDeposit),

      minimum_withdrawal: Number(minimumWithdrawal),

      token_rate: Number(tokenRate),

      // Marketplace fee only.
      // Deposit and withdrawal commission remain zero.
      platform_fee_percent: Number(marketplaceFee),

      deposit_commission_percent: 0,

      withdrawal_commission_percent: 0,

      commission_percent: 0,

      daily_reward_rate: Number(dailyRewardRate),

      daily_rewards_enabled:
        dailyRewardsEnabled === "true",

      total_coin_supply: TOTAL_COIN_SUPPLY
    });

  })
);

/* ============================================================
   WALLET SUMMARY
   ============================================================ */

app.get(
  "/api/wallet",
  authenticateToken,
  asyncHandler(async (req, res) => {

    const result = await pool.query(
      `SELECT *
       FROM nx_wallets
       WHERE user_id = $1`,
      [req.user.id]
    );

    if (!result.rows.length) {
      return res.status(404).json({
        success: false,
        message: "Wallet not found."
      });
    }

    const wallet = result.rows[0];

    const balance = Number(wallet.balance || 0);

    const lockedBalance = Number(
      wallet.locked_balance || 0
    );

    res.json({
      success: true,

      wallet: {
        balance,

        available_balance: balance,

        locked_balance: lockedBalance,

        total_balance:
          Number((balance + lockedBalance).toFixed(2)),

        total_deposit: Number(
          wallet.total_deposit || 0
        ),

        total_withdrawal: Number(
          wallet.total_withdrawal || 0
        ),

        total_earning: Number(
          wallet.total_earning || 0
        )
      }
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

    const walletResult = await pool.query(
      `SELECT *
       FROM nx_wallets
       WHERE user_id = $1`,
      [req.user.id]
    );

    const wallet = walletResult.rows[0] || {
      balance: 0,
      locked_balance: 0,
      total_deposit: 0,
      total_withdrawal: 0,
      total_earning: 0
    };

    const [
      depositResult,
      withdrawalResult,
      orderResult,
      nftResult
    ] = await Promise.all([

      pool.query(
        `SELECT
           COUNT(*) AS total,
           COUNT(*) FILTER (
             WHERE status = 'pending'
           ) AS pending
         FROM nx_deposits
         WHERE user_id = $1`,
        [req.user.id]
      ),

      pool.query(
        `SELECT
           COUNT(*) AS total,
           COUNT(*) FILTER (
             WHERE status = 'pending'
           ) AS pending
         FROM nx_withdrawals
         WHERE user_id = $1`,
        [req.user.id]
      ),

      pool.query(
        `SELECT
           COUNT(*) AS total,
           COALESCE(SUM(amount), 0) AS total_amount
         FROM nx_orders
         WHERE buyer_id = $1
            OR seller_id = $1`,
        [req.user.id]
      ),

      pool.query(
        `SELECT COUNT(*) AS total
         FROM nx_nfts
         WHERE owner_id = $1`,
        [req.user.id]
      )
    ]);

    const available = Number(wallet.balance || 0);

    const locked = Number(
      wallet.locked_balance || 0
    );

    res.json({
      success: true,

      user: publicUser(req.user),

      wallet: {
        balance: available,

        available_balance: available,

        locked_balance: locked,

        total_balance: Number(
          (available + locked).toFixed(2)
        ),

        total_deposit: Number(
          wallet.total_deposit || 0
        ),

        total_withdrawal: Number(
          wallet.total_withdrawal || 0
        ),

        total_earning: Number(
          wallet.total_earning || 0
        )
      },

      deposits: {
        total: Number(depositResult.rows[0].total),
        pending: Number(depositResult.rows[0].pending)
      },

      withdrawals: {
        total: Number(withdrawalResult.rows[0].total),
        pending: Number(withdrawalResult.rows[0].pending)
      },

      orders: {
        total: Number(orderResult.rows[0].total),
        total_amount: Number(
          orderResult.rows[0].total_amount
        )
      },

      nfts: {
        total: Number(nftResult.rows[0].total)
      }
    });

  })
);

/* ============================================================
   END OF PART 2 OF 5

   PART 3 WILL ADD:

   - Deposit requests
   - Deposit history
   - Admin deposit approval / rejection
   - 3% unlocked + 97% locked allocation
   - Manual withdrawal requests
   - Withdrawal history
   - Admin withdrawal approval / rejection
   - Daily 3% reward engine
   - Fixed reserve protection
   ============================================================ */

/* ============================================================
   PART 3 OF 5 — DEPOSITS, WITHDRAWALS & REWARDS
   ============================================================ */

/* ---------- DEPOSIT REQUEST ---------- */

app.post(
  "/api/deposit",
  authenticateToken,
  asyncHandler(async (req, res) => {
    const amount = positiveAmount(
      req.body.amount_usdt ?? req.body.amount
    );

    const txid = cleanText(
      req.body.transaction_hash || req.body.txid,
      180
    );

    if (!amount || !txid) {
      return res.status(400).json({
        success: false,
        message: "Valid amount and transaction hash are required."
      });
    }

    const minimum = Number(
      await getSetting("minimum_deposit", "100")
    );

    if (amount < minimum) {
      return res.status(400).json({
        success: false,
        message: `Minimum deposit is ${minimum} USDT.`
      });
    }

    const network = await getSetting(
      "deposit_network",
      "TRC20"
    );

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
      "deposit",
      amount,
      "pending",
      "Deposit request submitted.",
      String(result.rows[0].id)
    );

    res.status(201).json({
      success: true,
      message: "Deposit request submitted for admin verification.",
      deposit: result.rows[0]
    });
  })
);

app.post(
  "/api/deposits",
  authenticateToken,
  asyncHandler(async (req, res) => {
    req.url = "/api/deposit";
    return res.status(404).json({
      success: false,
      message: "Use POST /api/deposit."
    });
  })
);

/* ---------- USER DEPOSIT HISTORY ---------- */

async function getUserDeposits(req, res) {
  const result = await pool.query(
    `SELECT
       d.*,
       d.amount AS amount_usdt,
       d.transaction_hash AS txid
     FROM nx_deposits d
     WHERE d.user_id = $1
     ORDER BY d.created_at DESC`,
    [req.user.id]
  );

  res.json({
    success: true,
    deposits: result.rows,
    requests: result.rows
  });
}

app.get(
  ["/api/deposits", "/api/deposits/my"],
  authenticateToken,
  asyncHandler(getUserDeposits)
);

/* ---------- ADMIN DEPOSIT REVIEW ---------- */

async function reviewDeposit(req, res) {
  const depositId = Number(req.params.id);
  const action = String(
    req.body.action || req.body.status || ""
  ).toLowerCase();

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

  const approving = ["approve", "approved"].includes(action);

  const deposit = await withTransaction(async client => {
    const found = await client.query(
      `SELECT *
       FROM nx_deposits
       WHERE id = $1
       FOR UPDATE`,
      [depositId]
    );

    if (!found.rows.length) {
      throw new Error("Deposit not found.");
    }

    const row = found.rows[0];

    if (row.status !== "pending") {
      throw new Error("This deposit has already been reviewed.");
    }

    if (!approving) {
      const updated = await client.query(
        `UPDATE nx_deposits
         SET status = 'rejected',
             admin_note = $2,
             reviewed_at = NOW()
         WHERE id = $1
         RETURNING *`,
        [depositId, note]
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

    const rate = Number(
      await getSetting("token_rate", "1", client)
    );

    if (!Number.isFinite(rate) || rate <= 0) {
      throw new Error("Invalid coin conversion rate.");
    }

    const coinAmount = Number(
      (Number(row.amount) * rate).toFixed(2)
    );

    const unlocked = Number(
      (coinAmount * 0.03).toFixed(2)
    );

    const locked = Number(
      (coinAmount - unlocked).toFixed(2)
    );

    const treasuryResult = await client.query(
      `SELECT *
       FROM nx_treasury
       WHERE id = 1
       FOR UPDATE`
    );

    if (!treasuryResult.rows.length) {
      throw new Error("Treasury is not initialized.");
    }

    const treasury = treasuryResult.rows[0];

    if (Number(treasury.reserve_balance) < coinAmount) {
      throw new Error("Insufficient treasury reserve for deposit allocation.");
    }

    const wallet = await getWallet(client, row.user_id);

    await client.query(
      `UPDATE nx_wallets
       SET balance = balance + $2,
           locked_balance = locked_balance + $3,
           total_deposit = total_deposit + $4,
           updated_at = NOW()
       WHERE user_id = $1`,
      [row.user_id, unlocked, locked, coinAmount]
    );

    await client.query(
      `UPDATE nx_treasury
       SET reserve_balance = reserve_balance - $1,
           updated_at = NOW()
       WHERE id = 1`,
      [coinAmount]
    );

    await client.query(
      `UPDATE nx_deposits
       SET status = 'approved',
           coin_amount = $2,
           unlocked_coins = $3,
           locked_coins = $4,
           admin_note = $5,
           reviewed_at = NOW()
       WHERE id = $1`,
      [depositId, coinAmount, unlocked, locked, note]
    );

    await client.query(
      `INSERT INTO nx_coin_ledger
       (user_id, entry_type, amount, direction, reference, description)
       VALUES
       ($1, 'deposit_unlocked', $2, 'out', $3, '3% unlocked deposit allocation'),
       ($1, 'deposit_locked', $4, 'out', $3, '97% locked deposit allocation')`,
      [row.user_id, unlocked, String(depositId), locked]
    );

    await addTransaction(
      client,
      row.user_id,
      "deposit",
      coinAmount,
      "approved",
      "Deposit approved: 3% unlocked and 97% locked.",
      String(depositId)
    );

    return {
      ...row,
      status: "approved",
      coin_amount: coinAmount,
      unlocked_coins: unlocked,
      locked_coins: locked,
      previous_wallet: {
        balance: Number(wallet.balance),
        locked_balance: Number(wallet.locked_balance)
      }
    };
  });

  res.json({
    success: true,
    message: approving
      ? "Deposit approved and coins allocated."
      : "Deposit rejected.",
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
  asyncHandler(async (req, res) => {
    req.body.action = "approve";
    return reviewDeposit(req, res);
  })
);

app.patch(
  "/api/admin/deposits/:id/reject",
  authenticateToken,
  requireAdmin,
  asyncHandler(async (req, res) => {
    req.body.action = "reject";
    return reviewDeposit(req, res);
  })
);

/* ---------- WITHDRAWAL REQUEST ---------- */

app.post(
  ["/api/withdraw", "/api/withdrawals"],
  authenticateToken,
  asyncHandler(async (req, res) => {
    const amount = positiveAmount(
      req.body.amount_coins ??
      req.body.amount ??
      req.body.amount_usdt
    );

    const address = cleanText(
      req.body.wallet_address ||
      req.body.address,
      250
    );

    if (!amount || !address) {
      return res.status(400).json({
        success: false,
        message: "Valid amount and wallet address are required."
      });
    }

    const minimum = Number(
      await getSetting("minimum_withdrawal", "50")
    );

    if (amount < minimum) {
      return res.status(400).json({
        success: false,
        message: `Minimum withdrawal is ${minimum}.`
      });
    }

    const result = await withTransaction(async client => {
      const wallet = await getWallet(client, req.user.id);

      if (Number(wallet.balance) < amount) {
        throw new Error("Insufficient available coin balance.");
      }

      const recent = await client.query(
        `SELECT id
         FROM nx_withdrawals
         WHERE user_id = $1
           AND created_at > NOW() - INTERVAL '24 hours'
           AND status IN ('pending', 'approved', 'paid')
         LIMIT 1`,
        [req.user.id]
      );

      if (recent.rows.length) {
        throw new Error(
          "Only one withdrawal request is allowed within 24 hours."
        );
      }

      await client.query(
        `UPDATE nx_wallets
         SET balance = balance - $2,
             updated_at = NOW()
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
      withdrawal: result
    });
  })
);

/* ---------- USER WITHDRAWAL HISTORY ---------- */

async function getUserWithdrawals(req, res) {
  const result = await pool.query(
    `SELECT
       w.*,
       w.wallet_address AS address,
       w.amount AS amount_coins
     FROM nx_withdrawals w
     WHERE w.user_id = $1
     ORDER BY w.created_at DESC`,
    [req.user.id]
  );

  res.json({
    success: true,
    withdrawals: result.rows,
    requests: result.rows
  });
}

app.get(
  ["/api/withdrawals", "/api/withdrawals/my"],
  authenticateToken,
  asyncHandler(getUserWithdrawals)
);

/* ---------- ADMIN WITHDRAWAL REVIEW ---------- */

async function reviewWithdrawal(req, res) {
  const id = Number(req.params.id);
  const action = String(
    req.body.action || req.body.status || ""
  ).toLowerCase();

  const note = cleanText(req.body.admin_note || req.body.note, 500);
  const txid = cleanText(
    req.body.transaction_hash || req.body.txid,
    180
  );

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
      `SELECT *
       FROM nx_withdrawals
       WHERE id = $1
       FOR UPDATE`,
      [id]
    );

    if (!found.rows.length) {
      throw new Error("Withdrawal not found.");
    }

    const withdrawal = found.rows[0];

    if (withdrawal.status !== "pending" &&
        !(withdrawal.status === "approved" && action === "paid")) {
      throw new Error("Withdrawal has already been reviewed.");
    }

    if (action === "reject" || action === "rejected") {
      await client.query(
        `UPDATE nx_wallets
         SET balance = balance + $2,
             updated_at = NOW()
         WHERE user_id = $1`,
        [withdrawal.user_id, withdrawal.amount]
      );

      await client.query(
        `UPDATE nx_withdrawals
         SET status = 'rejected',
             admin_note = $2,
             reviewed_at = NOW()
         WHERE id = $1`,
        [id, note]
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

    if (action === "paid" && !txid) {
      throw new Error(
        "Enter the external payment transaction hash before marking paid."
      );
    }

    if (action === "paid") {
      await client.query(
        `UPDATE nx_withdrawals
         SET status = 'paid',
             transaction_hash = $2,
             admin_note = $3,
             reviewed_at = NOW()
         WHERE id = $1`,
        [id, txid, note]
      );

      await client.query(
        `UPDATE nx_wallets
         SET total_withdrawal = total_withdrawal + $2,
             updated_at = NOW()
         WHERE user_id = $1`,
        [withdrawal.user_id, withdrawal.amount]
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

    await client.query(
      `UPDATE nx_withdrawals
       SET status = 'approved',
           admin_note = $2,
           reviewed_at = NOW()
       WHERE id = $1`,
      [id, note]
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
  asyncHandler(async (req, res) => {
    req.body.action = "approve";
    return reviewWithdrawal(req, res);
  })
);

app.patch(
  "/api/admin/withdrawals/:id/reject",
  authenticateToken,
  requireAdmin,
  asyncHandler(async (req, res) => {
    req.body.action = "reject";
    return reviewWithdrawal(req, res);
  })
);

/* ---------- DAILY REWARD ENGINE ---------- */

async function processDailyRewards() {
  const enabled = await getSetting(
    "daily_rewards_enabled",
    "true"
  );

  if (enabled !== "true") {
    return {
      processed: 0,
      message: "Daily rewards are disabled."
    };
  }

  const rate = Number(
    await getSetting("daily_reward_rate", "3")
  );

  if (!Number.isFinite(rate) || rate <= 0 || rate > 100) {
    throw new Error("Invalid daily reward rate.");
  }

  const rewardDate = pakistanDate();

  return withTransaction(async client => {
    const treasuryResult = await client.query(
      `SELECT *
       FROM nx_treasury
       WHERE id = 1
       FOR UPDATE`
    );

    if (!treasuryResult.rows.length) {
      throw new Error("Treasury not initialized.");
    }

    let reserve = Number(
      treasuryResult.rows[0].reserve_balance
    );

    const eligible = await client.query(
      `SELECT
         d.user_id,
         SUM(COALESCE(d.coin_amount, d.amount)) AS reward_base
       FROM nx_deposits d
       WHERE d.status = 'approved'
       GROUP BY d.user_id
       ORDER BY d.user_id`
    );

    let processed = 0;
    let totalPaid = 0;

    for (const item of eligible.rows) {
      const base = Number(item.reward_base || 0);
      const reward = Number(
        (base * rate / 100).toFixed(2)
      );

      if (reward <= 0 || reserve < reward) {
        continue;
      }

      const alreadyPaid = await client.query(
        `SELECT id
         FROM nx_daily_rewards
         WHERE user_id = $1
           AND reward_date = $2
         LIMIT 1`,
        [item.user_id, rewardDate]
      );

      if (alreadyPaid.rows.length) continue;

      await client.query(
        `INSERT INTO nx_daily_rewards
         (user_id, reward_date, reward_base, reward_rate, reward_amount, status)
         VALUES ($1, $2, $3, $4, $5, 'paid')
         ON CONFLICT (user_id, reward_date) DO NOTHING`,
        [
          item.user_id,
          rewardDate,
          base,
          rate,
          reward
        ]
      );

      const walletUpdate = await client.query(
        `UPDATE nx_wallets
         SET balance = balance + $2,
             total_earning = total_earning + $2,
             updated_at = NOW()
         WHERE user_id = $1
         RETURNING user_id`,
        [item.user_id, reward]
      );

      if (!walletUpdate.rows.length) {
        throw new Error("Reward wallet not found.");
      }

      await client.query(
        `INSERT INTO nx_coin_ledger
         (user_id, entry_type, amount, direction, reference, description)
         VALUES ($1, 'daily_reward', $2, 'out', $3, $4)`,
        [
          item.user_id,
          reward,
          rewardDate,
          `Daily ${rate}% reward`
        ]
      );

      await addTransaction(
        client,
        item.user_id,
        "daily_reward",
        reward,
        "paid",
        `Daily ${rate}% reward on approved deposit principal.`,
        rewardDate
      );

      reserve = Number((reserve - reward).toFixed(2));
      totalPaid = Number((totalPaid + reward).toFixed(2));
      processed++;
    }

    await client.query(
      `UPDATE nx_treasury
       SET reserve_balance = $1,
           updated_at = NOW()
       WHERE id = 1`,
      [reserve]
    );

    return {
      processed,
      total_paid: totalPaid,
      reserve_remaining: reserve,
      reward_date: rewardDate,
      rate
    };
  });
}

/* Admin manually triggers daily processing. */
app.post(
  "/api/admin/rewards/process",
  authenticateToken,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const result = await processDailyRewards();

    res.json({
      success: true,
      message: "Daily reward processing completed.",
      ...result
    });
  })
);

/* ---------- REWARD SUMMARY & HISTORY ---------- */

app.get(
  "/api/rewards/summary",
  authenticateToken,
  asyncHandler(async (req, res) => {
    const result = await pool.query(
      `SELECT
         COALESCE(SUM(COALESCE(coin_amount, amount)), 0) AS reward_base
       FROM nx_deposits
       WHERE user_id = $1
         AND status = 'approved'`,
      [req.user.id]
    );

    const history = await pool.query(
      `SELECT
         COALESCE(SUM(reward_amount), 0) AS total_rewards,
         COUNT(*) AS reward_days
       FROM nx_daily_rewards
       WHERE user_id = $1
         AND status = 'paid'`,
      [req.user.id]
    );

    const base = Number(result.rows[0].reward_base || 0);
    const rate = Number(
      await getSetting("daily_reward_rate", "3")
    );

    res.json({
      success: true,
      reward_base: base,
      daily_reward_rate: rate,
      estimated_daily_reward: Number(
        (base * rate / 100).toFixed(2)
      ),
      total_rewards: Number(
        history.rows[0].total_rewards
      ),
      reward_days: Number(history.rows[0].reward_days),
      guaranteed: false
    });
  })
);

app.get(
  "/api/rewards/history",
  authenticateToken,
  asyncHandler(async (req, res) => {
    const result = await pool.query(
      `SELECT *
       FROM nx_daily_rewards
       WHERE user_id = $1
       ORDER BY reward_date DESC
       LIMIT 365`,
      [req.user.id]
    );

    res.json({
      success: true,
      rewards: result.rows,
      history: result.rows
    });
  })
);

/* ============================================================
   END OF PART 3 OF 5
   ============================================================ */

/* ============================================================
   PART 4 OF 5 — NFT MARKETPLACE, ORDERS & REFERRALS
   ============================================================ */

/* ---------- MARKETPLACE LISTINGS ---------- */

async function getMarketplace(req, res) {
  const result = await pool.query(
    `SELECT
       n.*,
       u.name AS seller_name
     FROM nx_nfts n
     LEFT JOIN nx_users u ON u.id = n.owner_id
     WHERE n.status = 'available'
     ORDER BY n.created_at DESC`
  );

  res.json({
    success: true,
    nfts: result.rows,
    items: result.rows
  });
}

app.get(
  ["/api/nfts", "/api/marketplace"],
  asyncHandler(getMarketplace)
);

/* ---------- CREATE NFT ---------- */

app.post(
  "/api/nfts",
  authenticateToken,
  asyncHandler(async (req, res) => {
    const title = cleanText(req.body.title, 180);
    const description = cleanText(req.body.description, 5000);
    const imageUrl = cleanText(
      req.body.image_url || req.body.image,
      1000
    );
    const price = positiveAmount(
      req.body.price || req.body.price_coins
    );

    if (!title || !price) {
      return res.status(400).json({
        success: false,
        message: "NFT title and valid price are required."
      });
    }

    if (
      imageUrl &&
      !/^https?:\/\/\S+$/i.test(imageUrl)
    ) {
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
      [
        title,
        description,
        imageUrl,
        price,
        req.user.id
      ]
    );

    res.status(201).json({
      success: true,
      message: "NFT listing created.",
      nft: result.rows[0]
    });
  })
);

/* ---------- NFT PURCHASE ---------- */

async function purchaseNFT(req, res) {
  const nftId = Number(
    req.params.id
  );

  if (!Number.isSafeInteger(nftId) || nftId <= 0) {
    return res.status(400).json({
      success: false,
      message: "Invalid NFT ID."
    });
  }

  const order = await withTransaction(async client => {
    const nftResult = await client.query(
      `SELECT *
       FROM nx_nfts
       WHERE id = $1
       FOR UPDATE`,
      [nftId]
    );

    if (!nftResult.rows.length) {
      throw new Error("NFT not found.");
    }

    const nft = nftResult.rows[0];

    if (nft.status !== "available") {
      throw new Error("This NFT is no longer available.");
    }

    if (Number(nft.owner_id) === Number(req.user.id)) {
      throw new Error("You cannot purchase your own NFT.");
    }

    const buyerWallet = await getWallet(
      client,
      req.user.id
    );

    const price = Number(nft.price);

    if (Number(buyerWallet.balance) < price) {
      throw new Error("Insufficient available coin balance.");
    }

    const feeRate = Number(
      await getSetting(
        "platform_fee_percent",
        "3",
        client
      )
    );

    if (
      !Number.isFinite(feeRate) ||
      feeRate < 0 ||
      feeRate > 100
    ) {
      throw new Error("Invalid marketplace fee.");
    }

    const fee = Number(
      (price * feeRate / 100).toFixed(2)
    );

    const sellerAmount = Number(
      (price - fee).toFixed(2)
    );

    await client.query(
      `UPDATE nx_wallets
       SET balance = balance - $2,
           updated_at = NOW()
       WHERE user_id = $1`,
      [req.user.id, price]
    );

    if (nft.owner_id) {
      await client.query(
        `UPDATE nx_wallets
         SET balance = balance + $2,
             updated_at = NOW()
         WHERE user_id = $1`,
        [nft.owner_id, sellerAmount]
      );
    }

    const orderResult = await client.query(
      `INSERT INTO nx_orders
       (buyer_id, seller_id, nft_id, amount, platform_fee, status)
       VALUES ($1, $2, $3, $4, $5, 'completed')
       RETURNING *`,
      [
        req.user.id,
        nft.owner_id,
        nft.id,
        price,
        fee
      ]
    );

    await client.query(
      `UPDATE nx_nfts
       SET status = 'sold'
       WHERE id = $1`,
      [nft.id]
    );

    await addTransaction(
      client,
      req.user.id,
      "nft_purchase",
      price,
      "completed",
      `Purchased NFT: ${nft.title}`,
      String(orderResult.rows[0].id)
    );

    if (nft.owner_id) {
      await addTransaction(
        client,
        nft.owner_id,
        "nft_sale",
        sellerAmount,
        "completed",
        `NFT sold: ${nft.title}`,
        String(orderResult.rows[0].id)
      );
    }

    return {
      ...orderResult.rows[0],
      nft_title: nft.title,
      buyer_email: req.user.email,
      seller_amount: sellerAmount,
      commission_usdt: fee
    };
  });

  res.json({
    success: true,
    message: "NFT purchased successfully.",
    order
  });
}

app.post(
  "/api/nfts/:id/buy",
  authenticateToken,
  asyncHandler(purchaseNFT)
);

app.post(
  "/api/marketplace/buy/:id",
  authenticateToken,
  asyncHandler(purchaseNFT)
);

/* ---------- USER ORDERS ---------- */

async function getOrders(req, res) {
  const result = await pool.query(
    `SELECT
       o.*,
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
     WHERE o.buyer_id = $1
        OR o.seller_id = $1
     ORDER BY o.created_at DESC`,
    [req.user.id]
  );

  res.json({
    success: true,
    orders: result.rows
  });
}

app.get(
  ["/api/orders", "/api/orders/my"],
  authenticateToken,
  asyncHandler(getOrders)
);

/* ---------- USER TRANSACTIONS ---------- */

app.get(
  ["/api/transactions", "/api/transactions/my"],
  authenticateToken,
  asyncHandler(async (req, res) => {
    const result = await pool.query(
      `SELECT *
       FROM nx_transactions
       WHERE user_id = $1
       ORDER BY created_at DESC
       LIMIT 500`,
      [req.user.id]
    );

    res.json({
      success: true,
      transactions: result.rows
    });
  })
);

/* ---------- REFERRAL SUMMARY ---------- */

app.get(
  ["/api/referrals", "/api/referrals/summary"],
  authenticateToken,
  asyncHandler(async (req, res) => {
    const user = req.user;

    const referrals = await pool.query(
      `SELECT
         id,
         name,
         email,
         status,
         created_at
       FROM nx_users
       WHERE referred_by = $1
       ORDER BY created_at DESC`,
      [user.id]
    );

    const frontendUrl = await getSetting(
      "frontend_url",
      ""
    );

    const baseUrl = frontendUrl.replace(/\/+$/, "");

    const referralLink = baseUrl
      ? `${baseUrl}/signup.html?ref=${encodeURIComponent(user.referral_code)}`
      : `/signup.html?ref=${encodeURIComponent(user.referral_code)}`;

    res.json({
      success: true,

      referral_code: user.referral_code,

      referral_link: referralLink,

      total_referrals: referrals.rows.length,

      active_referrals: referrals.rows.filter(
        item => item.status === "active"
      ).length,

      referrals: referrals.rows,

      rewards_enabled: false,

      commission_paid: 0,

      message:
        "Referral links are active. Referral rewards and commissions are currently disabled."
    });
  })
);

/* ============================================================
   END OF PART 4 OF 5
   ============================================================ */

/* ============================================================
   PART 5 OF 5 — ADMIN, TREASURY, SETTINGS & STARTUP
   ============================================================ */

/* ---------- ADMIN DASHBOARD ---------- */

app.get(
  "/api/admin/dashboard",
  authenticateToken,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const [
      users,
      deposits,
      withdrawals,
      nfts,
      orders,
      rewards,
      treasury
    ] = await Promise.all([
      pool.query(`
        SELECT
          COUNT(*) AS total,
          COUNT(*) FILTER (WHERE status = 'active') AS active
        FROM nx_users
      `),

      pool.query(`
        SELECT
          COUNT(*) AS total,
          COUNT(*) FILTER (WHERE status = 'pending') AS pending,
          COALESCE(SUM(amount) FILTER (WHERE status = 'approved'), 0) AS approved_amount
        FROM nx_deposits
      `),

      pool.query(`
        SELECT
          COUNT(*) AS total,
          COUNT(*) FILTER (WHERE status = 'pending') AS pending,
          COALESCE(SUM(amount) FILTER (WHERE status = 'paid'), 0) AS paid_amount
        FROM nx_withdrawals
      `),

      pool.query(`
        SELECT COUNT(*) AS active
        FROM nx_nfts
        WHERE status = 'available'
      `),

      pool.query(`
        SELECT
          COUNT(*) AS total,
          COUNT(*) FILTER (WHERE status = 'completed') AS completed,
          COALESCE(SUM(amount), 0) AS volume
        FROM nx_orders
      `),

      pool.query(`
        SELECT COALESCE(SUM(reward_amount), 0) AS paid
        FROM nx_daily_rewards
        WHERE status = 'paid'
      `),

      pool.query(`
        SELECT total_supply, reserve_balance
        FROM nx_treasury
        WHERE id = 1
      `)
    ]);

    const u = users.rows[0];
    const d = deposits.rows[0];
    const w = withdrawals.rows[0];
    const o = orders.rows[0];
    const t = treasury.rows[0] || {
      total_supply: TOTAL_COIN_SUPPLY,
      reserve_balance: 0
    };

    res.json({
      success: true,

      users: {
        total: Number(u.total),
        active: Number(u.active)
      },

      deposits: {
        total: Number(d.total),
        pending: Number(d.pending),
        approved_amount: Number(d.approved_amount)
      },

      withdrawals: {
        total: Number(w.total),
        pending: Number(w.pending),
        paid_amount: Number(w.paid_amount)
      },

      marketplace: {
        active_nfts: Number(nfts.rows[0].active)
      },

      orders: {
        total: Number(o.total),
        completed: Number(o.completed),
        volume: Number(o.volume)
      },

      total_rewards_paid: Number(rewards.rows[0].paid),

      pending_deposits: Number(d.pending),
      pending_withdrawals: Number(w.pending),
      active_nfts: Number(nfts.rows[0].active),
      completed_orders: Number(o.completed),

      treasury: {
        total_supply: Number(t.total_supply),
        reserve_balance: Number(t.reserve_balance)
      }
    });
  })
);

/* ---------- ADMIN DEPOSIT LIST ---------- */

app.get(
  "/api/admin/deposits",
  authenticateToken,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const result = await pool.query(`
      SELECT
        d.*,
        d.amount AS amount_usdt,
        d.transaction_hash AS txid,
        u.name AS user_name,
        u.email AS user_email
      FROM nx_deposits d
      JOIN nx_users u ON u.id = d.user_id
      ORDER BY d.created_at DESC
      LIMIT 1000
    `);

    res.json({
      success: true,
      deposits: result.rows,
      requests: result.rows
    });
  })
);

/* ---------- ADMIN WITHDRAWAL LIST ---------- */

app.get(
  "/api/admin/withdrawals",
  authenticateToken,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const result = await pool.query(`
      SELECT
        w.*,
        w.wallet_address AS address,
        u.name AS user_name,
        u.email AS user_email
      FROM nx_withdrawals w
      JOIN nx_users u ON u.id = w.user_id
      ORDER BY w.created_at DESC
      LIMIT 1000
    `);

    res.json({
      success: true,
      withdrawals: result.rows,
      requests: result.rows
    });
  })
);

/* ---------- ADMIN ALL REQUESTS ---------- */

app.get(
  "/api/admin/requests",
  authenticateToken,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const [deposits, withdrawals] = await Promise.all([
      pool.query(`
        SELECT d.*, u.name AS user_name, u.email AS user_email
        FROM nx_deposits d
        JOIN nx_users u ON u.id = d.user_id
        WHERE d.status = 'pending'
        ORDER BY d.created_at DESC
      `),

      pool.query(`
        SELECT w.*, u.name AS user_name, u.email AS user_email
        FROM nx_withdrawals w
        JOIN nx_users u ON u.id = w.user_id
        WHERE w.status = 'pending'
        ORDER BY w.created_at DESC
      `)
    ]);

    res.json({
      success: true,
      deposits: { requests: deposits.rows },
      withdrawals: { requests: withdrawals.rows }
    });
  })
);

/* ---------- ADMIN USERS ---------- */

app.get(
  "/api/admin/users",
  authenticateToken,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const result = await pool.query(`
      SELECT
        u.id,
        u.name,
        u.name AS full_name,
        u.email,
        u.role,
        u.status,
        u.status AS is_active,
        u.referral_code,
        u.created_at,
        COALESCE(w.balance, 0) AS balance,
        COALESCE(w.locked_balance, 0) AS locked_balance,
        COALESCE(w.total_deposit, 0) AS total_deposit
      FROM nx_users u
      LEFT JOIN nx_wallets w ON w.user_id = u.id
      ORDER BY u.created_at DESC
      LIMIT 2000
    `);

    res.json({
      success: true,
      users: result.rows
    });
  })
);

/* ---------- ADMIN USER STATUS ---------- */

app.patch(
  "/api/admin/users/:id/status",
  authenticateToken,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const id = Number(req.params.id);

    const status = String(
      req.body.status ||
      (req.body.is_active === false ? "suspended" : "active")
    ).toLowerCase();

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
      `UPDATE nx_users
       SET status = $2
       WHERE id = $1
         AND role NOT IN ('admin', 'owner')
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
      await pool.query(
        `DELETE FROM nx_sessions WHERE user_id = $1`,
        [id]
      );
    }

    res.json({
      success: true,
      message: "User status updated.",
      user: result.rows[0]
    });
  })
);

/* ---------- ADMIN ORDERS ---------- */

app.get(
  "/api/admin/orders",
  authenticateToken,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const result = await pool.query(`
      SELECT
        o.*,
        n.title AS nft_title,
        buyer.email AS buyer_email,
        seller.email AS seller_email,
        o.amount AS price_usdt,
        o.platform_fee AS commission_usdt
      FROM nx_orders o
      LEFT JOIN nx_nfts n ON n.id = o.nft_id
      LEFT JOIN nx_users buyer ON buyer.id = o.buyer_id
      LEFT JOIN nx_users seller ON seller.id = o.seller_id
      ORDER BY o.created_at DESC
      LIMIT 2000
    `);

    res.json({
      success: true,
      orders: result.rows
    });
  })
);

/* ---------- TREASURY SUMMARY ---------- */

app.get(
  "/api/admin/treasury",
  authenticateToken,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const result = await pool.query(`
      SELECT *
      FROM nx_treasury
      WHERE id = 1
    `);

    if (!result.rows.length) {
      return res.status(404).json({
        success: false,
        message: "Treasury not initialized."
      });
    }

    const issued = await pool.query(`
      SELECT COALESCE(
        SUM(balance + locked_balance),
        0
      ) AS user_wallet_coins
      FROM nx_wallets
    `);

    const rewards = await pool.query(`
      SELECT COALESCE(
        SUM(reward_amount),
        0
      ) AS total_rewards_paid
      FROM nx_daily_rewards
      WHERE status = 'paid'
    `);

    res.json({
      success: true,
      treasury: result.rows[0],
      user_wallet_coins: Number(
        issued.rows[0].user_wallet_coins
      ),
      total_rewards_paid: Number(
        rewards.rows[0].total_rewards_paid
      )
    });
  })
);

/* ---------- TREASURY RESERVE ADDITION ---------- */

/*
  The supply is fixed at one billion.
  Do not create or mint additional coins through an admin button.
  Reserve can only be replenished by a separately audited
  transfer from already-issued/unallocated coins.
*/

app.post(
  "/api/admin/treasury/add-reserve",
  authenticateToken,
  requireOwner,
  asyncHandler(async (req, res) => {
    return res.status(400).json({
      success: false,
      message:
        "New coin creation is disabled. The fixed supply cannot be increased."
    });
  })
);

/* ---------- ADMIN SETTINGS ---------- */

app.get(
  "/api/admin/settings",
  authenticateToken,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const result = await pool.query(`
      SELECT setting_key, setting_value
      FROM nx_settings
      ORDER BY setting_key
    `);

    const settings = {};

    for (const row of result.rows) {
      settings[row.setting_key] = row.setting_value;
    }

    res.json({
      success: true,
      settings
    });
  })
);

app.patch(
  "/api/admin/settings",
  authenticateToken,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const body = req.body.settings || req.body;

    const allowed = new Set([
      "minimum_deposit",
      "minimum_withdrawal",
      "token_rate",
      "platform_fee_percent",
      "deposit_address",
      "deposit_network",
      "frontend_url",
      "daily_reward_rate",
      "daily_rewards_enabled",
      "referrals_enabled",
      "referral_level_1",
      "referral_level_2",
      "referral_level_3"
    ]);

    const updates = [];

    for (const [key, value] of Object.entries(body)) {
      if (!allowed.has(key)) continue;

      if ([
        "minimum_deposit",
        "minimum_withdrawal",
        "token_rate",
        "platform_fee_percent",
        "daily_reward_rate"
      ].includes(key)) {
        const number = Number(value);

        if (!Number.isFinite(number) || number < 0) {
          return res.status(400).json({
            success: false,
            message: `Invalid value for ${key}.`
          });
        }

        if (key === "daily_reward_rate" && number > 100) {
          return res.status(400).json({
            success: false,
            message: "Daily reward rate cannot exceed 100%."
          });
        }

        if (key === "token_rate" && number <= 0) {
          return res.status(400).json({
            success: false,
            message: "Token rate must be greater than zero."
          });
        }
      }

      if (key === "daily_rewards_enabled" ||
          key === "referrals_enabled") {
        if (![true, false, "true", "false"].includes(value)) {
          return res.status(400).json({
            success: false,
            message: `Invalid boolean setting: ${key}.`
          });
        }
      }

      updates.push([key, String(value)]);
    }

    await withTransaction(async client => {
      for (const [key, value] of updates) {
        await setSetting(client, key, value);
      }
    });

    res.json({
      success: true,
      message: "Settings updated.",
      updated: updates.map(item => item[0]),
      deposit_commission_percent: 0,
      withdrawal_commission_percent: 0
    });
  })
);

/* ---------- ADMIN DASHBOARD DISPLAY ---------- */

app.get(
  "/api/admin/dashboard-display",
  authenticateToken,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const result = await pool.query(`
      SELECT
        COUNT(*) FILTER (WHERE status = 'pending') AS pending_deposits
      FROM nx_deposits
    `);

    const withdrawals = await pool.query(`
      SELECT COUNT(*) AS pending_withdrawals
      FROM nx_withdrawals
      WHERE status = 'pending'
    `);

    res.json({
      success: true,
      pending_deposits: Number(
        result.rows[0].pending_deposits
      ),
      pending_withdrawals: Number(
        withdrawals.rows[0].pending_withdrawals
      )
    });
  })
);

/* ---------- CAMPAIGN PLACEHOLDERS ---------- */

/*
  Campaign rewards have not been activated.
  These routes return safe empty data rather than API 404.
*/

app.get(
  "/api/admin/campaigns",
  authenticateToken,
  requireAdmin,
  asyncHandler(async (req, res) => {
    res.json({
      success: true,
      campaigns: [],
      message: "Campaign features are not enabled."
    });
  })
);

app.patch(
  "/api/admin/campaigns/:id/status",
  authenticateToken,
  requireAdmin,
  asyncHandler(async (req, res) => {
    res.status(400).json({
      success: false,
      message: "Campaign management is currently disabled."
    });
  })
);

/* ---------- REFERRAL COMMISSION PLACEHOLDERS ---------- */

app.get(
  "/api/admin/referrals/commissions",
  authenticateToken,
  requireAdmin,
  asyncHandler(async (req, res) => {
    res.json({
      success: true,
      commissions: [],
      rewards_enabled: false
    });
  })
);

app.patch(
  "/api/admin/referrals/commissions/:id/pay",
  authenticateToken,
  requireAdmin,
  asyncHandler(async (req, res) => {
    res.status(400).json({
      success: false,
      message: "Referral commissions are disabled."
    });
  })
);

/* ---------- ADMIN NFT LIST ---------- */

app.get(
  "/api/admin/nfts",
  authenticateToken,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const result = await pool.query(`
      SELECT
        n.*,
        u.name AS owner_name,
        u.email AS owner_email
      FROM nx_nfts n
      LEFT JOIN nx_users u ON u.id = n.owner_id
      ORDER BY n.created_at DESC
    `);

    res.json({
      success: true,
      nfts: result.rows
    });
  })
);

/* ---------- ADMIN WALLET UNLOCK ---------- */

app.post(
  "/api/admin/wallets/:userId/unlock",
  authenticateToken,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const userId = Number(req.params.userId);

    const amount = positiveAmount(
      req.body.amount
    );

    if (
      !Number.isSafeInteger(userId) ||
      userId <= 0 ||
      !amount
    ) {
      return res.status(400).json({
        success: false,
        message: "Valid user ID and unlock amount are required."
      });
    }

    const result = await withTransaction(async client => {
      const wallet = await getWallet(client, userId);

      if (Number(wallet.locked_balance) < amount) {
        throw new Error("Insufficient locked balance.");
      }

      await client.query(
        `UPDATE nx_wallets
         SET locked_balance = locked_balance - $2,
             balance = balance + $2,
             updated_at = NOW()
         WHERE user_id = $1`,
        [userId, amount]
      );

      await client.query(
        `INSERT INTO nx_coin_ledger
         (user_id, entry_type, amount, direction, description)
         VALUES ($1, 'admin_unlock', $2, 'internal', 'Admin released locked coins')`,
        [userId, amount]
      );

      await addTransaction(
        client,
        userId,
        "unlock",
        amount,
        "completed",
        "Admin released locked coins."
      );

      return {
        user_id: userId,
        unlocked_amount: amount
      };
    });

    res.json({
      success: true,
      message: "Locked coins released.",
      result
    });
  })
);

/* ---------- HEALTH CHECK ---------- */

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

/* ---------- ROOT ---------- */

app.get("/", (req, res) => {
  res.json({
    success: true,
    message: "NFT NEXUS BACKEND IS RUNNING",
    version: "1.0.0"
  });
});

/* ---------- NOT FOUND ---------- */

app.use((req, res) => {
  res.status(404).json({
    success: false,
    message: "API route not found.",
    path: req.originalUrl
  });
});

/* ---------- GLOBAL ERROR HANDLER ---------- */

app.use((error, req, res, next) => {
  console.error(
    "NFT Nexus API error:",
    error.message
  );

  if (res.headersSent) {
    return next(error);
  }

  const status =
    error.message === "Invalid referral code." ? 400 :
    error.message.includes("not found") ? 404 :
    error.message.includes("already") ? 409 :
    error.message.includes("Insufficient") ? 400 :
    error.message.includes("Only one withdrawal") ? 429 :
    500;

  res.status(status).json({
    success: false,
    message:
      status === 500
        ? "Internal server error."
        : error.message
  });
});

/* ---------- START SERVER ---------- */

async function startServer() {
  try {
    await initializeDatabase();

    app.listen(PORT, () => {
      console.log("");
      console.log("======================================");
      console.log(" NFT NEXUS BACKEND IS RUNNING");
      console.log(` http://localhost:${PORT}`);
      console.log(" PostgreSQL connected");
      console.log(" Database tables ready");
      console.log("======================================");
      console.log("");
    });

  } catch (error) {
    console.error(
      "NFT Nexus startup failed:",
      error
    );

    process.exit(1);
  }
}

startServer();
