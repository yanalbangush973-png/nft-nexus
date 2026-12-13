
/* ============================================================
   NFT NEXUS — COMPLETE BACKEND
   PART 1 OF 4
   Core | Database | Security | Authentication | Dashboard

   IMPORTANT:
   - Existing nx_ database tables are preserved.
   - No DROP TABLE or database reset.
   - Referral rewards are disabled for now.
   ============================================================ */

"use strict";

const express = require("express");
const { Pool } = require("pg");
const crypto = require("crypto");
require("dotenv").config();

const app = express();

const PORT = Number(process.env.PORT || 5000);

app.disable("x-powered-by");
app.use(express.json({ limit: "2mb" }));
app.use(express.urlencoded({ extended: true }));

/* ---------------- CORS ---------------- */

app.use((req, res, next) => {
  res.header("Access-Control-Allow-Origin", "*");
  res.header(
    "Access-Control-Allow-Methods",
    "GET, POST, PATCH, DELETE, OPTIONS"
  );
  res.header(
    "Access-Control-Allow-Headers",
    "Content-Type, Authorization"
  );

  if (req.method === "OPTIONS") {
    return res.sendStatus(204);
  }

  next();
});

/* ---------------- DATABASE ---------------- */

const pool = new Pool(
  process.env.DATABASE_URL
    ? {
        connectionString: process.env.DATABASE_URL,
        ssl:
          process.env.DATABASE_SSL === "true"
            ? { rejectUnauthorized: false }
            : undefined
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
          process.env.PGPASSWORD
      }
);

pool.on("error", error => {
  console.error(
    "PostgreSQL pool error:",
    error.message
  );
});

/* ---------------- SECURITY ---------------- */

const TOKEN_SECRET = process.env.TOKEN_SECRET;

if (!TOKEN_SECRET || TOKEN_SECRET.length < 32) {
  throw new Error(
    "TOKEN_SECRET must be configured in .env with at least 32 characters."
  );
}

function hashPassword(password) {
  return new Promise((resolve, reject) => {
    const salt = crypto.randomBytes(16).toString("hex");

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
    const [salt, key] = String(storedHash || "").split(":");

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
          crypto.timingSafeEqual(original, derivedKey)
        );
      }
    );
  });
}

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

  const suppliedBuffer = Buffer.from(signature, "hex");
  const expectedBuffer = Buffer.from(expected, "hex");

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

/* ---------------- GENERAL HELPERS ---------------- */

function asyncHandler(handler) {
  return (req, res, next) => {
    Promise.resolve(
      handler(req, res, next)
    ).catch(next);
  };
}

function cleanEmail(email) {
  return String(email || "")
    .trim()
    .toLowerCase();
}

function generateReferralCode() {
  return crypto
    .randomBytes(5)
    .toString("hex")
    .toUpperCase();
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

function money(value) {
  const number = Number(value);

  if (!Number.isFinite(number)) {
    throw new Error("Invalid amount.");
  }

  return Number(number.toFixed(2));
}

async function getSetting(key, fallback = null) {
  const result = await pool.query(
    `SELECT setting_value
     FROM nx_settings
     WHERE setting_key = $1`,
    [key]
  );

  return result.rows.length
    ? result.rows[0].setting_value
    : fallback;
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

function isWeekendPKT() {
  const day = new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Karachi",
    weekday: "short"
  }).format(new Date());

  return day === "Sat" || day === "Sun";
}

/* ============================================================
   DATABASE INITIALIZATION

   CREATE TABLE IF NOT EXISTS preserves existing records.
   ALTER TABLE only adds missing columns.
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
      balance NUMERIC(18,2) NOT NULL DEFAULT 0,
      total_deposit NUMERIC(18,2) NOT NULL DEFAULT 0,
      total_withdrawal NUMERIC(18,2) NOT NULL DEFAULT 0,
      total_earning NUMERIC(18,2) NOT NULL DEFAULT 0,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS nx_transactions (
      id BIGSERIAL PRIMARY KEY,
      user_id BIGINT NOT NULL REFERENCES nx_users(id),
      type VARCHAR(40) NOT NULL,
      amount NUMERIC(18,2) NOT NULL,
      status VARCHAR(30) NOT NULL DEFAULT 'pending',
      reference VARCHAR(120),
      description TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS nx_deposits (
      id BIGSERIAL PRIMARY KEY,
      user_id BIGINT NOT NULL REFERENCES nx_users(id),
      amount NUMERIC(18,2) NOT NULL,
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
      amount NUMERIC(18,2) NOT NULL,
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
      price NUMERIC(18,2) NOT NULL,
      status VARCHAR(20) NOT NULL DEFAULT 'available',
      owner_id BIGINT REFERENCES nx_users(id),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS nx_orders (
      id BIGSERIAL PRIMARY KEY,
      buyer_id BIGINT NOT NULL REFERENCES nx_users(id),
      seller_id BIGINT REFERENCES nx_users(id),
      nft_id BIGINT NOT NULL REFERENCES nx_nfts(id),
      amount NUMERIC(18,2) NOT NULL,
      platform_fee NUMERIC(18,2) NOT NULL DEFAULT 0,
      status VARCHAR(20) NOT NULL DEFAULT 'completed',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS nx_referral_rewards (
      id BIGSERIAL PRIMARY KEY,
      order_id BIGINT NOT NULL REFERENCES nx_orders(id),
      user_id BIGINT NOT NULL REFERENCES nx_users(id),
      generation INTEGER NOT NULL,
      amount NUMERIC(18,2) NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE(order_id, user_id, generation)
    );

    CREATE TABLE IF NOT EXISTS nx_settings (
      setting_key VARCHAR(100) PRIMARY KEY,
      setting_value TEXT NOT NULL
    );
  `);

  /* Safe additive migrations */

  await pool.query(`
    ALTER TABLE nx_wallets
    ADD COLUMN IF NOT EXISTS locked_balance
    NUMERIC(18,2) NOT NULL DEFAULT 0;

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
  `);

  const defaults = [
    ["minimum_deposit", "100"],
    ["minimum_withdrawal", "50"],
    ["token_rate", "1"],
    ["platform_fee_percent", "3"],
    ["deposit_address", ""],
    ["deposit_network", "TRC20"],
    ["referrals_enabled", "false"],
    ["referral_level_1", "0"],
    ["referral_level_2", "0"],
    ["referral_level_3", "0"]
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

  console.log("NFT Nexus database initialized.");
}

/* ============================================================
   AUTHENTICATION MIDDLEWARE
   ============================================================ */

const authenticate = asyncHandler(
  async (req, res, next) => {
    const authorization =
      req.headers.authorization || "";

    if (!authorization.startsWith("Bearer ")) {
      return res.status(401).json({
        success: false,
        message: "Authentication required."
      });
    }

    const token = authorization.slice(7);
    const decoded = verifyToken(token);

    if (!decoded) {
      return res.status(401).json({
        success: false,
        message: "Invalid or expired session."
      });
    }

    const tokenHash = crypto
      .createHash("sha256")
      .update(token)
      .digest("hex");

    const result = await pool.query(
      `SELECT
         u.id,
         u.name,
         u.email,
         u.role,
         u.status,
         u.referral_code
       FROM nx_sessions s
       JOIN nx_users u ON u.id = s.user_id
       WHERE s.token_hash = $1
         AND s.user_id = $2
         AND s.expires_at > NOW()
         AND u.status = 'active'`,
      [tokenHash, decoded.id]
    );

    if (!result.rows.length) {
      return res.status(401).json({
        success: false,
        message: "Session not found or account inactive."
      });
    }

    req.user = result.rows[0];
    req.tokenHash = tokenHash;

    next();
  }
);

function requireAdmin(req, res, next) {
  if (!req.user || req.user.role !== "admin") {
    return res.status(403).json({
      success: false,
      message: "Administrator access required."
    });
  }

  next();
}

/* ============================================================
   SIGNUP
   POST /api/register
   ============================================================ */

app.post(
  "/api/register",
  asyncHandler(async (req, res) => {
    const name = String(
      req.body.name || req.body.full_name || ""
    ).trim();

    const email = cleanEmail(req.body.email);
    const password = String(req.body.password || "");

    const referralInput = String(
      req.body.referral_code || ""
    ).trim().toUpperCase();

    if (!name || !email || !password) {
      return res.status(400).json({
        success: false,
        message: "Name, email and password are required."
      });
    }

    if (name.length > 120) {
      return res.status(400).json({
        success: false,
        message: "Name is too long."
      });
    }

    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return res.status(400).json({
        success: false,
        message: "Invalid email address."
      });
    }

    if (password.length < 10 || password.length > 128) {
      return res.status(400).json({
        success: false,
        message: "Password must contain 10 to 128 characters."
      });
    }

    const existing = await pool.query(
      "SELECT id FROM nx_users WHERE email = $1",
      [email]
    );

    if (existing.rows.length) {
      return res.status(409).json({
        success: false,
        message: "Email already registered."
      });
    }

    let referrerId = null;

    if (referralInput) {
      const referrer = await pool.query(
        `SELECT id
         FROM nx_users
         WHERE referral_code = $1
           AND status = 'active'`,
        [referralInput]
      );

      if (!referrer.rows.length) {
        return res.status(400).json({
          success: false,
          message: "Invalid referral code."
        });
      }

      referrerId = referrer.rows[0].id;
    }

    const passwordHash = await hashPassword(password);
    const referralCode = generateReferralCode();

    const client = await pool.connect();

    try {
      await client.query("BEGIN");

      const created = await client.query(
        `INSERT INTO nx_users
         (name, email, password_hash, referral_code, referred_by)
         VALUES ($1, $2, $3, $4, $5)
         RETURNING *`,
        [
          name,
          email,
          passwordHash,
          referralCode,
          referrerId
        ]
      );

      const newUser = created.rows[0];

      await client.query(
        `INSERT INTO nx_wallets (user_id)
         VALUES ($1)
         ON CONFLICT (user_id) DO NOTHING`,
        [newUser.id]
      );

      const token = createToken(newUser);

      const tokenHash = crypto
        .createHash("sha256")
        .update(token)
        .digest("hex");

      await client.query(
        `INSERT INTO nx_sessions
         (user_id, token_hash, expires_at)
         VALUES ($1, $2, NOW() + INTERVAL '7 days')`,
        [newUser.id, tokenHash]
      );

      await client.query("COMMIT");

      return res.status(201).json({
        success: true,
        message: "Account created successfully.",
        token,
        user: publicUser(newUser)
      });
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  })
);

/* ============================================================
   PART 1 CONTINUES IN PART 2
   Do not create another app, pool or database connection.
   ============================================================ */

/* ============================================================
   NFT NEXUS — COMPLETE BACKEND
   PART 2 OF 4
   Login | Logout | Dashboard | Wallet
   Deposits | Withdrawals | User History
   ============================================================ */

/* ============================================================
   1. LOGIN
   POST /api/login
   ============================================================ */

app.post(
  "/api/login",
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
      `SELECT *
       FROM nx_users
       WHERE email = $1`,
      [email]
    );

    if (!result.rows.length) {
      return res.status(401).json({
        success: false,
        message: "Invalid email or password."
      });
    }

    const account = result.rows[0];

    if (account.status !== "active") {
      return res.status(403).json({
        success: false,
        message: "Your account is not active."
      });
    }

    const valid = await verifyPassword(
      password,
      account.password_hash
    );

    if (!valid) {
      return res.status(401).json({
        success: false,
        message: "Invalid email or password."
      });
    }

    const token = createToken(account);

    const tokenHash = crypto
      .createHash("sha256")
      .update(token)
      .digest("hex");

    await pool.query(
      `INSERT INTO nx_sessions
       (user_id, token_hash, expires_at)
       VALUES ($1, $2, NOW() + INTERVAL '7 days')`,
      [account.id, tokenHash]
    );

    return res.json({
      success: true,
      message: "Login successful.",
      token,
      user: publicUser(account)
    });
  })
);

/* ============================================================
   2. LOGOUT
   POST /api/logout
   ============================================================ */

app.post(
  "/api/logout",
  authenticate,
  asyncHandler(async (req, res) => {
    await pool.query(
      `DELETE FROM nx_sessions
       WHERE token_hash = $1`,
      [req.tokenHash]
    );

    res.json({
      success: true,
      message: "Logged out successfully."
    });
  })
);

/* ============================================================
   3. CURRENT USER
   GET /api/me
   ============================================================ */

app.get(
  "/api/me",
  authenticate,
  asyncHandler(async (req, res) => {
    res.json({
      success: true,
      user: {
        ...req.user,
        full_name: req.user.name
      }
    });
  })
);

/* ============================================================
   4. PLATFORM CONFIGURATION
   GET /api/config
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
      commissionPercent
    ] = await Promise.all([
      getSetting("deposit_network", "TRC20"),
      getSetting("deposit_address", ""),
      getSetting("minimum_deposit", "100"),
      getSetting("minimum_withdrawal", "50"),
      getSetting("token_rate", "1"),
      getSetting("platform_fee_percent", "3")
    ]);

    res.json({
      success: true,
      network,
      deposit_address: depositAddress,
      minimum_deposit: Number(minimumDeposit),
      minimum_withdrawal: Number(minimumWithdrawal),
      minimum_withdrawal_usdt: Number(minimumWithdrawal),
      token_rate: Number(tokenRate),
      commission_percent: Number(commissionPercent)
    });
  })
);

/* ============================================================
   5. PROMOTIONS COMPATIBILITY
   GET /api/promotions

   Promotions are not enabled in the current platform scope.
   This response keeps the existing frontend compatible.
   ============================================================ */

app.get(
  "/api/promotions",
  (req, res) => {
    res.json({
      success: true,
      promotion: {
        is_active: false,
        headline: "",
        banner: "",
        announcement: ""
      }
    });
  }
);

/* ============================================================
   6. USER DASHBOARD
   GET /api/dashboard
   ============================================================ */

app.get(
  "/api/dashboard",
  authenticate,
  asyncHandler(async (req, res) => {
    const result = await pool.query(
      `SELECT
         balance,
         locked_balance,
         total_deposit,
         total_withdrawal,
         total_earning
       FROM nx_wallets
       WHERE user_id = $1`,
      [req.user.id]
    );

    if (!result.rows.length) {
      throw new Error("Wallet not found.");
    }

    const wallet = result.rows[0];

    const deposits = await pool.query(
      `SELECT COUNT(*)::INTEGER AS total
       FROM nx_deposits
       WHERE user_id = $1`,
      [req.user.id]
    );

    const withdrawals = await pool.query(
      `SELECT COUNT(*)::INTEGER AS total
       FROM nx_withdrawals
       WHERE user_id = $1`,
      [req.user.id]
    );

    res.json({
      success: true,

      user: {
        ...publicUser(req.user),
        full_name: req.user.name
      },

      wallet: {
        ...wallet,
        locked: wallet.locked_balance
      },

      balance: wallet.balance,
      locked_balance: wallet.locked_balance,
      total_deposit: wallet.total_deposit,
      total_withdrawal: wallet.total_withdrawal,
      total_earning: wallet.total_earning,

      statistics: {
        total_deposit_requests: deposits.rows[0].total,
        total_withdrawal_requests: withdrawals.rows[0].total
      }
    });
  })
);

/* ============================================================
   7. WALLET DETAILS
   GET /api/wallet
   ============================================================ */

app.get(
  "/api/wallet",
  authenticate,
  asyncHandler(async (req, res) => {
    const result = await pool.query(
      `SELECT
         balance,
         locked_balance,
         total_deposit,
         total_withdrawal,
         total_earning,
         updated_at
       FROM nx_wallets
       WHERE user_id = $1`,
      [req.user.id]
    );

    if (!result.rows.length) {
      throw new Error("Wallet not found.");
    }

    const wallet = result.rows[0];

    res.json({
      success: true,
      wallet: {
        ...wallet,
        locked: wallet.locked_balance
      }
    });
  })
);

/* ============================================================
   8. SUBMIT DEPOSIT REQUEST
   POST /api/deposit
   POST /api/deposits

   Both routes are supported for frontend compatibility.
   Admin manually verifies the transaction.
   ============================================================ */

async function submitDeposit(req, res) {
  const amount = money(
    req.body.amount ?? req.body.amount_usdt
  );

  const txHash = String(
    req.body.transaction_hash ||
    req.body.txid ||
    ""
  ).trim();

  const network = String(
    req.body.network || "TRC20"
  ).trim().toUpperCase();

  const minimum = Number(
    await getSetting("minimum_deposit", "100")
  );

  const configuredNetwork = String(
    await getSetting("deposit_network", "TRC20")
  ).toUpperCase();

  if (amount < minimum || amount > 100000000) {
    return res.status(400).json({
      success: false,
      message: `Minimum deposit is ${minimum}.`
    });
  }

  if (!txHash || txHash.length > 200) {
    return res.status(400).json({
      success: false,
      message: "Transaction hash is required."
    });
  }

  if (network !== configuredNetwork) {
    return res.status(400).json({
      success: false,
      message: "Unsupported payment network."
    });
  }

  const duplicate = await pool.query(
    `SELECT id
     FROM nx_deposits
     WHERE transaction_hash = $1
     LIMIT 1`,
    [txHash]
  );

  if (duplicate.rows.length) {
    return res.status(409).json({
      success: false,
      message: "This transaction hash has already been submitted."
    });
  }

  const result = await pool.query(
    `INSERT INTO nx_deposits
     (user_id, amount, network, transaction_hash)
     VALUES ($1, $2, $3, $4)
     RETURNING *`,
    [
      req.user.id,
      amount,
      network,
      txHash
    ]
  );

  res.status(201).json({
    success: true,
    message: "Deposit submitted for admin verification.",
    deposit: result.rows[0]
  });
}

app.post(
  "/api/deposit",
  authenticate,
  asyncHandler(submitDeposit)
);

app.post(
  "/api/deposits",
  authenticate,
  asyncHandler(submitDeposit)
);

/* ============================================================
   9. MY DEPOSIT HISTORY
   GET /api/deposits
   GET /api/deposits/my
   ============================================================ */

async function getMyDeposits(req, res) {
  const result = await pool.query(
    `SELECT *
     FROM nx_deposits
     WHERE user_id = $1
     ORDER BY created_at DESC`,
    [req.user.id]
  );

  res.json({
    success: true,
    deposits: result.rows
  });
}

app.get(
  "/api/deposits",
  authenticate,
  asyncHandler(getMyDeposits)
);

app.get(
  "/api/deposits/my",
  authenticate,
  asyncHandler(getMyDeposits)
);

/* ============================================================
   10. SUBMIT WITHDRAWAL REQUEST
   POST /api/withdraw
   POST /api/withdrawals

   Rules:
   - One request every 24 hours.
   - Maximum 3% of total approved deposits.
   - Amount is reserved from unlocked wallet balance.
   - Admin manually reviews and sends payment.
   ============================================================ */

async function submitWithdrawal(req, res) {
  const amount = money(
    req.body.amount ?? req.body.amount_usdt
  );

  const address = String(
    req.body.wallet_address ||
    req.body.address ||
    ""
  ).trim();

  const network = String(
    req.body.network || "TRC20"
  ).trim().toUpperCase();

  const minimum = Number(
    await getSetting("minimum_withdrawal", "50")
  );

  if (amount < minimum || amount > 100000000) {
    return res.status(400).json({
      success: false,
      message: `Minimum withdrawal is ${minimum}.`
    });
  }

  if (!address || address.length > 200) {
    return res.status(400).json({
      success: false,
      message: "Valid withdrawal address is required."
    });
  }

  if (network !== "TRC20") {
    return res.status(400).json({
      success: false,
      message: "Unsupported withdrawal network."
    });
  }

  const client = await pool.connect();

  try {
    await client.query("BEGIN");

    const wallet = await getWallet(
      client,
      req.user.id
    );

    const recent = await client.query(
      `SELECT id
       FROM nx_withdrawals
       WHERE user_id = $1
         AND created_at > NOW() - INTERVAL '24 hours'
         AND status IN ('pending', 'approved')
       LIMIT 1`,
      [req.user.id]
    );

    if (recent.rows.length) {
      throw new Error(
        "Only one withdrawal request is allowed every 24 hours."
      );
    }

    const totalInvestment = Number(
      wallet.total_deposit
    );

    const maximum = Number(
      (totalInvestment * 0.03).toFixed(2)
    );

    if (amount > maximum) {
      throw new Error(
        `Maximum withdrawal allowed is ${maximum}.`
      );
    }

    if (Number(wallet.balance) < amount) {
      throw new Error(
        "Insufficient unlocked NFT Coins."
      );
    }

    await client.query(
      `UPDATE nx_wallets
       SET balance = balance - $1,
           updated_at = NOW()
       WHERE user_id = $2`,
      [amount, req.user.id]
    );

    const created = await client.query(
      `INSERT INTO nx_withdrawals
       (user_id, amount, wallet_address, network)
       VALUES ($1, $2, $3, $4)
       RETURNING *`,
      [
        req.user.id,
        amount,
        address,
        network
      ]
    );

    await addTransaction(
      client,
      req.user.id,
      "withdrawal",
      amount,
      "pending",
      "Withdrawal request submitted.",
      `WD-${created.rows[0].id}`
    );

    await client.query("COMMIT");

    res.status(201).json({
      success: true,
      message: "Withdrawal submitted for admin approval.",
      withdrawal: created.rows[0],
      remaining_balance:
        Number(wallet.balance) - amount,
      maximum_allowed: maximum
    });

  } catch (error) {
    await client.query("ROLLBACK");
    throw error;

  } finally {
    client.release();
  }
}

app.post(
  "/api/withdraw",
  authenticate,
  asyncHandler(submitWithdrawal)
);

app.post(
  "/api/withdrawals",
  authenticate,
  asyncHandler(submitWithdrawal)
);

/* ============================================================
   11. MY WITHDRAWAL HISTORY
   GET /api/withdrawals
   GET /api/withdrawals/my
   ============================================================ */

async function getMyWithdrawals(req, res) {
  const result = await pool.query(
    `SELECT *
     FROM nx_withdrawals
     WHERE user_id = $1
     ORDER BY created_at DESC`,
    [req.user.id]
  );

  res.json({
    success: true,
    withdrawals: result.rows
  });
}

app.get(
  "/api/withdrawals",
  authenticate,
  asyncHandler(getMyWithdrawals)
);

app.get(
  "/api/withdrawals/my",
  authenticate,
  asyncHandler(getMyWithdrawals)
);

/* ============================================================
   END OF SERVER.JS PART 2 OF 4

   PART 3 WILL ADD:
   - Admin deposit approval/rejection
   - Admin withdrawal approval/rejection
   - Admin dashboard and pending requests
   - NFT marketplace and NFT creation
   ============================================================ */

/* ============================================================
   NFT NEXUS — COMPLETE BACKEND
   PART 3 OF 4
   Admin Reviews | NFT Marketplace | NFT Buying
   ============================================================ */

/* ============================================================
   1. ADMIN DEPOSIT APPROVAL
   PATCH /api/admin/deposits/:id/review
   PATCH /api/admin/deposits/:id/approve
   ============================================================ */

async function approveDeposit(req, res) {
  const client = await pool.connect();

  try {
    await client.query("BEGIN");

    const result = await client.query(
      `SELECT *
       FROM nx_deposits
       WHERE id = $1
       FOR UPDATE`,
      [req.params.id]
    );

    if (!result.rows.length) {
      throw new Error("Deposit not found.");
    }

    const deposit = result.rows[0];

    if (deposit.status !== "pending") {
      throw new Error("This deposit has already been reviewed.");
    }

    const amountUSDT = Number(deposit.amount);

    const tokenRate = Number(
      await getSetting("token_rate")
    );

    const rate = Number.isFinite(tokenRate) && tokenRate > 0
      ? tokenRate
      : 1;

    const totalCoins = Number(
      (amountUSDT * rate).toFixed(2)
    );

    // 3% unlocked, 97% locked.
    const unlockedCoins = Number(
      (totalCoins * 0.03).toFixed(2)
    );

    const lockedCoins = Number(
      (totalCoins - unlockedCoins).toFixed(2)
    );

    await getWallet(client, deposit.user_id);

    await client.query(
      `UPDATE nx_wallets
       SET balance = balance + $1,
           locked_balance = locked_balance + $2,
           total_deposit = total_deposit + $3,
           updated_at = NOW()
       WHERE user_id = $4`,
      [
        unlockedCoins,
        lockedCoins,
        totalCoins,
        deposit.user_id
      ]
    );

    await client.query(
      `UPDATE nx_deposits
       SET status = 'approved',
           reviewed_at = NOW(),
           admin_note = $1
       WHERE id = $2`,
      [
        String(req.body.note || "Deposit manually verified and approved."),
        deposit.id
      ]
    );

    await addTransaction(
      client,
      deposit.user_id,
      "deposit",
      totalCoins,
      "approved",
      `Deposit approved. ${unlockedCoins} unlocked and ${lockedCoins} locked NFT Coins.`,
      `DEP-${deposit.id}`
    );

    await client.query("COMMIT");

    return res.json({
      success: true,
      message: "Deposit approved successfully.",
      deposit_amount_usdt: amountUSDT,
      total_coins: totalCoins,
      unlocked_coins: unlockedCoins,
      locked_coins: lockedCoins
    });

  } catch (error) {
    await client.query("ROLLBACK");
    throw error;

  } finally {
    client.release();
  }
}

/* ============================================================
   2. ADMIN DEPOSIT REJECTION
   ============================================================ */

async function rejectDeposit(req, res) {
  const result = await pool.query(
    `UPDATE nx_deposits
     SET status = 'rejected',
         admin_note = $1,
         reviewed_at = NOW()
     WHERE id = $2
       AND status = 'pending'
     RETURNING id`,
    [
      String(req.body.note || "Deposit rejected by admin."),
      req.params.id
    ]
  );

  if (!result.rows.length) {
    return res.status(404).json({
      success: false,
      message: "Pending deposit not found."
    });
  }

  return res.json({
    success: true,
    message: "Deposit rejected."
  });
}

/* Review endpoint used by frontend. */

app.patch(
  "/api/admin/deposits/:id/review",
  authenticate,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const action = String(
      req.body.action || req.body.status || ""
    ).toLowerCase();

    if (action === "approve" || action === "approved") {
      return approveDeposit(req, res);
    }

    if (action === "reject" || action === "rejected") {
      return rejectDeposit(req, res);
    }

    return res.status(400).json({
      success: false,
      message: "Action must be approve or reject."
    });
  })
);

/* Compatibility endpoints. */

app.patch(
  "/api/admin/deposits/:id/approve",
  authenticate,
  requireAdmin,
  asyncHandler(approveDeposit)
);

app.patch(
  "/api/admin/deposits/:id/reject",
  authenticate,
  requireAdmin,
  asyncHandler(rejectDeposit)
);

/* ============================================================
   3. ADMIN WITHDRAWAL REVIEW
   PATCH /api/admin/withdrawals/:id/review

   IMPORTANT:
   Admin must send payment manually first.
   Then admin enters outgoing TXID and marks request paid.
   ============================================================ */

async function reviewWithdrawal(req, res) {
  const action = String(
    req.body.action || req.body.status || ""
  ).toLowerCase();

  const client = await pool.connect();

  try {
    await client.query("BEGIN");

    const result = await client.query(
      `SELECT *
       FROM nx_withdrawals
       WHERE id = $1
       FOR UPDATE`,
      [req.params.id]
    );

    if (!result.rows.length) {
      throw new Error("Withdrawal request not found.");
    }

    const withdrawal = result.rows[0];

    if (withdrawal.status !== "pending") {
      throw new Error("This withdrawal has already been reviewed.");
    }

    if (
      action === "paid" ||
      action === "approve" ||
      action === "approved"
    ) {
      const txid = String(
        req.body.txid ||
        req.body.transaction_hash ||
        ""
      ).trim();

      if (!txid || txid.length > 200) {
        throw new Error(
          "Outgoing payment TXID is required after manual payment."
        );
      }

      await client.query(
        `UPDATE nx_withdrawals
         SET status = 'paid',
             transaction_hash = $1,
             admin_note = $2,
             reviewed_at = NOW()
         WHERE id = $3`,
        [
          txid,
          String(req.body.note || "Payment manually sent and verified."),
          withdrawal.id
        ]
      );

      await client.query(
        `UPDATE nx_wallets
         SET total_withdrawal = total_withdrawal + $1,
             updated_at = NOW()
         WHERE user_id = $2`,
        [
          withdrawal.amount,
          withdrawal.user_id
        ]
      );

      await client.query(
        `UPDATE nx_transactions
         SET status = 'paid',
             description = $1
         WHERE reference = $2
           AND type = 'withdrawal'`,
        [
          `Withdrawal manually paid. TXID: ${txid}`,
          `WD-${withdrawal.id}`
        ]
      );

      await client.query("COMMIT");

      return res.json({
        success: true,
        message: "Withdrawal marked as paid.",
        transaction_hash: txid
      });
    }

    if (action === "reject" || action === "rejected") {
      // Return reserved coins to user's unlocked balance.
      await client.query(
        `UPDATE nx_wallets
         SET balance = balance + $1,
             updated_at = NOW()
         WHERE user_id = $2`,
        [
          withdrawal.amount,
          withdrawal.user_id
        ]
      );

      await client.query(
        `UPDATE nx_withdrawals
         SET status = 'rejected',
             admin_note = $1,
             reviewed_at = NOW()
         WHERE id = $2`,
        [
          String(req.body.note || "Withdrawal rejected by admin."),
          withdrawal.id
        ]
      );

      await client.query(
        `UPDATE nx_transactions
         SET status = 'rejected'
         WHERE reference = $1
           AND type = 'withdrawal'`,
        [`WD-${withdrawal.id}`]
      );

      await client.query("COMMIT");

      return res.json({
        success: true,
        message: "Withdrawal rejected. Reserved coins returned to user."
      });
    }

    throw new Error(
      "Action must be paid or reject."
    );

  } catch (error) {
    await client.query("ROLLBACK");
    throw error;

  } finally {
    client.release();
  }
}

app.patch(
  "/api/admin/withdrawals/:id/review",
  authenticate,
  requireAdmin,
  asyncHandler(reviewWithdrawal)
);

/* Compatibility endpoints. */

app.patch(
  "/api/admin/withdrawals/:id/approve",
  authenticate,
  requireAdmin,
  asyncHandler(async (req, res) => {
    req.body.action = "paid";
    return reviewWithdrawal(req, res);
  })
);

app.patch(
  "/api/admin/withdrawals/:id/reject",
  authenticate,
  requireAdmin,
  asyncHandler(async (req, res) => {
    req.body.action = "reject";
    return reviewWithdrawal(req, res);
  })
);

/* ============================================================
   4. MARKETPLACE
   GET /api/nfts
   GET /api/marketplace

   Public listing of available NFTs.
   ============================================================ */

async function getMarketplace(req, res) {
  const result = await pool.query(
    `SELECT
       n.id,
       n.title,
       n.description,
       n.image_url,
       n.price,
       n.status,
       n.owner_id,
       n.created_at,
       u.name AS seller_name,
       u.email AS seller_email
     FROM nx_nfts n
     LEFT JOIN nx_users u
       ON u.id = n.owner_id
     WHERE n.status = 'available'
     ORDER BY n.created_at DESC`
  );

  const nfts = result.rows.map(nft => ({
    ...nft,
    price_usdt: nft.price
  }));

  res.json({
    success: true,
    marketplace_open: !isWeekendPKT(),
    nfts
  });
}

app.get(
  "/api/nfts",
  asyncHandler(getMarketplace)
);

app.get(
  "/api/marketplace",
  asyncHandler(getMarketplace)
);

/* ============================================================
   5. CREATE NFT LISTING
   POST /api/nfts

   Authenticated users can list their own NFTs.
   ============================================================ */

app.post(
  "/api/nfts",
  authenticate,
  asyncHandler(async (req, res) => {
    const title = String(
      req.body.title || ""
    ).trim();

    const description = String(
      req.body.description || ""
    ).trim();

    const imageUrl = String(
      req.body.image_url || ""
    ).trim();

    const price = money(
      req.body.price_usdt ?? req.body.price
    );

    if (!title || title.length > 180) {
      return res.status(400).json({
        success: false,
        message: "NFT title is required and must be under 180 characters."
      });
    }

    if (description.length > 5000) {
      return res.status(400).json({
        success: false,
        message: "Description is too long."
      });
    }

    if (price <= 0 || price > 100000000) {
      return res.status(400).json({
        success: false,
        message: "Enter a valid NFT price."
      });
    }

    if (
      imageUrl &&
      !/^https:\/\//i.test(imageUrl)
    ) {
      return res.status(400).json({
        success: false,
        message: "Image URL must use HTTPS."
      });
    }

    const created = await pool.query(
      `INSERT INTO nx_nfts
       (title, description, image_url, price, owner_id, status)
       VALUES ($1, $2, $3, $4, $5, 'available')
       RETURNING *`,
      [
        title,
        description,
        imageUrl || null,
        price,
        req.user.id
      ]
    );

    return res.status(201).json({
      success: true,
      message: "NFT listing created successfully.",
      nft: {
        ...created.rows[0],
        price_usdt: created.rows[0].price
      }
    });
  })
);

/* ============================================================
   6. BUY NFT
   POST /api/nfts/:id/buy
   POST /api/marketplace/buy/:id

   Referral reward distribution is deliberately disabled.
   ============================================================ */

async function buyNFT(req, res) {
  if (isWeekendPKT()) {
    return res.status(403).json({
      success: false,
      message: "Marketplace is closed on Saturday and Sunday (PKT)."
    });
  }

  const client = await pool.connect();

  try {
    await client.query("BEGIN");

    const nftResult = await client.query(
      `SELECT *
       FROM nx_nfts
       WHERE id = $1
         AND status = 'available'
       FOR UPDATE`,
      [req.params.id]
    );

    if (!nftResult.rows.length) {
      throw new Error("NFT is not available.");
    }

    const nft = nftResult.rows[0];

    if (
      nft.owner_id &&
      String(nft.owner_id) === String(req.user.id)
    ) {
      throw new Error("You cannot purchase your own NFT.");
    }

    const priceUSDT = Number(nft.price);

    const tokenRateValue = Number(
      await getSetting("token_rate")
    );

    const tokenRate =
      Number.isFinite(tokenRateValue) && tokenRateValue > 0
        ? tokenRateValue
        : 1;

    const priceCoins = Number(
      (priceUSDT * tokenRate).toFixed(2)
    );

    const feePercentValue = Number(
      await getSetting("platform_fee_percent")
    );

    const feePercent =
      Number.isFinite(feePercentValue) &&
      feePercentValue >= 0 &&
      feePercentValue <= 100
        ? feePercentValue
        : 3;

    const feeUSDT = Number(
      (priceUSDT * feePercent / 100).toFixed(2)
    );

    const sellerCoins = Number(
      ((priceUSDT - feeUSDT) * tokenRate).toFixed(2)
    );

    const feeCoins = Number(
      (priceCoins - sellerCoins).toFixed(2)
    );

    const buyerWallet = await getWallet(
      client,
      req.user.id
    );

    if (Number(buyerWallet.balance) < priceCoins) {
      throw new Error("Insufficient unlocked NFT Coins.");
    }

    // Deduct buyer's coins.
    await client.query(
      `UPDATE nx_wallets
       SET balance = balance - $1,
           updated_at = NOW()
       WHERE user_id = $2`,
      [
        priceCoins,
        req.user.id
      ]
    );

    // Credit seller, if this NFT belongs to a user.
    if (nft.owner_id) {
      await client.query(
        `INSERT INTO nx_wallets (user_id)
         VALUES ($1)
         ON CONFLICT (user_id) DO NOTHING`,
        [nft.owner_id]
      );

      await client.query(
        `UPDATE nx_wallets
         SET balance = balance + $1,
             total_earning = total_earning + $1,
             updated_at = NOW()
         WHERE user_id = $2`,
        [
          sellerCoins,
          nft.owner_id
        ]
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
        priceUSDT,
        feeUSDT
      ]
    );

    await client.query(
      `UPDATE nx_nfts
       SET owner_id = $1,
           status = 'sold'
       WHERE id = $2`,
      [
        req.user.id,
        nft.id
      ]
    );

    await addTransaction(
      client,
      req.user.id,
      "nft_purchase",
      priceCoins,
      "approved",
      `Purchased NFT: ${nft.title}`,
      `ORDER-${orderResult.rows[0].id}`
    );

    if (nft.owner_id) {
      await addTransaction(
        client,
        nft.owner_id,
        "nft_sale",
        sellerCoins,
        "approved",
        `NFT sold: ${nft.title}`,
        `ORDER-${orderResult.rows[0].id}`
      );
    }

    // Platform fee remains with the platform.
    // Automatic referral commissions are not distributed.

    await client.query("COMMIT");

    return res.json({
      success: true,
      message: "NFT purchased successfully.",
      order: orderResult.rows[0],
      price_usdt: priceUSDT,
      coins_paid: priceCoins,
      platform_fee: feeUSDT,
      seller_payment_coins: sellerCoins
    });

  } catch (error) {
    await client.query("ROLLBACK");
    throw error;

  } finally {
    client.release();
  }
}

app.post(
  "/api/nfts/:id/buy",
  authenticate,
  asyncHandler(buyNFT)
);

app.post(
  "/api/marketplace/buy/:id",
  authenticate,
  asyncHandler(buyNFT)
);

/* ============================================================
   END OF SERVER.JS PART 3 OF 4

   PART 4 WILL ADD:
   - Orders history
   - Referral information (no automatic rewards)
   - Transactions history
   - Admin dashboard
   - Admin pending requests
   - Admin settings
   - Admin user management
   - Locked coin unlock
   - Error handling and server startup
   ============================================================ */

/* ============================================================
   NFT NEXUS — COMPLETE BACKEND
   PART 4 OF 4
   Orders | Referrals | Transactions
   Admin Panel | Settings | Server Startup
   ============================================================ */


/* ============================================================
   1. MY ORDERS
   GET /api/orders
   GET /api/orders/my
   ============================================================ */

async function getMyOrders(req, res) {
  const result = await pool.query(
    `SELECT
       o.*,
       n.title,
       n.description,
       n.image_url,
       n.price AS price_usdt,
       buyer.name AS buyer_name,
       seller.name AS seller_name
     FROM nx_orders o
     LEFT JOIN nx_nfts n
       ON n.id = o.nft_id
     LEFT JOIN nx_users buyer
       ON buyer.id = o.buyer_id
     LEFT JOIN nx_users seller
       ON seller.id = o.seller_id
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
  "/api/orders",
  authenticate,
  asyncHandler(getMyOrders)
);

app.get(
  "/api/orders/my",
  authenticate,
  asyncHandler(getMyOrders)
);


/* ============================================================
   2. REFERRAL SUMMARY
   GET /api/referrals
   GET /api/referrals/summary

   Referral links are available.
   Automatic referral rewards remain disabled.
   ============================================================ */

async function getReferralSummary(req, res) {
  const result = await pool.query(
    `SELECT
       id,
       name,
       email,
       created_at
     FROM nx_users
     WHERE referred_by = $1
     ORDER BY created_at DESC`,
    [req.user.id]
  );

  const baseUrl = String(
    await getSetting("frontend_url", "")
  ).replace(/\/+$/, "");

  const referralLink = baseUrl
    ? `${baseUrl}/signup.html?ref=${encodeURIComponent(req.user.referral_code)}`
    : `signup.html?ref=${encodeURIComponent(req.user.referral_code)}`;

  res.json({
    success: true,
    referral_code: req.user.referral_code,
    referral_link: referralLink,
    total_referrals: result.rows.length,
    direct_referrals: result.rows.length,
    referrals: result.rows,
    referrals_enabled: false,
    rewards_enabled: false,
    rewards: [],
    message: "Referral rewards are currently disabled."
  });
}

app.get(
  "/api/referrals",
  authenticate,
  asyncHandler(getReferralSummary)
);

app.get(
  "/api/referrals/summary",
  authenticate,
  asyncHandler(getReferralSummary)
);


/* ============================================================
   3. MY TRANSACTIONS
   GET /api/transactions
   GET /api/transactions/my
   ============================================================ */

async function getMyTransactions(req, res) {
  const result = await pool.query(
    `SELECT *
     FROM nx_transactions
     WHERE user_id = $1
     ORDER BY created_at DESC`,
    [req.user.id]
  );

  res.json({
    success: true,
    transactions: result.rows
  });
}

app.get(
  "/api/transactions",
  authenticate,
  asyncHandler(getMyTransactions)
);

app.get(
  "/api/transactions/my",
  authenticate,
  asyncHandler(getMyTransactions)
);


/* ============================================================
   4. ADMIN DASHBOARD
   GET /api/admin/dashboard
   ============================================================ */

app.get(
  "/api/admin/dashboard",
  authenticate,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const users = await pool.query(
      `SELECT
         COUNT(*)::INTEGER AS total,
         COUNT(*) FILTER (
           WHERE status = 'active'
         )::INTEGER AS active,
         COUNT(*) FILTER (
           WHERE status = 'blocked'
         )::INTEGER AS blocked
       FROM nx_users`
    );

    const deposits = await pool.query(
      `SELECT
         COUNT(*) FILTER (
           WHERE status = 'pending'
         )::INTEGER AS pending,
         COUNT(*) FILTER (
           WHERE status = 'approved'
         )::INTEGER AS approved_count,
         COALESCE(
           SUM(amount) FILTER (
             WHERE status = 'approved'
           ), 0
         ) AS approved_amount
       FROM nx_deposits`
    );

    const withdrawals = await pool.query(
      `SELECT
         COUNT(*) FILTER (
           WHERE status = 'pending'
         )::INTEGER AS pending,
         COUNT(*) FILTER (
           WHERE status IN ('paid', 'approved')
         )::INTEGER AS paid_count,
         COALESCE(
           SUM(amount) FILTER (
             WHERE status IN ('paid', 'approved')
           ), 0
         ) AS paid_amount
       FROM nx_withdrawals`
    );

    const marketplace = await pool.query(
      `SELECT
         COUNT(*) FILTER (
           WHERE status = 'available'
         )::INTEGER AS available_nfts,
         COUNT(*) FILTER (
           WHERE status = 'sold'
         )::INTEGER AS sold_nfts
       FROM nx_nfts`
    );

    const orders = await pool.query(
      `SELECT
         COUNT(*)::INTEGER AS total_orders,
         COALESCE(SUM(platform_fee), 0) AS platform_revenue
       FROM nx_orders
       WHERE status = 'completed'`
    );

    res.json({
      success: true,

      users: users.rows[0],
      total_users: users.rows[0].total,

      deposits: deposits.rows[0],
      withdrawals: withdrawals.rows[0],

      marketplace: {
        ...marketplace.rows[0],
        ...orders.rows[0]
      },

      orders: orders.rows[0]
    });
  })
);


/* ============================================================
   5. ADMIN PENDING REQUESTS
   GET /api/admin/requests
   GET /api/admin/deposits
   GET /api/admin/withdrawals
   ============================================================ */

async function getAdminRequests(req, res) {
  const deposits = await pool.query(
    `SELECT
       d.*,
       u.name,
       u.email
     FROM nx_deposits d
     JOIN nx_users u
       ON u.id = d.user_id
     WHERE d.status = 'pending'
     ORDER BY d.created_at ASC`
  );

  const withdrawals = await pool.query(
    `SELECT
       w.*,
       u.name,
       u.email
     FROM nx_withdrawals w
     JOIN nx_users u
       ON u.id = w.user_id
     WHERE w.status = 'pending'
     ORDER BY w.created_at ASC`
  );

  res.json({
    success: true,
    deposits: deposits.rows,
    withdrawals: withdrawals.rows,
    total_pending:
      deposits.rows.length + withdrawals.rows.length
  });
}

app.get(
  "/api/admin/requests",
  authenticate,
  requireAdmin,
  asyncHandler(getAdminRequests)
);

app.get(
  "/api/admin/deposits",
  authenticate,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const result = await pool.query(
      `SELECT d.*, u.name, u.email
       FROM nx_deposits d
       JOIN nx_users u ON u.id = d.user_id
       ORDER BY d.created_at DESC`
    );

    res.json({
      success: true,
      deposits: result.rows
    });
  })
);

app.get(
  "/api/admin/withdrawals",
  authenticate,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const result = await pool.query(
      `SELECT w.*, u.name, u.email
       FROM nx_withdrawals w
       JOIN nx_users u ON u.id = w.user_id
       ORDER BY w.created_at DESC`
    );

    res.json({
      success: true,
      withdrawals: result.rows
    });
  })
);


/* ============================================================
   6. ADMIN SETTINGS
   GET /api/admin/settings
   PATCH /api/admin/settings

   Existing settings are preserved unless updated by admin.
   Referral rewards remain disabled.
   ============================================================ */

app.get(
  "/api/admin/settings",
  authenticate,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const result = await pool.query(
      `SELECT setting_key, setting_value
       FROM nx_settings
       ORDER BY setting_key`
    );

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
  authenticate,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const allowed = [
      "minimum_deposit",
      "minimum_withdrawal",
      "token_rate",
      "platform_fee_percent",
      "deposit_address",
      "deposit_network",
      "frontend_url"
    ];

    const updates = [];

    for (const key of allowed) {
      if (req.body[key] === undefined) continue;

      const value = String(req.body[key]).trim();

      if (!value || value.length > 500) {
        return res.status(400).json({
          success: false,
          message: `Invalid setting: ${key}`
        });
      }

      if (
        [
          "minimum_deposit",
          "minimum_withdrawal",
          "token_rate",
          "platform_fee_percent"
        ].includes(key)
      ) {
        const number = Number(value);

        if (
          !Number.isFinite(number) ||
          number < 0 ||
          number > 100000000
        ) {
          return res.status(400).json({
            success: false,
            message: `Invalid numeric setting: ${key}`
          });
        }

        if (
          key === "token_rate" &&
          number <= 0
        ) {
          return res.status(400).json({
            success: false,
            message: "Token rate must be greater than zero."
          });
        }

        if (
          key === "platform_fee_percent" &&
          number > 100
        ) {
          return res.status(400).json({
            success: false,
            message: "Platform fee cannot exceed 100%."
          });
        }
      }

      if (key === "deposit_network") {
        if (!/^[A-Z0-9_-]{2,30}$/i.test(value)) {
          return res.status(400).json({
            success: false,
            message: "Invalid deposit network."
          });
        }
      }

      if (
        key === "deposit_address" &&
        value.length < 5
      ) {
        return res.status(400).json({
          success: false,
          message: "Invalid deposit address."
        });
      }

      if (
        key === "frontend_url" &&
        !/^https?:\/\//i.test(value)
      ) {
        return res.status(400).json({
          success: false,
          message: "Frontend URL must begin with http:// or https://."
        });
      }

      updates.push([key, value]);
    }

    for (const [key, value] of updates) {
      await pool.query(
        `INSERT INTO nx_settings
         (setting_key, setting_value)
         VALUES ($1, $2)
         ON CONFLICT (setting_key)
         DO UPDATE SET
           setting_value = EXCLUDED.setting_value`,
        [key, value]
      );
    }

    res.json({
      success: true,
      message: "Settings updated successfully."
    });
  })
);


/* ============================================================
   7. ADMIN USER MANAGEMENT
   GET /api/admin/users
   PATCH /api/admin/users/:id/status
   ============================================================ */

app.get(
  "/api/admin/users",
  authenticate,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const result = await pool.query(
      `SELECT
         id,
         name,
         email,
         role,
         status,
         referral_code,
         referred_by,
         created_at
       FROM nx_users
       ORDER BY created_at DESC`
    );

    res.json({
      success: true,
      users: result.rows
    });
  })
);

app.patch(
  "/api/admin/users/:id/status",
  authenticate,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const status = String(
      req.body.status || ""
    ).toLowerCase();

    if (!["active", "blocked"].includes(status)) {
      return res.status(400).json({
        success: false,
        message: "Status must be active or blocked."
      });
    }

    if (
      String(req.params.id) === String(req.user.id)
    ) {
      return res.status(400).json({
        success: false,
        message: "You cannot change your own account status."
      });
    }

    const result = await pool.query(
      `UPDATE nx_users
       SET status = $1
       WHERE id = $2
       RETURNING id, name, email, status`,
      [status, req.params.id]
    );

    if (!result.rows.length) {
      return res.status(404).json({
        success: false,
        message: "User not found."
      });
    }

    if (status === "blocked") {
      await pool.query(
        `DELETE FROM nx_sessions
         WHERE user_id = $1`,
        [req.params.id]
      );
    }

    res.json({
      success: true,
      message: `User ${status} successfully.`,
      user: result.rows[0]
    });
  })
);


/* ============================================================
   8. ADMIN UNLOCKS NFT COINS
   POST /api/admin/wallets/:userId/unlock

   Moves locked coins into unlocked balance.
   ============================================================ */

app.post(
  "/api/admin/wallets/:userId/unlock",
  authenticate,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const amount = money(req.body.amount);

    if (amount <= 0) {
      return res.status(400).json({
        success: false,
        message: "Enter a valid unlock amount."
      });
    }

    const client = await pool.connect();

    try {
      await client.query("BEGIN");

      const wallet = await getWallet(
        client,
        req.params.userId
      );

      if (Number(wallet.locked_balance) < amount) {
        throw new Error(
          "Insufficient locked NFT Coins."
        );
      }

      await client.query(
        `UPDATE nx_wallets
         SET locked_balance = locked_balance - $1,
             balance = balance + $1,
             updated_at = NOW()
         WHERE user_id = $2`,
        [
          amount,
          req.params.userId
        ]
      );

      await addTransaction(
        client,
        req.params.userId,
        "coin_unlock",
        amount,
        "approved",
        "NFT Coins unlocked by administrator.",
        `UNLOCK-${Date.now()}`
      );

      await client.query("COMMIT");

      res.json({
        success: true,
        message: "NFT Coins unlocked successfully.",
        unlocked_amount: amount
      });

    } catch (error) {
      await client.query("ROLLBACK");
      throw error;

    } finally {
      client.release();
    }
  })
);


/* ============================================================
   9. BASIC HEALTH CHECK
   GET /
   GET /api/health
   ============================================================ */

app.get("/", (req, res) => {
  res.json({
    success: true,
    message: "NFT Nexus Backend is Running!",
    version: "1.0.0"
  });
});

app.get("/api/health", asyncHandler(async (req, res) => {
  await pool.query("SELECT 1");

  res.json({
    success: true,
    message: "NFT Nexus backend and database are connected."
  });
}));


/* ============================================================
   10. NOT FOUND HANDLER
   ============================================================ */

app.use((req, res) => {
  res.status(404).json({
    success: false,
    message: "API endpoint not found.",
    path: req.originalUrl
  });
});


/* ============================================================
   11. GLOBAL ERROR HANDLER
   ============================================================ */

app.use((error, req, res, next) => {
  console.error(
    "NFT NEXUS ERROR:",
    error.message
  );

  if (res.headersSent) {
    return next(error);
  }

  let status = error.status || 500;

  if (error.code === "23505") {
    status = 409;
  }

  if (error.code === "23503") {
    status = 400;
  }

  res.status(status).json({
    success: false,
    message:
      status >= 500
        ? "A server error occurred. Please try again."
        : error.message
  });
});


/* ============================================================
   12. START SERVER
   ============================================================ */

async function startServer() {
  try {
    await pool.query("SELECT 1");

    console.log("PostgreSQL connection successful.");

    await initializeDatabase();

    console.log("Database tables ready.");

    app.listen(PORT, "0.0.0.0", () => {
      console.log("");
      console.log("====================================");
      console.log("       NFT NEXUS BACKEND");
      console.log("====================================");
      console.log(`Server: http://localhost:${PORT}`);
      console.log("Database: Connected");
      console.log("Status: Running");
      console.log("====================================");
      console.log("");
    });

  } catch (error) {
    console.error(
      "NFT NEXUS STARTUP FAILED:",
      error
    );

    process.exit(1);
  }
}

startServer();

/* ============================================================
   END OF SERVER.JS — PART 4 OF 4
   ============================================================ */
