/* ============================================================
   NFT NEXUS — FEATURES MODULE
   Referral engine · Piggy bank · Membership · Treasury · Banners
   ============================================================ */

"use strict";

module.exports = function registerNexusFeatures(app, deps) {
  const {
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
  } = deps;

  /* ==========================================================
     MEMBERSHIP
     ========================================================== */
  /* ==========================================================
     CATEGORY 1 — SETTINGS HELPERS
     ========================================================== */
  async function getSettingNumber(client, key, fallback = 0) {
    const r = await client.query(
      `SELECT value FROM nx_settings WHERE key = $1`,
      [key]
    );
    if (!r.rows.length) return fallback;
    const n = Number(r.rows[0].value);
    return Number.isFinite(n) ? n : fallback;
  }

  async function getSettingBool(client, key, fallback = false) {
    const r = await client.query(
      `SELECT value FROM nx_settings WHERE key = $1`,
      [key]
    );
    if (!r.rows.length) return fallback;
    const s = String(r.rows[0].value).toLowerCase();
    return s === 'true' || s === '1';
  }


  async function getMembershipLevel(client, userId) {
    const result = await client.query(
      `SELECT m.*
       FROM nx_user_memberships um
       JOIN nx_membership_levels m ON m.level = um.level
       WHERE um.user_id = $1
       LIMIT 1`,
      [userId]
    );

    if (result.rows.length) return result.rows[0];

    const fallback = await client.query(
      `SELECT * FROM nx_membership_levels WHERE level = 1 LIMIT 1`
    );

    return fallback.rows[0] || {
      level: 1,
      name: "LV1",
      direct_percent: 0,
      indirect_percent: 0,
      third_percent: 0,
      piggy_accrual_percent: 0,
      piggy_release_percent: 0,
      required_direct: 0,
      required_volume: 0
    };
  }

  async function ensureUserRows(client, userId) {
    await client.query(
      `INSERT INTO nx_user_memberships (user_id, level) VALUES ($1, 1)
       ON CONFLICT (user_id) DO NOTHING`,
      [userId]
    );

    await client.query(
      `INSERT INTO nx_piggy_bank (user_id) VALUES ($1)
       ON CONFLICT (user_id) DO NOTHING`,
      [userId]
    );
  }

  /* ==========================================================
     REFERRAL TREE
     ========================================================== */

  async function ensureTreeRow(client, userId) {
    await client.query(
      `INSERT INTO nx_referral_tree (user_id, referrer_id, generation_depth)
       SELECT u.id, u.referred_by, 1
       FROM nx_users u
       WHERE u.id = $1 AND u.referred_by IS NOT NULL
       ON CONFLICT (user_id) DO NOTHING`,
      [userId]
    );
  }

  async function getUplines(client, userId, maxGeneration = 3) {
    await ensureTreeRow(client, userId);

    const uplines = [];
    const seen = new Set([Number(userId)]);
    let current = userId;

    for (let generation = 1; generation <= maxGeneration; generation++) {
      const row = await client.query(
        `SELECT referrer_id FROM nx_referral_tree WHERE user_id = $1 LIMIT 1`,
        [current]
      );

      if (!row.rows.length || !row.rows[0].referrer_id) break;

      const referrerId = Number(row.rows[0].referrer_id);
      if (seen.has(referrerId)) break;
      seen.add(referrerId);

      uplines.push({ generation, userId: referrerId });
      current = referrerId;
    }

    return uplines;
  }

  /* ==========================================================
     PIGGY BANK
     ========================================================== */

  async function accruePiggyBank(client, userId, amount, reference, description) {
    const value = Number(Number(amount).toFixed(2));
    if (!Number.isFinite(value) || value <= 0) return;

    await ensureUserRows(client, userId);

    await client.query(
      `UPDATE nx_piggy_bank
       SET locked_balance = locked_balance + $2,
           total_accrued  = total_accrued + $2,
           updated_at     = NOW()
       WHERE user_id = $1`,
      [userId, value]
    );

    await client.query(
      `INSERT INTO nx_piggy_bank_ledger
         (user_id, entry_type, amount, reference, description)
       VALUES ($1, 'accrual', $2, $3, $4)`,
      [userId, value, reference, description]
    );
  }
  /* ==========================================================
     CATEGORY 1 — MEMBERSHIP AUTO-UPGRADE
     ========================================================== */

  async function getTeamStats(client, userId) {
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
          AND d.status = 'approved'`,
      [userId]
    );

    return {
      direct: Number(direct.rows[0]?.total || 0),
      volume: Number(volume.rows[0]?.total || 0)
    };
  }
  /* ==========================================================
     CATEGORY 1 — UPGRADE GIFTS
     ========================================================== */

  async function grantUpgradeGift(client, userId, level) {
    const enabled = await getSettingBool(client, 'upgrade_gifts_enabled', false);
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

    await creditWallet(client, userId, coins, `upgrade_gift_LV${level}`);

    return { coins, label: r.rows[0].gift_label || null };
  }

  async function evaluateMembershipUpgrade(client, userId) {
    await ensureUserRows(client, userId);

    const current = await getMembershipLevel(client, userId);
    const currentLevel = Number(current.level || 1);

    const stats = await getTeamStats(client, userId);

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
      return { upgraded: false, level: currentLevel, stats };
    }

    await client.query(
      `UPDATE nx_user_memberships
          SET level = $2,
              upgraded_at = NOW(),
              updated_at = NOW()
        WHERE user_id = $1`,
      [userId, target]
    );

    const upgraded = await getMembershipLevel(client, userId);

    const released = await releasePiggyBank(
      client,
      userId,
      Number(upgraded.piggy_release_percent || 0),
      `membership_upgrade_LV${target}`
    );

    const gift = await grantUpgradeGift(client, userId, target);

    return {
      upgraded: true,
      from: currentLevel,
      to: target,
      released,
      gift,
      stats
    };
  }

  async function releasePiggyBank(client, userId, percent, reason) {
    const row = await client.query(
      `SELECT * FROM nx_piggy_bank WHERE user_id = $1 FOR UPDATE`,
      [userId]
    );

    if (!row.rows.length) return 0;

    const locked = Number(row.rows[0].locked_balance || 0);
    const rate = Number(percent || 0);
    if (locked <= 0 || rate <= 0) return 0;

    const release = Number((locked * Math.min(rate, 100) / 100).toFixed(2));
    if (release <= 0) return 0;

    await client.query(
      `UPDATE nx_piggy_bank
       SET locked_balance   = locked_balance - $2,
           unlocked_balance = unlocked_balance + $2,
           total_released   = total_released + $2,
           updated_at       = NOW()
       WHERE user_id = $1`,
      [userId, release]
    );

    await client.query(
      `INSERT INTO nx_wallets (user_id) VALUES ($1)
       ON CONFLICT (user_id) DO NOTHING`,
      [userId]
    );

    await client.query(
      `UPDATE nx_wallets
       SET balance = balance + $2, updated_at = NOW()
       WHERE user_id = $1`,
      [userId, release]
    );

    await client.query(
      `INSERT INTO nx_piggy_bank_ledger
         (user_id, entry_type, amount, reference, description)
       VALUES ($1, 'release', $2, $3, $4)`,
      [userId, release, reason || "membership_upgrade", "Piggy bank released"]
    );

    await addLedger(
      client,
      userId,
      "piggy_release",
      release,
      "in",
      reason || "membership_upgrade",
      "Piggy bank released to available balance"
    );

    return release;
  }

     /* ==========================================================
     MEMBERSHIP AUTO-UPGRADE
     ========================================================== */

  async function getTeamStats(client, userId) {
    const direct = await client.query(
      `SELECT COUNT(*)::int AS total
       FROM nx_referral_tree
       WHERE referrer_id = $1`,
      [userId]
    );

    const volume = await client.query(
      `SELECT COALESCE(SUM(o.amount), 0) AS total
       FROM nx_orders o
       JOIN nx_referral_tree t ON t.user_id = o.buyer_id
       WHERE t.referrer_id = $1
         AND o.status = 'completed'`,
      [userId]
    );

    return {
      direct: Number((direct.rows[0] && direct.rows[0].total) || 0),
      volume: Number((volume.rows[0] && volume.rows[0].total) || 0)
    };
  }

  async function evaluateMembershipUpgrade(client, userId) {
    await ensureUserRows(client, userId);

    const current = await getMembershipLevel(client, userId);
    const currentLevel = Number(current.level || 1);

    const stats = await getTeamStats(client, userId);

    const levels = await client.query(
      `SELECT * FROM nx_membership_levels ORDER BY level ASC`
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
      `UPDATE nx_user_memberships
       SET level = $2, upgraded_at = NOW(), updated_at = NOW()
       WHERE user_id = $1`,
      [userId, target]
    );

    const upgraded = await getMembershipLevel(client, userId);

    const released = await releasePiggyBank(
      client,
      userId,
      Number(upgraded.piggy_release_percent || 0),
      `membership_upgrade_LV${target}`
    );

    return {
      upgraded: true,
      from: currentLevel,
      to: target,
      released: released,
      stats: stats
    };
  }

  /* ==========================================================
     CATEGORY 1 — WITHDRAWAL RULES
     ========================================================== */

  async function validateWithdrawal(client, userId, amount) {
    const amt = Number(amount);

    if (!Number.isFinite(amt) || amt <= 0) {
      return { ok: false, error: 'Amount sahi nahi hai' };
    }

    const minWithdrawal = await getSettingNumber(client, 'minimum_withdrawal', 30);
    if (amt < minWithdrawal) {
      return { ok: false, error: `Minimum withdrawal ${minWithdrawal} USDT hai` };
    }

    const membership = await getMembershipLevel(client, userId);
    const level = Number(membership.level || 1);
    const limit = Number(membership.withdrawal_limit || 500);

    if (amt > limit) {
      return {
        ok: false,
        error: `LV${level} ka single withdrawal limit ${limit} USDT hai. Amount kam karo ya membership upgrade karo.`
      };
    }

    const guard = await getSettingBool(client, 'one_pending_withdrawal', true);
    if (guard) {
      const pending = await client.query(
        `SELECT COUNT(*)::int AS total
           FROM nx_withdrawals
          WHERE user_id = $1 AND status = 'pending'`,
        [userId]
      );
      if (Number(pending.rows[0]?.total || 0) > 0) {
        return {
          ok: false,
          error: 'Aapka ek withdrawal already pending hai. Uske process hone ka intezaar karo.'
        };
      }
    }

    const feePercent = await getSettingNumber(client, 'withdrawal_fee_percent', 3);
    const fee = Math.round(amt * feePercent) / 100;
    const net = Math.round((amt - fee) * 100) / 100;

    const processingHours = await getSettingNumber(client, 'withdrawal_processing_hours', 24);

    return {
      ok: true,
      amount: amt,
      feePercent,
      fee,
      net,
      level,
      limit,
      processingHours
    };
  }
  /* ==========================================================
     CATEGORY 1 — DEPOSIT BONUS
     ========================================================== */

  async function calculateDepositBonus(client, userId, amount) {
    const enabled = await getSettingBool(client, 'deposit_bonus_enabled', false);
    if (!enabled) return 0;

    const membership = await getMembershipLevel(client, userId);
    const level = Number(membership.level || 1);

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
  /* ==========================================================
     CATEGORY 1 — REFERRAL CASH BONUS (first deposit)
     ========================================================== */

  async function grantReferralBonus(client, referredUserId, depositId, amount) {
    const enabled = await getSettingBool(client, 'referral_bonus_enabled', false);
    if (!enabled) return null;

    const tree = await client.query(
      `SELECT referrer_id FROM nx_referral_tree WHERE user_id = $1 LIMIT 1`,
      [referredUserId]
    );
    if (!tree.rows.length) return null;

    const referrerId = tree.rows[0].referrer_id;
    if (!referrerId || referrerId === referredUserId) return null;

    const approved = await client.query(
      `SELECT COUNT(*)::int AS total
         FROM nx_deposits
        WHERE user_id = $1 AND status = 'approved'`,
      [referredUserId]
    );
    if (Number(approved.rows[0]?.total || 0) > 1) return null;

    const coins = await getSettingNumber(client, 'referral_bonus_coins', 0);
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

    return { referrerId, coins, bonusId: ins.rows[0].id };
  }

  /* ==========================================================
     TREASURY
     ========================================================== */

  async function treasuryRemaining(client) {
    const held = await client.query(
      `SELECT COALESCE(SUM(balance + locked_balance), 0) AS user_coins FROM nx_wallets`
    );

    const userCoins = Number(held.rows[0].user_coins);
    return Number((TOTAL_COIN_SUPPLY - userCoins).toFixed(2));
  }
  /* ==========================================================
     COMMISSION ENGINE
     ========================================================== */

  async function creditReferralCommissions(client, order) {
    const enabled =
      (await getSetting("referrals_enabled", "false", client)) === "true";
    if (!enabled) return [];

    const maxGeneration =
      Number(await getSetting("referral_max_generation", "3", client)) || 3;

    const fee = Number(order.platform_fee || 0);
    const price = Number(order.amount || 0);
    if (fee <= 0) return [];

    const uplines = await getUplines(client, order.buyer_id, maxGeneration);
    if (!uplines.length) return [];

    const created = [];

    for (const upline of uplines) {
      await ensureUserRows(client, upline.userId);

      const membership = await getMembershipLevel(client, upline.userId);

      let percent = 0;
      if (upline.generation === 1) percent = Number(membership.direct_percent || 0);
      else if (upline.generation === 2) percent = Number(membership.indirect_percent || 0);
      else if (upline.generation === 3) percent = Number(membership.third_percent || 0);

      if (percent > 0) {
        const amount = Number((fee * percent / 100).toFixed(2));

        if (amount > 0) {
          const inserted = await client.query(
            `INSERT INTO nx_referral_commissions
               (order_id, earner_id, buyer_id, generation, percent, amount, status)
             VALUES ($1, $2, $3, $4, $5, $6, 'pending')
             RETURNING *`,
            [order.id, upline.userId, order.buyer_id, upline.generation, percent, amount]
          );

          created.push(inserted.rows[0]);
        }
      }

      const piggyPercent = Number(membership.piggy_accrual_percent || 0);

      if (piggyPercent > 0 && price > 0) {
        const piggyAmount = Number((price * piggyPercent / 100).toFixed(2));

        await accruePiggyBank(
          client,
          upline.userId,
          piggyAmount,
          String(order.id),
          `Piggy accrual from order #${order.id}`
        );
      }
    }

    return created;
  }

  async function reconcileCommissions(client, limit = 100) {
    const orders = await client.query(
      `SELECT o.*
       FROM nx_orders o
       WHERE o.status = 'completed'
         AND NOT EXISTS (
           SELECT 1 FROM nx_referral_commissions c WHERE c.order_id = o.id
         )
       ORDER BY o.id ASC
       LIMIT $1`,
      [limit]
    );

    for (const order of orders.rows) {
      await creditReferralCommissions(client, order);
    }

    return orders.rows.length;
  }
  /* ==========================================================
     USER ROUTES — REFERRALS
     ========================================================== */

  app.get(
    "/api/referrals",
    authenticateToken,
    asyncHandler(async (req, res) => {
      const userId = req.user.id;

      try {
        await withTransaction(async client => {
          await ensureUserRows(client, userId);
          await reconcileCommissions(client, 50);
                     await evaluateMembershipUpgrade(client, userId);
        });
      } catch (error) {
        console.warn("Commission reconcile skipped:", error.message);
      }

      const counts = await pool.query(
        `WITH a AS (
           SELECT user_id FROM nx_referral_tree WHERE referrer_id = $1
         ), b AS (
           SELECT t.user_id FROM nx_referral_tree t JOIN a ON a.user_id = t.referrer_id
         ), c AS (
           SELECT t.user_id FROM nx_referral_tree t JOIN b ON b.user_id = t.referrer_id
         )
         SELECT
           (SELECT COUNT(*) FROM a) AS a_count,
           (SELECT COUNT(*) FROM b) AS b_count,
           (SELECT COUNT(*) FROM c) AS c_count`,
        [userId]
      );

      const earnings = await pool.query(
        `SELECT
           COALESCE(SUM(amount) FILTER (WHERE status = 'pending'), 0) AS pending,
           COALESCE(SUM(amount) FILTER (WHERE status = 'approved'), 0) AS approved,
           COALESCE(SUM(amount) FILTER (WHERE status = 'paid'), 0) AS paid,
           COUNT(*) AS total_count
         FROM nx_referral_commissions WHERE earner_id = $1`,
        [userId]
      );

      const membership = await getMembershipLevel(pool, userId);

      const piggy = await pool.query(
        `SELECT * FROM nx_piggy_bank WHERE user_id = $1`,
        [userId]
      );

      const frontendUrl = String(await getSetting("frontend_url", "")).replace(/\/+$/, "");
      const code = encodeURIComponent(req.user.referral_code);
      const rewardsEnabled = (await getSetting("referrals_enabled", "false")) === "true";

      res.json({
        success: true,
        referral_code: req.user.referral_code,
        referral_link: frontendUrl
          ? `${frontendUrl}/#register?ref=${code}`
          : `/#register?ref=${code}`,
        total_referrals:
          Number(counts.rows[0].a_count) +
          Number(counts.rows[0].b_count) +
          Number(counts.rows[0].c_count),
        generation_a: Number(counts.rows[0].a_count),
        generation_b: Number(counts.rows[0].b_count),
        generation_c: Number(counts.rows[0].c_count),
        rewards_enabled: rewardsEnabled,
        commission_pending: Number(earnings.rows[0].pending),
        commission_approved: Number(earnings.rows[0].approved),
        commission_paid: Number(earnings.rows[0].paid),
        commission_count: Number(earnings.rows[0].total_count),
        membership: {
          level: Number(membership.level),
          name: membership.name,
          direct_percent: Number(membership.direct_percent),
          indirect_percent: Number(membership.indirect_percent),
          third_percent: Number(membership.third_percent),
          piggy_accrual_percent: Number(membership.piggy_accrual_percent),
          piggy_release_percent: Number(membership.piggy_release_percent)
        },
        piggy_bank: piggy.rows.length
          ? {
              locked_balance: Number(piggy.rows[0].locked_balance),
              unlocked_balance: Number(piggy.rows[0].unlocked_balance),
              total_accrued: Number(piggy.rows[0].total_accrued),
              total_released: Number(piggy.rows[0].total_released)
            }
          : { locked_balance: 0, unlocked_balance: 0, total_accrued: 0, total_released: 0 }
      });
    })
  );

  app.get(
    "/api/referrals/tree",
    authenticateToken,
    asyncHandler(async (req, res) => {
      const result = await pool.query(
        `WITH a AS (
           SELECT user_id FROM nx_referral_tree WHERE referrer_id = $1
         ), b AS (
           SELECT t.user_id FROM nx_referral_tree t JOIN a ON a.user_id = t.referrer_id
         ), c AS (
           SELECT t.user_id FROM nx_referral_tree t JOIN b ON b.user_id = t.referrer_id
         )
         SELECT t.user_id, t.referrer_id, u.name, u.email, u.status, u.created_at,
                CASE
                  WHEN t.referrer_id = $1 THEN 1
                  WHEN t.referrer_id IN (SELECT user_id FROM a) THEN 2
                  WHEN t.referrer_id IN (SELECT user_id FROM b) THEN 3
                  ELSE 0
                END AS generation
         FROM nx_referral_tree t
         JOIN nx_users u ON u.id = t.user_id
         WHERE t.user_id IN (
           SELECT user_id FROM a UNION SELECT user_id FROM b UNION SELECT user_id FROM c
         )
         ORDER BY generation ASC, u.created_at DESC`,
        [req.user.id]
      );

      res.json({ success: true, tree: result.rows });
    })
  );

  app.get(
    "/api/referrals/earnings",
    authenticateToken,
    asyncHandler(async (req, res) => {
      const { limit, offset, page } = pagination(req, 100, 500);

      const result = await pool.query(
        `SELECT c.*, o.amount AS order_amount, n.title AS nft_title
         FROM nx_referral_commissions c
         LEFT JOIN nx_orders o ON o.id = c.order_id
         LEFT JOIN nx_nfts n ON n.id = o.nft_id
         WHERE c.earner_id = $1
         ORDER BY c.created_at DESC
         LIMIT $2 OFFSET $3`,
        [req.user.id, limit, offset]
      );

      res.json({ success: true, page, commissions: result.rows });
    })
  );

  app.get(
    "/api/membership",
    authenticateToken,
    asyncHandler(async (req, res) => {
      await ensureUserRows(pool, req.user.id);
             try {
        await withTransaction(async client => {
          await evaluateMembershipUpgrade(client, req.user.id);
        });
      } catch (error) {
        console.warn("Upgrade check skipped:", error.message);
      }


      const current = await getMembershipLevel(pool, req.user.id);

      const levels = await pool.query(
        `SELECT * FROM nx_membership_levels ORDER BY level ASC`
      );

      const directCount = await pool.query(
        `SELECT COUNT(*) AS total FROM nx_referral_tree WHERE referrer_id = $1`,
        [req.user.id]
      );

      const volume = await pool.query(
        `SELECT COALESCE(SUM(o.amount), 0) AS total
         FROM nx_orders o
         JOIN nx_referral_tree t ON t.user_id = o.buyer_id
         WHERE t.referrer_id = $1`,
        [req.user.id]
      );

      const nextLevel = levels.rows.find(
        item => Number(item.level) === Number(current.level) + 1
      );

      res.json({
        success: true,
        current: {
          level: Number(current.level),
          name: current.name,
          direct_percent: Number(current.direct_percent),
          indirect_percent: Number(current.indirect_percent),
          third_percent: Number(current.third_percent),
          piggy_accrual_percent: Number(current.piggy_accrual_percent),
          piggy_release_percent: Number(current.piggy_release_percent)
        },
        next: nextLevel
          ? {
              level: Number(nextLevel.level),
              name: nextLevel.name,
              required_direct: Number(nextLevel.required_direct),
              required_volume: Number(nextLevel.required_volume)
            }
          : null,
        progress: {
          direct_referrals: Number(directCount.rows[0].total),
          team_volume: Number(volume.rows[0].total)
        },
        levels: levels.rows
      });
    })
  );

  app.get(
    "/api/piggy-bank",
    authenticateToken,
    asyncHandler(async (req, res) => {
      await ensureUserRows(pool, req.user.id);

      const bank = await pool.query(
        `SELECT * FROM nx_piggy_bank WHERE user_id = $1`,
        [req.user.id]
      );

      const history = await pool.query(
        `SELECT * FROM nx_piggy_bank_ledger
         WHERE user_id = $1
         ORDER BY created_at DESC
         LIMIT 100`,
        [req.user.id]
      );

      res.json({
        success: true,
        piggy_bank: bank.rows.length
          ? {
              locked_balance: Number(bank.rows[0].locked_balance),
              unlocked_balance: Number(bank.rows[0].unlocked_balance),
              total_accrued: Number(bank.rows[0].total_accrued),
              total_released: Number(bank.rows[0].total_released)
            }
          : { locked_balance: 0, unlocked_balance: 0, total_accrued: 0, total_released: 0 },
        history: history.rows
      });
    })
  );

  /* ==========================================================
     PUBLIC — BANNERS + DAILY STATS
     ========================================================== */

  app.get(
    "/api/banners",
    asyncHandler(async (req, res) => {
      const result = await pool.query(
        `SELECT id, title, body, image_url, link_url, kind, priority, starts_at, ends_at
         FROM nx_banners
         WHERE active = TRUE
           AND (starts_at IS NULL OR starts_at <= NOW())
           AND (ends_at IS NULL OR ends_at >= NOW())
         ORDER BY priority DESC, created_at DESC
         LIMIT 20`
      );

      res.json({ success: true, banners: result.rows });
    })
  );

  app.get(
    "/api/stats/daily",
    asyncHandler(async (req, res) => {
      const result = await pool.query(
        `SELECT
           (SELECT COALESCE(SUM(coin_amount), 0) FROM nx_deposits
             WHERE status = 'approved' AND created_at::date = CURRENT_DATE - 1) AS total_deposits,
           (SELECT COUNT(*) FROM nx_deposits
             WHERE status = 'approved' AND created_at::date = CURRENT_DATE - 1) AS deposit_count,
           (SELECT COALESCE(SUM(amount_coins), 0) FROM nx_withdrawals
             WHERE status = 'paid' AND created_at::date = CURRENT_DATE - 1) AS total_withdrawals,
           (SELECT COUNT(*) FROM nx_withdrawals
             WHERE status = 'paid' AND created_at::date = CURRENT_DATE - 1) AS withdrawal_count,
           (SELECT COUNT(*) FROM nx_users
             WHERE created_at::date = CURRENT_DATE - 1) AS new_users,
           (SELECT COUNT(*) FROM nx_users) AS total_users,
           (SELECT COALESCE(SUM(amount), 0) FROM nx_orders
             WHERE created_at::date = CURRENT_DATE - 1) AS order_volume,
           (SELECT COUNT(*) FROM nx_orders
             WHERE created_at::date = CURRENT_DATE - 1) AS order_count`
      );

      res.json({ success: true, stats: result.rows[0] });
    })
  );
  /* ==========================================================
     ADMIN — TREASURY
     ========================================================== */

  app.post(
    "/api/admin/treasury/transfer",
    authenticateToken,
    requireAdmin,
    asyncHandler(async (req, res) => {
      const userId = Number(req.body.user_id);
      const amount = positiveAmount(req.body.amount);
      const reason = cleanText(req.body.reason, 120) || "admin_transfer";
      const note = cleanText(req.body.note, 500);

      if (!Number.isSafeInteger(userId) || userId <= 0) {
        return res.status(400).json({ success: false, message: "Invalid user ID." });
      }

      if (!amount) {
        return res.status(400).json({ success: false, message: "Invalid amount." });
      }

      const result = await withTransaction(async client => {
        const user = await client.query(
          `SELECT id, name, email FROM nx_users WHERE id = $1`,
          [userId]
        );

        if (!user.rows.length) {
          const error = new Error("User not found.");
          error.status = 404;
          throw error;
        }

        const remaining = await treasuryRemaining(client);

        if (amount > remaining) {
          const error = new Error(
            `Insufficient treasury reserve. Available: ${remaining} coins.`
          );
          error.status = 400;
          throw error;
        }

        await client.query(
          `INSERT INTO nx_wallets (user_id) VALUES ($1)
           ON CONFLICT (user_id) DO NOTHING`,
          [userId]
        );

        const wallet = await client.query(
          `UPDATE nx_wallets
           SET balance = balance + $2, updated_at = NOW()
           WHERE user_id = $1
           RETURNING *`,
          [userId, amount]
        );

        await addLedger(
          client,
          userId,
          "admin_transfer",
          amount,
          "in",
          reason,
          note || "Admin coin transfer"
        );

        await client.query(
          `INSERT INTO nx_treasury_transfers
             (admin_id, user_id, amount, reason, note, balance_after)
           VALUES ($1, $2, $3, $4, $5, $6)`,
          [req.user.id, userId, amount, reason, note, Number(wallet.rows[0].balance)]
        );

        return { user: user.rows[0], balance: Number(wallet.rows[0].balance) };
      });

      res.json({
        success: true,
        message: `${amount} coins transferred to ${result.user.name || result.user.email}.`,
        balance: result.balance
      });
    })
  );

  app.get(
    "/api/admin/treasury/transfers",
    authenticateToken,
    requireAdmin,
    asyncHandler(async (req, res) => {
      const { limit, offset, page } = pagination(req, 100, 500);

      const result = await pool.query(
        `SELECT t.*, u.name AS user_name, u.email AS user_email
         FROM nx_treasury_transfers t
         LEFT JOIN nx_users u ON u.id = t.user_id
         ORDER BY t.created_at DESC
         LIMIT $1 OFFSET $2`,
        [limit, offset]
      );

      res.json({ success: true, page, transfers: result.rows });
    })
  );

  /* ==========================================================
     ADMIN — REFERRAL APPROVALS
     ========================================================== */

  app.get(
    "/api/admin/referrals/pending",
    authenticateToken,
    requireAdmin,
    asyncHandler(async (req, res) => {
      try {
        await withTransaction(async client => {
          await reconcileCommissions(client, 100);
        });
      } catch (error) {
        console.warn("Reconcile skipped:", error.message);
      }

      const result = await pool.query(
        `SELECT c.*,
                u.name AS earner_name, u.email AS earner_email,
                o.amount AS order_amount
         FROM nx_referral_commissions c
         LEFT JOIN nx_users u ON u.id = c.earner_id
         LEFT JOIN nx_orders o ON o.id = c.order_id
         WHERE c.status = 'pending'
         ORDER BY c.created_at ASC
         LIMIT 200`
      );

      res.json({ success: true, pending: result.rows });
    })
  );

  app.patch(
    "/api/admin/referrals/:id/approve",
    authenticateToken,
    requireAdmin,
    asyncHandler(async (req, res) => {
      const id = Number(req.params.id);

      if (!Number.isSafeInteger(id) || id <= 0) {
        return res.status(400).json({ success: false, message: "Invalid commission ID." });
      }

      await withTransaction(async client => {
        const row = await client.query(
          `SELECT * FROM nx_referral_commissions WHERE id = $1 FOR UPDATE`,
          [id]
        );

        if (!row.rows.length) {
          const error = new Error("Commission not found.");
          error.status = 404;
          throw error;
        }

        const commission = row.rows[0];

        if (commission.status !== "pending") {
          const error = new Error(`Commission is already ${commission.status}.`);
          error.status = 400;
          throw error;
        }

        const amount = Number(commission.amount);

        await client.query(
          `INSERT INTO nx_wallets (user_id) VALUES ($1)
           ON CONFLICT (user_id) DO NOTHING`,
          [commission.earner_id]
        );

        await client.query(
          `UPDATE nx_wallets
           SET balance = balance + $2,
               total_earning = total_earning + $2,
               updated_at = NOW()
           WHERE user_id = $1`,
          [commission.earner_id, amount]
        );

        await addLedger(
          client,
          commission.earner_id,
          "referral_commission",
          amount,
          "in",
          String(commission.order_id),
          `Referral commission (Generation ${commission.generation})`
        );

        await client.query(
          `UPDATE nx_referral_commissions
           SET status = 'paid',
               approved_by = $2,
               approved_at = NOW(),
               paid_at = NOW()
           WHERE id = $1`,
          [id, req.user.id]
        );
      });

      res.json({ success: true, message: "Commission approved and credited to wallet." });
    })
  );

  app.patch(
    "/api/admin/referrals/:id/reject",
    authenticateToken,
    requireAdmin,
    asyncHandler(async (req, res) => {
      const id = Number(req.params.id);
      const note = cleanText(req.body.note, 500);

      if (!Number.isSafeInteger(id) || id <= 0) {
        return res.status(400).json({ success: false, message: "Invalid commission ID." });
      }

      const result = await pool.query(
        `UPDATE nx_referral_commissions
         SET status = 'rejected', approved_by = $2, approved_at = NOW(), note = $3
         WHERE id = $1 AND status = 'pending'
         RETURNING *`,
        [id, req.user.id, note]
      );

      if (!result.rows.length) {
        return res.status(400).json({
          success: false,
          message: "Commission not found or already processed."
        });
      }

      res.json({ success: true, message: "Commission rejected." });
    })
  );
  app.post(
    "/api/admin/membership/evaluate",
    authenticateToken,
    requireAdmin,
    asyncHandler(async (req, res) => {
      const userId = Number(req.body.user_id);

      if (Number.isSafeInteger(userId) && userId > 0) {
        const result = await withTransaction(async client => {
          return evaluateMembershipUpgrade(client, userId);
        });

        return res.json({ success: true, result: result });
      }

      const users = await pool.query(`SELECT id FROM nx_users ORDER BY id ASC`);

      let upgraded = 0;

      for (const row of users.rows) {
        try {
          const result = await withTransaction(async client => {
            return evaluateMembershipUpgrade(client, row.id);
          });
          if (result.upgraded) upgraded += 1;
        } catch (error) {
          console.warn(`Upgrade failed for user ${row.id}:`, error.message);
        }
      }

      res.json({
        success: true,
        checked: users.rows.length,
        upgraded: upgraded
      });
    })
  );
  /* ==========================================================
     WITHDRAWALS
     ========================================================== */

  const WITHDRAW_MIN = 500;

  app.post(
    "/api/withdrawals",
    authenticateToken,
    asyncHandler(async (req, res) => {
      const amount = Number(req.body.amount);
      const method = String(req.body.method || "easypaisa").slice(0, 30);
      const accountName = String(req.body.account_name || "").slice(0, 120);
      const accountNumber = String(req.body.account_number || "").slice(0, 60);

      if (!Number.isFinite(amount) || amount <= 0) {
        return res.status(400).json({ success: false, message: "Invalid amount." });
      }

      if (amount < WITHDRAW_MIN) {
        return res.status(400).json({
          success: false,
          message: `Minimum withdrawal is ${WITHDRAW_MIN}.`
        });
      }

      if (!accountName || !accountNumber) {
        return res.status(400).json({
          success: false,
          message: "Account name and number are required."
        });
      }

      const result = await withTransaction(async client => {
        const wallet = await client.query(
          `SELECT balance FROM nx_wallets WHERE user_id = $1 FOR UPDATE`,
          [req.user.id]
        );

        const balance = Number((wallet.rows[0] && wallet.rows[0].balance) || 0);

        if (balance < amount) {
          throw new Error("Insufficient balance.");
        }

        await client.query(
          `UPDATE nx_wallets SET balance = balance - $2 WHERE user_id = $1`,
          [req.user.id, amount]
        );

        const created = await client.query(
          `INSERT INTO nx_withdrawals
             (user_id, amount, method, account_name, account_number, status)
           VALUES ($1, $2, $3, $4, $5, 'pending')
           RETURNING *`,
          [req.user.id, amount, method, accountName, accountNumber]
        );

        await client.query(
          `INSERT INTO nx_transactions (user_id, type, amount, status, note)
           VALUES ($1, 'withdrawal', $2, 'pending', $3)`,
          [req.user.id, amount, `Withdrawal request #${created.rows[0].id}`]
        );

        return created.rows[0];
      });

      res.json({ success: true, withdrawal: result });
    })
  );

  app.get(
    "/api/withdrawals",
    authenticateToken,
    asyncHandler(async (req, res) => {
      const rows = await pool.query(
        `SELECT * FROM nx_withdrawals
         WHERE user_id = $1
         ORDER BY created_at DESC
         LIMIT 50`,
        [req.user.id]
      );

      res.json({ success: true, withdrawals: rows.rows });
    })
  );

  app.get(
    "/api/admin/withdrawals",
    authenticateToken,
    requireAdmin,
    asyncHandler(async (req, res) => {
      const status = String(req.query.status || "pending");

      const rows = await pool.query(
        `SELECT w.*, u.email, u.name
         FROM nx_withdrawals w
         JOIN nx_users u ON u.id = w.user_id
         WHERE ($1 = 'all' OR w.status = $1)
         ORDER BY w.created_at DESC
         LIMIT 200`,
        [status]
      );

      res.json({ success: true, withdrawals: rows.rows });
    })
  );

  app.patch(
    "/api/admin/withdrawals/:id",
    authenticateToken,
    requireAdmin,
    asyncHandler(async (req, res) => {
      const id = Number(req.params.id);
      const action = String(req.body.action || "");
      const note = String(req.body.note || "").slice(0, 300);

      if (!Number.isSafeInteger(id) || id <= 0) {
        return res.status(400).json({ success: false, message: "Invalid id." });
      }

      if (action !== "approve" && action !== "reject") {
        return res.status(400).json({ success: false, message: "Invalid action." });
      }

      const result = await withTransaction(async client => {
        const found = await client.query(
          `SELECT * FROM nx_withdrawals WHERE id = $1 FOR UPDATE`,
          [id]
        );

        const row = found.rows[0];

        if (!row) throw new Error("Withdrawal not found.");
        if (row.status !== "pending") throw new Error("Already processed.");

        const amount = Number(row.amount);

        if (action === "approve") {
          await client.query(
            `UPDATE nx_withdrawals
             SET status = 'approved', admin_note = $2,
                 reviewed_by = $3, reviewed_at = NOW()
             WHERE id = $1`,
            [id, note, req.user.id]
          );

          await client.query(
            `UPDATE nx_transactions
             SET status = 'completed'
             WHERE user_id = $1 AND type = 'withdrawal'
               AND note = $2 AND status = 'pending'`,
            [row.user_id, `Withdrawal request #${id}`]
          );
        } else {
          await client.query(
            `UPDATE nx_wallets SET balance = balance + $2 WHERE user_id = $1`,
            [row.user_id, amount]
          );

          await client.query(
            `UPDATE nx_withdrawals
             SET status = 'rejected', admin_note = $2,
                 reviewed_by = $3, reviewed_at = NOW()
             WHERE id = $1`,
            [id, note, req.user.id]
          );

          await client.query(
            `UPDATE nx_transactions
             SET status = 'failed'
             WHERE user_id = $1 AND type = 'withdrawal'
               AND note = $2 AND status = 'pending'`,
            [row.user_id, `Withdrawal request #${id}`]
          );
        }

        return { id: id, status: action === "approve" ? "approved" : "rejected" };
      });

      res.json({ success: true, result: result });
    })
  );

  /* ==========================================================
     ADMIN — MEMBERSHIP LEVELS
     ========================================================== */

  app.get(
    "/api/admin/membership-levels",
    authenticateToken,
    requireAdmin,
    asyncHandler(async (req, res) => {
      const result = await pool.query(
        `SELECT * FROM nx_membership_levels ORDER BY level ASC`
      );

      res.json({ success: true, levels: result.rows });
    })
  );

  app.patch(
    "/api/admin/membership-levels/:level",
    authenticateToken,
    requireAdmin,
    asyncHandler(async (req, res) => {
      const level = Number(req.params.level);

      if (!Number.isSafeInteger(level) || level < 1 || level > 6) {
        return res.status(400).json({ success: false, message: "Invalid level." });
      }

      const fields = [];
      const values = [];
      let index = 1;

      const numericFields = [
        "direct_percent",
        "indirect_percent",
        "third_percent",
        "piggy_accrual_percent",
        "piggy_release_percent",
        "required_direct",
        "required_volume"
      ];

      for (const key of numericFields) {
        if (req.body[key] !== undefined) {
          const value = Number(req.body[key]);

          if (!Number.isFinite(value) || value < 0) {
            return res.status(400).json({
              success: false,
              message: `Invalid value for ${key}.`
            });
          }

          fields.push(`${key} = $${index}`);
          values.push(value);
          index += 1;
        }
      }

      if (!fields.length) {
        return res.status(400).json({ success: false, message: "Nothing to update." });
      }

      values.push(level);

      const result = await pool.query(
        `UPDATE nx_membership_levels
         SET ${fields.join(", ")}
         WHERE level = $${index}
         RETURNING *`,
        values
      );

      if (!result.rows.length) {
        return res.status(404).json({ success: false, message: "Level not found." });
      }

      res.json({
        success: true,
        message: "Membership level updated.",
        level: result.rows[0]
      });
    })
  );

  /* ==========================================================
     ADMIN — BANNERS
     ========================================================== */

  app.get(
    "/api/admin/banners",
    authenticateToken,
    requireAdmin,
    asyncHandler(async (req, res) => {
      const result = await pool.query(
        `SELECT * FROM nx_banners ORDER BY priority DESC, created_at DESC LIMIT 200`
      );

      res.json({ success: true, banners: result.rows });
    })
  );

  app.post(
    "/api/admin/banners",
    authenticateToken,
    requireAdmin,
    asyncHandler(async (req, res) => {
      const title = cleanText(req.body.title, 180);

      if (!title) {
        return res.status(400).json({ success: false, message: "Banner title is required." });
      }

      const result = await pool.query(
        `INSERT INTO nx_banners
           (title, body, image_url, link_url, kind, active, priority, starts_at, ends_at, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
         RETURNING *`,
        [
          title,
          cleanText(req.body.body, 2000),
          cleanText(req.body.image_url, 1000),
          cleanText(req.body.link_url, 1000),
          cleanText(req.body.kind, 30) || "promotion",
          req.body.active === false ? false : true,
          Number(req.body.priority) || 0,
          req.body.starts_at || null,
          req.body.ends_at || null,
          req.user.id
        ]
      );

      res.json({ success: true, message: "Banner created.", banner: result.rows[0] });
    })
  );

  app.patch(
    "/api/admin/banners/:id",
    authenticateToken,
    requireAdmin,
    asyncHandler(async (req, res) => {
      const id = Number(req.params.id);

      if (!Number.isSafeInteger(id) || id <= 0) {
        return res.status(400).json({ success: false, message: "Invalid banner ID." });
      }

      const fields = [];
      const values = [];
      let index = 1;

      const textFields = ["title", "body", "image_url", "link_url"];

      for (const key of textFields) {
        if (req.body[key] !== undefined) {
          fields.push(`${key} = $${index}`);
          values.push(cleanText(req.body[key], key === "title" ? 180 : 2000));
          index += 1;
        }
      }

      if (req.body.priority !== undefined) {
        fields.push(`priority = $${index}`);
        values.push(Number(req.body.priority) || 0);
        index += 1;
      }

      if (req.body.active !== undefined) {
        fields.push(`active = $${index}`);
        values.push(Boolean(req.body.active));
        index += 1;
      }

      if (req.body.starts_at !== undefined) {
        fields.push(`starts_at = $${index}`);
        values.push(req.body.starts_at || null);
        index += 1;
      }

      if (req.body.ends_at !== undefined) {
        fields.push(`ends_at = $${index}`);
        values.push(req.body.ends_at || null);
        index += 1;
      }

      if (!fields.length) {
        return res.status(400).json({ success: false, message: "Nothing to update." });
      }

      values.push(id);

      const result = await pool.query(
        `UPDATE nx_banners SET ${fields.join(", ")}
         WHERE id = $${index} RETURNING *`,
        values
      );

      if (!result.rows.length) {
        return res.status(404).json({ success: false, message: "Banner not found." });
      }

      res.json({ success: true, message: "Banner updated.", banner: result.rows[0] });
    })
  );

  app.delete(
    "/api/admin/banners/:id",
    authenticateToken,
    requireAdmin,
    asyncHandler(async (req, res) => {
      const id = Number(req.params.id);

      if (!Number.isSafeInteger(id) || id <= 0) {
        return res.status(400).json({ success: false, message: "Invalid banner ID." });
      }

      const result = await pool.query(
        `DELETE FROM nx_banners WHERE id = $1 RETURNING id`,
        [id]
      );

      if (!result.rows.length) {
        return res.status(404).json({ success: false, message: "Banner not found." });
      }

      res.json({ success: true, message: "Banner deleted." });
    })
  );

  /* ==========================================================
     ADMIN — MANUAL RECONCILE
     ========================================================== */

  app.post(
    "/api/admin/referrals/reconcile",
    authenticateToken,
    requireAdmin,
    asyncHandler(async (req, res) => {
      const processed = await withTransaction(async client => {
        return reconcileCommissions(client, 200);
      });

      res.json({
        success: true,
        message: `Processed ${processed} order(s) for referral commissions.`
      });
    })
  );
     /* ==========================================================
     CATEGORY 1 — EXPORTS
     ========================================================== */

  return {
    getSetting,
    getSettingNumber,
    getSettingBool,
    getTeamStats,
    evaluateMembershipUpgrade,
    grantUpgradeGift,
    validateWithdrawal,
    calculateDepositBonus,
    grantReferralBonus
  };

};
