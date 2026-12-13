
/* ============================================================
   NFT NEXUS — COMPLETE BACKEND
   PART 1 OF 2 — CORE, DATABASE, AUTHENTICATION, DASHBOARD
   Database: PostgreSQL
   ============================================================ */

const express = require("express");
const { Pool } = require("pg");
const crypto = require("crypto");
require("dotenv").config();

const app = express();

app.use(express.json({ limit: "2mb" }));
app.use(express.urlencoded({ extended: true }));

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

/* ============================================================
   1. SERVER CONFIGURATION
   ============================================================ */

const PORT = Number(process.env.PORT || 5000);

const pool = new Pool(
  process.env.DATABASE_URL
    ? {
        connectionString: process.env.DATABASE_URL,
        ssl:
          process.env.DATABASE_SSL === "true"
            ? { rejectUnauthorized: false }
            : undefined,
      }
    : {
        host: process.env.DB_HOST || process.env.PGHOST || "localhost",
        port: Number(process.env.DB_PORT || process.env.PGPORT || 5432),
        database:
          process.env.DB_NAME || process.env.PGDATABASE,
        user:
          process.env.DB_USER || process.env.PGUSER,
        password:
          process.env.DB_PASSWORD || process.env.PGPASSWORD,
      }
);

pool.on("error", (error) => {
  console.error("PostgreSQL pool error:", error.message);
});

/* ============================================================
   2. SECURITY CONFIGURATION
   ============================================================ */

const TOKEN_SECRET = process.env.TOKEN_SECRET;

if (!TOKEN_SECRET || TOKEN_SECRET.length < 32) {
  throw new Error(
    "TOKEN_SECRET must be configured in .env with at least 32 characters."
  );
}

const hashPassword = (password) => {
  return new Promise((resolve, reject) => {
    const salt = crypto.randomBytes(16).toString("hex");

    crypto.scrypt(password, salt, 64, (error, derivedKey) => {
      if (error) return reject(error);

      resolve(
        `${salt}:${derivedKey.toString("hex")}`
      );
    });
  });
};

const verifyPassword = (password, storedHash) => {
  return new Promise((resolve, reject) => {
    const [salt, key] = String(storedHash).split(":");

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
};

const createToken = (user) => {
  const payload = Buffer.from(
    JSON.stringify({
      id: user.id,
      role: user.role,
      expires: Date.now() + 7 * 24 * 60 * 60 * 1000,
    })
  ).toString("base64url");

  const signature = crypto
    .createHmac("sha256", TOKEN_SECRET)
    .update(payload)
    .digest("hex");

  return `${payload}.${signature}`;
};

const verifyToken = (token) => {
  const parts = String(token || "").split(".");

  if (parts.length !== 2) return null;

  const [payload, signature] = parts;

  const expected = crypto
    .createHmac("sha256", TOKEN_SECRET)
    .update(payload)
    .digest("hex");

  const a = Buffer.from(signature, "hex");
  const b = Buffer.from(expected, "hex");

  if (
    a.length !== b.length ||
    !crypto.timingSafeEqual(a, b)
  ) {
    return null;
  }

  try {
    const data = JSON.parse(
      Buffer.from(payload, "base64url").toString()
    );

    if (data.expires < Date.now()) return null;

    return data;
  } catch {
    return null;
  }
};

/* ============================================================
   3. GENERAL HELPERS
   ============================================================ */

const asyncHandler = (handler) => {
  return (req, res, next) => {
    Promise.resolve(handler(req, res, next)).catch(next);
  };
};

const cleanEmail = (email) =>
  String(email || "").trim().toLowerCase();

const generateReferralCode = () =>
  crypto.randomBytes(5).toString("hex").toUpperCase();

const publicUser = (user) => ({
  id: user.id,
  name: user.name,
  email: user.email,
  referral_code: user.referral_code,
  role: user.role,
  status: user.status,
  created_at: user.created_at,
});

/* ============================================================
   4. DATABASE INITIALIZATION
   Existing tables are preserved.
   CREATE TABLE IF NOT EXISTS does not delete existing data.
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
  `);

  await pool.query(`
    CREATE INDEX IF NOT EXISTS nx_users_email_idx
    ON nx_users(email);

    CREATE INDEX IF NOT EXISTS nx_sessions_user_idx
    ON nx_sessions(user_id);

    CREATE INDEX IF NOT EXISTS nx_transactions_user_idx
    ON nx_transactions(user_id);

    CREATE INDEX IF NOT EXISTS nx_transactions_date_idx
    ON nx_transactions(created_at);
  `);

  console.log("NFT Nexus database initialized.");
}

/* ============================================================
   5. AUTHENTICATION MIDDLEWARE
   ============================================================ */

const authenticate = asyncHandler(async (req, res, next) => {
  const authorization = req.headers.authorization || "";

  if (!authorization.startsWith("Bearer ")) {
    return res.status(401).json({
      success: false,
      message: "Authentication required.",
    });
  }

  const token = authorization.slice(7);
  const decoded = verifyToken(token);

  if (!decoded) {
    return res.status(401).json({
      success: false,
      message: "Invalid or expired session.",
    });
  }

  const tokenHash = crypto
    .createHash("sha256")
    .update(token)
    .digest("hex");

  const result = await pool.query(
    `SELECT u.id, u.name, u.email, u.role,
            u.status, u.referral_code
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
      message: "Session not found or account inactive.",
    });
  }

  req.user = result.rows[0];
  req.tokenHash = tokenHash;

  next();
});

const requireAdmin = (req, res, next) => {
  if (!req.user || req.user.role !== "admin") {
    return res.status(403).json({
      success: false,
      message: "Administrator access required.",
    });
  }

  next();
};

/* ============================================================
   6. SIGNUP API
   POST /api/auth/signup
   ============================================================ */

app.post(
  "/api/auth/signup",
  asyncHandler(async (req, res) => {
    const name = String(req.body.name || "").trim();
    const email = cleanEmail(req.body.email);
    const password = String(req.body.password || "");
    const referralInput = String(
      req.body.referral_code || ""
    ).trim().toUpperCase();

    if (!name || !email || !password) {
      return res.status(400).json({
        success: false,
        message: "Name, email and password are required.",
      });
    }

    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return res.status(400).json({
        success: false,
        message: "Invalid email address.",
      });
    }

    if (password.length < 8) {
      return res.status(400).json({
        success: false,
        message: "Password must contain at least 8 characters.",
      });
    }

    const existing = await pool.query(
      "SELECT id FROM nx_users WHERE email = $1",
      [email]
    );

    if (existing.rows.length) {
      return res.status(409).json({
        success: false,
        message: "Email already registered.",
      });
    }

    let referrerId = null;

    if (referralInput) {
      const referrer = await pool.query(
        `SELECT id FROM nx_users
         WHERE referral_code = $1
           AND status = 'active'`,
        [referralInput]
      );

      if (!referrer.rows.length) {
        return res.status(400).json({
          success: false,
          message: "Invalid referral code.",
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
          referrerId,
        ]
      );

      const user = created.rows[0];

      await client.query(
        "INSERT INTO nx_wallets (user_id) VALUES ($1)",
        [user.id]
      );

      const token = createToken(user);

      const tokenHash = crypto
        .createHash("sha256")
        .update(token)
        .digest("hex");

      await client.query(
        `INSERT INTO nx_sessions
         (user_id, token_hash, expires_at)
         VALUES ($1, $2, NOW() + INTERVAL '7 days')`,
        [user.id, tokenHash]
      );

      await client.query("COMMIT");

      return res.status(201).json({
        success: true,
        message: "Account created successfully.",
        token,
        user: publicUser(user),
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
   7. LOGIN API
   POST /api/auth/login
   ============================================================ */

app.post(
  "/api/auth/login",
  asyncHandler(async (req, res) => {
    const email = cleanEmail(req.body.email);
    const password = String(req.body.password || "");

    if (!email || !password) {
      return res.status(400).json({
        success: false,
        message: "Email and password are required.",
      });
    }

    const result = await pool.query(
      `SELECT * FROM nx_users WHERE email = $1`,
      [email]
    );

    if (!result.rows.length) {
      return res.status(401).json({
        success: false,
        message: "Invalid email or password.",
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
        message: "Invalid email or password.",
      });
    }

    if (user.status !== "active") {
      return res.status(403).json({
        success: false,
        message: "Your account is not active.",
      });
    }

    const token = createToken(user);

    const tokenHash = crypto
      .createHash("sha256")
      .update(token)
      .digest("hex");

    await pool.query(
      `INSERT INTO nx_sessions
       (user_id, token_hash, expires_at)
       VALUES ($1, $2, NOW() + INTERVAL '7 days')`,
      [user.id, tokenHash]
    );

    return res.json({
      success: true,
      message: "Login successful.",
      token,
      user: publicUser(user),
    });
  })
);

/* ============================================================
   8. LOGOUT API
   POST /api/auth/logout
   ============================================================ */

app.post(
  "/api/auth/logout",
  authenticate,
  asyncHandler(async (req, res) => {
    await pool.query(
      "DELETE FROM nx_sessions WHERE token_hash = $1",
      [req.tokenHash]
    );

    return res.json({
      success: true,
      message: "Logged out successfully.",
    });
  })
);

/* ============================================================
   9. CURRENT USER API
   GET /api/auth/me
   ============================================================ */

app.get(
  "/api/auth/me",
  authenticate,
  (req, res) => {
    res.json({
      success: true,
      user: req.user,
    });
  }
);

/* ============================================================
   10. DASHBOARD API
   GET /api/dashboard
   ============================================================ */

app.get(
  "/api/dashboard",
  authenticate,
  asyncHandler(async (req, res) => {
    const walletResult = await pool.query(
      `SELECT balance, total_deposit,
              total_withdrawal, total_earning
       FROM nx_wallets
       WHERE user_id = $1`,
      [req.user.id]
    );

    const transactionResult = await pool.query(
      `SELECT id, type, amount, status,
              reference, description, created_at
       FROM nx_transactions
       WHERE user_id = $1
       ORDER BY created_at DESC
       LIMIT 10`,
      [req.user.id]
    );

    const referralResult = await pool.query(
      `SELECT COUNT(*)::INTEGER AS total_referrals
       FROM nx_users
       WHERE referred_by = $1`,
      [req.user.id]
    );

    res.json({
      success: true,
      user: req.user,
      wallet: walletResult.rows[0] || {
        balance: 0,
        total_deposit: 0,
        total_withdrawal: 0,
        total_earning: 0,
      },
      total_referrals:
        referralResult.rows[0].total_referrals,
      recent_transactions: transactionResult.rows,
    });
  })
);

/* ============================================================
   PART 1 ENDS HERE
   PART 2 CONTINUES IN THIS SAME server.js FILE.
   DO NOT ADD ANOTHER express APP OR ANOTHER POOL.
   ============================================================ */

/* ============================================================
   NFT NEXUS — PART 2
   WALLET | DEPOSITS | WITHDRAWALS | MARKETPLACE
   ORDERS | REFERRALS | ADMIN
   ============================================================ */

/* ============================================================
   11. ADDITIONAL DATABASE TABLES
   ============================================================ */

async function initializePartTwo() {
  await pool.query(`
    ALTER TABLE nx_wallets
    ADD COLUMN IF NOT EXISTS locked_balance NUMERIC(18,2)
    NOT NULL DEFAULT 0;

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
    ["referral_level_1", "12"],
    ["referral_level_2", "4"],
    ["referral_level_3", "2"],
    ["deposit_address", ""],
    ["deposit_network", "TRC20"]
  ];

  for (const [key, value] of defaults) {
    await pool.query(
      `INSERT INTO nx_settings(setting_key, setting_value)
       VALUES($1, $2)
       ON CONFLICT(setting_key) DO NOTHING`,
      [key, value]
    );
  }

  console.log("NFT Nexus Part 2 database ready.");
}

/* ============================================================
   12. GENERAL FINANCIAL HELPERS
   ============================================================ */

const isWeekendPKT = () => {
  const day = new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Karachi",
    weekday: "short"
  }).format(new Date());

  return day === "Sat" || day === "Sun";
};

async function getSetting(key) {
  const result = await pool.query(
    "SELECT setting_value FROM nx_settings WHERE setting_key=$1",
    [key]
  );

  return result.rows.length
    ? result.rows[0].setting_value
    : null;
}

async function getWallet(client, userId) {
  const result = await client.query(
    `SELECT * FROM nx_wallets
     WHERE user_id=$1 FOR UPDATE`,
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
     (user_id,type,amount,status,description,reference)
     VALUES($1,$2,$3,$4,$5,$6)`,
    [userId, type, amount, status, description, reference]
  );
}

const money = (value) => {
  const number = Number(value);

  if (!Number.isFinite(number)) {
    throw new Error("Invalid amount.");
  }

  return number;
};

/* ============================================================
   13. WALLET API
   GET /api/wallet
   ============================================================ */

app.get(
  "/api/wallet",
  authenticate,
  asyncHandler(async (req, res) => {
    const result = await pool.query(
      `SELECT balance, locked_balance,
              total_deposit, total_withdrawal,
              total_earning
       FROM nx_wallets
       WHERE user_id=$1`,
      [req.user.id]
    );

    res.json({
      success: true,
      wallet: result.rows[0]
    });
  })
);

/* ============================================================
   14. DEPOSIT REQUEST
   POST /api/deposits
   ============================================================ */

app.post(
  "/api/deposits",
  authenticate,
  asyncHandler(async (req, res) => {
    const amount = money(req.body.amount);
    const txHash = String(
      req.body.transaction_hash || ""
    ).trim();

    const network = String(
      req.body.network || "TRC20"
    ).trim().toUpperCase();

    const minimum = Number(
      await getSetting("minimum_deposit")
    );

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

    if (!["TRC20"].includes(network)) {
      return res.status(400).json({
        success: false,
        message: "Unsupported payment network."
      });
    }

    const result = await pool.query(
      `INSERT INTO nx_deposits
       (user_id,amount,network,transaction_hash)
       VALUES($1,$2,$3,$4)
       RETURNING *`,
      [req.user.id, amount, network, txHash]
    );

    res.status(201).json({
      success: true,
      message: "Deposit submitted for admin verification.",
      deposit: result.rows[0]
    });
  })
);

/* ============================================================
   15. MY DEPOSIT HISTORY
   GET /api/deposits/my
   ============================================================ */

app.get(
  "/api/deposits/my",
  authenticate,
  asyncHandler(async (req, res) => {
    const result = await pool.query(
      `SELECT * FROM nx_deposits
       WHERE user_id=$1
       ORDER BY created_at DESC`,
      [req.user.id]
    );

    res.json({
      success: true,
      deposits: result.rows
    });
  })
);

/* ============================================================
   16. ADMIN APPROVES DEPOSIT
   PATCH /api/admin/deposits/:id/approve
   97% LOCKED + 3% UNLOCKED
   ============================================================ */

app.patch(
  "/api/admin/deposits/:id/approve",
  authenticate,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const client = await pool.connect();

    try {
      await client.query("BEGIN");

      const depositResult = await client.query(
        `SELECT * FROM nx_deposits
         WHERE id=$1 FOR UPDATE`,
        [req.params.id]
      );

      if (!depositResult.rows.length) {
        throw new Error("Deposit not found.");
      }

      const deposit = depositResult.rows[0];

      if (deposit.status !== "pending") {
        throw new Error("Deposit already reviewed.");
      }

      const amount = Number(deposit.amount);
      const unlocked = Number((amount * 0.03).toFixed(2));
      const locked = Number((amount - unlocked).toFixed(2));

      const wallet = await getWallet(
        client,
        deposit.user_id
      );

      await client.query(
        `UPDATE nx_wallets
         SET balance=balance+$1,
             locked_balance=locked_balance+$2,
             total_deposit=total_deposit+$3,
             updated_at=NOW()
         WHERE user_id=$4`,
        [unlocked, locked, amount, deposit.user_id]
      );

      await client.query(
        `UPDATE nx_deposits
         SET status='approved', reviewed_at=NOW()
         WHERE id=$1`,
        [deposit.id]
      );

      await addTransaction(
        client,
        deposit.user_id,
        "deposit",
        amount,
        "approved",
        `Deposit approved: ${unlocked} unlocked and ${locked} locked NFT Coins.`,
        `DEP-${deposit.id}`
      );

      await client.query("COMMIT");

      res.json({
        success: true,
        message: "Deposit approved.",
        deposit_amount: amount,
        unlocked_coins: unlocked,
        locked_coins: locked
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
   17. ADMIN REJECTS DEPOSIT
   PATCH /api/admin/deposits/:id/reject
   ============================================================ */

app.patch(
  "/api/admin/deposits/:id/reject",
  authenticate,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const result = await pool.query(
      `UPDATE nx_deposits
       SET status='rejected',
           admin_note=$1,
           reviewed_at=NOW()
       WHERE id=$2 AND status='pending'
       RETURNING id`,
      [
        String(req.body.note || "Rejected"),
        req.params.id
      ]
    );

    if (!result.rows.length) {
      return res.status(404).json({
        success: false,
        message: "Pending deposit not found."
      });
    }

    res.json({
      success: true,
      message: "Deposit rejected."
    });
  })
);

/* ============================================================
   18. WITHDRAWAL REQUEST
   POST /api/withdrawals
   One request per rolling 24 hours.
   Maximum 3% of approved deposits.
   ============================================================ */

app.post(
  "/api/withdrawals",
  authenticate,
  asyncHandler(async (req, res) => {
    const amount = money(req.body.amount);
    const address = String(
      req.body.wallet_address || ""
    ).trim();

    const minimum = Number(
      await getSetting("minimum_withdrawal")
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
        message: "Valid withdrawal address required."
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
        `SELECT id FROM nx_withdrawals
         WHERE user_id=$1
           AND created_at > NOW() - INTERVAL '24 hours'
           AND status IN ('pending','approved')
         LIMIT 1`,
        [req.user.id]
      );

      if (recent.rows.length) {
        throw new Error(
          "Only one withdrawal request is allowed every 24 hours."
        );
      }

      const totalInvestment = Number(wallet.total_deposit);
      const maximum = Number(
        (totalInvestment * 0.03).toFixed(2)
      );

      if (amount > maximum) {
        throw new Error(
          `Maximum withdrawal allowed is ${maximum}.`
        );
      }

      if (Number(wallet.balance) < amount) {
        throw new Error("Insufficient unlocked NFT Coins.");
      }

      await client.query(
        `UPDATE nx_wallets
         SET balance=balance-$1, updated_at=NOW()
         WHERE user_id=$2`,
        [amount, req.user.id]
      );

      const created = await client.query(
        `INSERT INTO nx_withdrawals
         (user_id,amount,wallet_address,network)
         VALUES($1,$2,$3,'TRC20')
         RETURNING *`,
        [req.user.id, amount, address]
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
        message: "Withdrawal submitted for approval.",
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
  })
);

/* ============================================================
   19. MY WITHDRAWAL HISTORY
   GET /api/withdrawals/my
   ============================================================ */

app.get(
  "/api/withdrawals/my",
  authenticate,
  asyncHandler(async (req, res) => {
    const result = await pool.query(
      `SELECT * FROM nx_withdrawals
       WHERE user_id=$1
       ORDER BY created_at DESC`,
      [req.user.id]
    );

    res.json({
      success: true,
      withdrawals: result.rows
    });
  })
);

/* ============================================================
   20. ADMIN APPROVES WITHDRAWAL
   PATCH /api/admin/withdrawals/:id/approve
   Admin must manually verify/send payment first.
   ============================================================ */

app.patch(
  "/api/admin/withdrawals/:id/approve",
  authenticate,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const client = await pool.connect();

    try {
      await client.query("BEGIN");

      const result = await client.query(
        `SELECT * FROM nx_withdrawals
         WHERE id=$1 FOR UPDATE`,
        [req.params.id]
      );

      if (!result.rows.length) {
        throw new Error("Withdrawal not found.");
      }

      const withdrawal = result.rows[0];

      if (withdrawal.status !== "pending") {
        throw new Error("Withdrawal already reviewed.");
      }

      await client.query(
        `UPDATE nx_withdrawals
         SET status='approved',
             admin_note=$1,
             reviewed_at=NOW()
         WHERE id=$2`,
        [
          String(req.body.note || "Payment sent and verified"),
          withdrawal.id
        ]
      );

      await client.query(
        `UPDATE nx_wallets
         SET total_withdrawal=total_withdrawal+$1,
             updated_at=NOW()
         WHERE user_id=$2`,
        [withdrawal.amount, withdrawal.user_id]
      );

      await client.query(
        `UPDATE nx_transactions
         SET status='approved'
         WHERE reference=$1 AND type='withdrawal'`,
        [`WD-${withdrawal.id}`]
      );

      await client.query("COMMIT");

      res.json({
        success: true,
        message: "Withdrawal approved."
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
   21. ADMIN REJECTS WITHDRAWAL
   Refunds previously reserved unlocked coins.
   ============================================================ */

app.patch(
  "/api/admin/withdrawals/:id/reject",
  authenticate,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const client = await pool.connect();

    try {
      await client.query("BEGIN");

      const result = await client.query(
        `SELECT * FROM nx_withdrawals
         WHERE id=$1 FOR UPDATE`,
        [req.params.id]
      );

      if (!result.rows.length) {
        throw new Error("Withdrawal not found.");
      }

      const withdrawal = result.rows[0];

      if (withdrawal.status !== "pending") {
        throw new Error("Withdrawal already reviewed.");
      }

      await client.query(
        `UPDATE nx_wallets
         SET balance=balance+$1, updated_at=NOW()
         WHERE user_id=$2`,
        [withdrawal.amount, withdrawal.user_id]
      );

      await client.query(
        `UPDATE nx_withdrawals
         SET status='rejected',
             admin_note=$1,
             reviewed_at=NOW()
         WHERE id=$2`,
        [
          String(req.body.note || "Rejected"),
          withdrawal.id
        ]
      );

      await client.query(
        `UPDATE nx_transactions
         SET status='rejected'
         WHERE reference=$1 AND type='withdrawal'`,
        [`WD-${withdrawal.id}`]
      );

      await client.query("COMMIT");

      res.json({
        success: true,
        message: "Withdrawal rejected and balance refunded."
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
   22. MARKETPLACE LISTING
   GET /api/marketplace
   ============================================================ */

app.get(
  "/api/marketplace",
  asyncHandler(async (req, res) => {
    const result = await pool.query(
      `SELECT n.*, u.name AS seller_name
       FROM nx_nfts n
       LEFT JOIN nx_users u ON u.id=n.owner_id
       WHERE n.status='available'
       ORDER BY n.created_at DESC`
    );

    res.json({
      success: true,
      marketplace_open: !isWeekendPKT(),
      nfts: result.rows
    });
  })
);

/* ============================================================
   23. ADMIN CREATES NFT
   POST /api/admin/nfts
   ============================================================ */

app.post(
  "/api/admin/nfts",
  authenticate,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const title = String(req.body.title || "").trim();
    const description = String(
      req.body.description || ""
    );
    const imageUrl = String(req.body.image_url || "").trim();
    const price = money(req.body.price);

    if (!title || title.length > 180 || price <= 0) {
      return res.status(400).json({
        success: false,
        message: "Valid title and price are required."
      });
    }

    if (imageUrl && !/^https:\/\//i.test(imageUrl)) {
      return res.status(400).json({
        success: false,
        message: "Image URL must use HTTPS."
      });
    }

    const result = await pool.query(
      `INSERT INTO nx_nfts
       (title,description,image_url,price)
       VALUES($1,$2,$3,$4)
       RETURNING *`,
      [title, description, imageUrl || null, price]
    );

    res.status(201).json({
      success: true,
      nft: result.rows[0]
    });
  })
);

/* ============================================================
   24. NFT PURCHASE
   POST /api/marketplace/buy/:id
   ============================================================ */

app.post(
  "/api/marketplace/buy/:id",
  authenticate,
  asyncHandler(async (req, res) => {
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
        `SELECT * FROM nx_nfts
         WHERE id=$1 AND status='available'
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

      const price = Number(nft.price);
      const feePercent = Number(
        await getSetting("platform_fee_percent")
      );

      const fee = Number(
        (price * feePercent / 100).toFixed(2)
      );

      const sellerAmount = Number(
        (price - fee).toFixed(2)
      );

      const buyerWallet = await getWallet(
        client,
        req.user.id
      );

      if (Number(buyerWallet.balance) < price) {
        throw new Error("Insufficient unlocked NFT Coins.");
      }

      await client.query(
        `UPDATE nx_wallets
         SET balance=balance-$1, updated_at=NOW()
         WHERE user_id=$2`,
        [price, req.user.id]
      );

      if (nft.owner_id) {
        await client.query(
          `INSERT INTO nx_wallets(user_id)
           VALUES($1) ON CONFLICT(user_id) DO NOTHING`,
          [nft.owner_id]
        );

        await client.query(
          `UPDATE nx_wallets
           SET balance=balance+$1,
               total_earning=total_earning+$1,
               updated_at=NOW()
           WHERE user_id=$2`,
          [sellerAmount, nft.owner_id]
        );
      }

      const orderResult = await client.query(
        `INSERT INTO nx_orders
         (buyer_id,seller_id,nft_id,amount,platform_fee,status)
         VALUES($1,$2,$3,$4,$5,'completed')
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
         SET owner_id=$1, status='sold'
         WHERE id=$2`,
        [req.user.id, nft.id]
      );

      await addTransaction(
        client,
        req.user.id,
        "nft_purchase",
        price,
        "approved",
        `Purchased NFT: ${nft.title}`,
        `ORDER-${orderResult.rows[0].id}`
      );

      if (nft.owner_id) {
        await addTransaction(
          client,
          nft.owner_id,
          "nft_sale",
          sellerAmount,
          "approved",
          `NFT sold: ${nft.title}`,
          `ORDER-${orderResult.rows[0].id}`
        );
      }

      /* THREE GENERATION REFERRAL REWARDS
         Rewards are calculated only from platform fee.
         Never from deposits or signup.
      */

      const referralRates = [
        Number(await getSetting("referral_level_1")),
        Number(await getSetting("referral_level_2")),
        Number(await getSetting("referral_level_3"))
      ];

      let currentUserId = req.user.id;

      for (let generation = 1; generation <= 3; generation++) {
        const parentResult = await client.query(
          `SELECT referred_by
           FROM nx_users WHERE id=$1`,
          [currentUserId]
        );

        const parentId = parentResult.rows[0]?.referred_by;

        if (!parentId) break;

        const reward = Number(
          (fee * referralRates[generation - 1] / 100).toFixed(2)
        );

        if (reward > 0) {
          await client.query(
            `UPDATE nx_wallets
             SET balance=balance+$1,
                 total_earning=total_earning+$1,
                 updated_at=NOW()
             WHERE user_id=$2`,
            [reward, parentId]
          );

          await client.query(
            `INSERT INTO nx_referral_rewards
             (order_id,user_id,generation,amount)
             VALUES($1,$2,$3,$4)
             ON CONFLICT(order_id,user_id,generation)
             DO NOTHING`,
            [
              orderResult.rows[0].id,
              parentId,
              generation,
              reward
            ]
          );

          await addTransaction(
            client,
            parentId,
            "referral_reward",
            reward,
            "approved",
            `Generation ${generation} marketplace commission reward.`,
            `ORDER-${orderResult.rows[0].id}`
          );
        }

        currentUserId = parentId;
      }

      await client.query("COMMIT");

      res.json({
        success: true,
        message: "NFT purchased successfully.",
        order: orderResult.rows[0],
        platform_fee: fee,
        seller_payment: sellerAmount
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
   25. PURCHASE HISTORY
   GET /api/orders/my
   ============================================================ */

app.get(
  "/api/orders/my",
  authenticate,
  asyncHandler(async (req, res) => {
    const result = await pool.query(
      `SELECT o.*, n.title, n.image_url
       FROM nx_orders o
       JOIN nx_nfts n ON n.id=o.nft_id
       WHERE o.buyer_id=$1 OR o.seller_id=$1
       ORDER BY o.created_at DESC`,
      [req.user.id]
    );

    res.json({
      success: true,
      orders: result.rows
    });
  })
);

/* ============================================================
   26. REFERRAL INFORMATION
   GET /api/referrals
   ============================================================ */

app.get(
  "/api/referrals",
  authenticate,
  asyncHandler(async (req, res) => {
    const users = await pool.query(
      `SELECT id,name,email,created_at
       FROM nx_users
       WHERE referred_by=$1
       ORDER BY created_at DESC`,
      [req.user.id]
    );

    const rewards = await pool.query(
      `SELECT generation,
              COALESCE(SUM(amount),0) AS total
       FROM nx_referral_rewards
       WHERE user_id=$1
       GROUP BY generation
       ORDER BY generation`,
      [req.user.id]
    );

    res.json({
      success: true,
      referral_code: req.user.referral_code,
      total_referrals: users.rows.length,
      referrals: users.rows,
      rewards: rewards.rows
    });
  })
);

/* ============================================================
   27. TRANSACTION HISTORY
   GET /api/transactions/my
   ============================================================ */

app.get(
  "/api/transactions/my",
  authenticate,
  asyncHandler(async (req, res) => {
    const result = await pool.query(
      `SELECT * FROM nx_transactions
       WHERE user_id=$1
       ORDER BY created_at DESC`,
      [req.user.id]
    );

    res.json({
      success: true,
      transactions: result.rows
    });
  })
);

/* ============================================================
   28. ADMIN DASHBOARD
   GET /api/admin/dashboard
   ============================================================ */

app.get(
  "/api/admin/dashboard",
  authenticate,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const users = await pool.query(
      "SELECT COUNT(*)::INTEGER AS total FROM nx_users"
    );

    const deposits = await pool.query(
      `SELECT
       COUNT(*) FILTER (WHERE status='pending')::INTEGER AS pending,
       COALESCE(SUM(amount) FILTER (WHERE status='approved'),0) AS approved
       FROM nx_deposits`
    );

    const withdrawals = await pool.query(
      `SELECT
       COUNT(*) FILTER (WHERE status='pending')::INTEGER AS pending,
       COALESCE(SUM(amount) FILTER (WHERE status='approved'),0) AS approved
       FROM nx_withdrawals`
    );

    const orders = await pool.query(
      `SELECT COUNT(*)::INTEGER AS total,
              COALESCE(SUM(platform_fee),0) AS platform_revenue
       FROM nx_orders WHERE status='completed'`
    );

    res.json({
      success: true,
      total_users: users.rows[0].total,
      deposits: deposits.rows[0],
      withdrawals: withdrawals.rows[0],
      marketplace: orders.rows[0]
    });
  })
);

/* ============================================================
   29. ADMIN PENDING REQUESTS
   GET /api/admin/requests
   ============================================================ */

app.get(
  "/api/admin/requests",
  authenticate,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const deposits = await pool.query(
      `SELECT d.*,u.name,u.email
       FROM nx_deposits d
       JOIN nx_users u ON u.id=d.user_id
       WHERE d.status='pending'
       ORDER BY d.created_at ASC`
    );

    const withdrawals = await pool.query(
      `SELECT w.*,u.name,u.email
       FROM nx_withdrawals w
       JOIN nx_users u ON u.id=w.user_id
       WHERE w.status='pending'
       ORDER BY w.created_at ASC`
    );

    res.json({
      success: true,
      deposits: deposits.rows,
      withdrawals: withdrawals.rows
    });
  })
);

/* ============================================================
   30. ADMIN SETTINGS
   GET /api/admin/settings
   PATCH /api/admin/settings
   ============================================================ */

app.get(
  "/api/admin/settings",
  authenticate,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const result = await pool.query(
      "SELECT setting_key,setting_value FROM nx_settings"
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
      "referral_level_1",
      "referral_level_2",
      "referral_level_3",
      "deposit_address"
    ];

    for (const key of allowed) {
      if (req.body[key] === undefined) continue;

      const value = String(req.body[key]).trim();

      if (value.length > 500) {
        return res.status(400).json({
          success: false,
          message: `Invalid setting: ${key}`
        });
      }

      if (key !== "deposit_address") {
        const number = Number(value);

        if (!Number.isFinite(number) || number < 0) {
          return res.status(400).json({
            success: false,
            message: `Invalid numeric setting: ${key}`
          });
        }

        if (
          key.startsWith("referral_level_") &&
          number > 100
        ) {
          return res.status(400).json({
            success: false,
            message: "Referral rate cannot exceed 100%."
          });
        }
      }

      await pool.query(
        `INSERT INTO nx_settings(setting_key,setting_value)
         VALUES($1,$2)
         ON CONFLICT(setting_key)
         DO UPDATE SET setting_value=EXCLUDED.setting_value`,
        [key, value]
      );
    }

    res.json({
      success: true,
      message: "Settings updated."
    });
  })
);

/* ============================================================
   31. ADMIN USER MANAGEMENT
   GET /api/admin/users
   PATCH /api/admin/users/:id/status
   ============================================================ */

app.get(
  "/api/admin/users",
  authenticate,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const result = await pool.query(
      `SELECT id,name,email,role,status,
              referral_code,created_at
       FROM nx_users ORDER BY created_at DESC`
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
    const status = String(req.body.status || "");

    if (!["active", "blocked"].includes(status)) {
      return res.status(400).json({
        success: false,
        message: "Status must be active or blocked."
      });
    }

    if (String(req.params.id) === String(req.user.id)) {
      return res.status(400).json({
        success: false,
        message: "You cannot change your own account status."
      });
    }

    const result = await pool.query(
      `UPDATE nx_users SET status=$1
       WHERE id=$2 RETURNING id,status`,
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
        "DELETE FROM nx_sessions WHERE user_id=$1",
        [req.params.id]
      );
    }

    res.json({
      success: true,
      user: result.rows[0]
    });
  })
);

/* ============================================================
   32. ADMIN UNLOCKS LOCKED NFT COINS
   POST /api/admin/wallets/:userId/unlock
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
        message: "Invalid unlock amount."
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
        throw new Error("Insufficient locked balance.");
      }

      await client.query(
        `UPDATE nx_wallets
         SET locked_balance=locked_balance-$1,
             balance=balance+$1,
             updated_at=NOW()
         WHERE user_id=$2`,
        [amount, req.params.userId]
      );

      await addTransaction(
        client,
        req.params.userId,
        "unlock",
        amount,
        "approved",
        "Locked NFT Coins released by administrator."
      );

      await client.query("COMMIT");

      res.json({
        success: true,
        message: "Locked NFT Coins unlocked.",
        amount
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
   33. SERVER STATUS
   GET /
   ============================================================ */

app.get("/", (req, res) => {
  res.json({
    success: true,
    message: "NFT Nexus Backend is Running!",
    version: "1.0.0",
    status: "online"
  });
});

/* ============================================================
   34. ERROR HANDLER
   ============================================================ */

app.use((err, req, res, next) => {
  console.error("API Error:", err.message);

  const status = err.message === "Insufficient unlocked NFT Coins."
    ? 400
    : err.message.includes("not found")
      ? 404
      : err.message.includes("already")
        ? 409
        : err.message.includes("Only one withdrawal")
          ? 429
          : 400;

  res.status(status).json({
    success: false,
    message: err.message || "Internal server error."
  });
});

/* ============================================================
   35. INITIALIZE DATABASE AND START SERVER
   ============================================================ */

async function startServer() {
  try {
    await pool.query("SELECT 1");

    await initializeDatabase();
    await initializePartTwo();

    app.listen(PORT, () => {
      console.log("----------------------------------");
      console.log("NFT NEXUS BACKEND IS RUNNING");
      console.log(`http://localhost:${PORT}`);
      console.log("PostgreSQL connected.");
      console.log("----------------------------------");
    });
  } catch (error) {
    console.error("SERVER START FAILED:", error.message);
    process.exit(1);
  }
}

startServer();
