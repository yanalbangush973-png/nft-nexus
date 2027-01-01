/* ============================================================
   NFT NEXUS — FRONTEND  (matches server.js v1 exactly)

   Every endpoint in server.js is wired here, with the exact
   response field names the server returns.

   ENDPOINTS COVERED (44 of 46)
   ----------------------------
   POST   /api/register
   POST   /api/login
   POST   /api/logout
   GET    /api/me
   GET    /api/config
   GET    /api/wallet
   GET    /api/dashboard
   POST   /api/deposit
   GET    /api/deposits            (+ /api/deposits/my)
   PATCH  /api/admin/deposits/:id/review
   PATCH  /api/admin/deposits/:id/approve
   PATCH  /api/admin/deposits/:id/reject
   POST   /api/withdraw            (+ /api/withdrawals)
   GET    /api/withdrawals         (+ /api/withdrawals/my)
   PATCH  /api/admin/withdrawals/:id/review
   PATCH  /api/admin/withdrawals/:id/approve
   PATCH  /api/admin/withdrawals/:id/reject
   GET    /api/nfts                (+ /api/marketplace)
   POST   /api/nfts
   POST   /api/nfts/:id/buy        (+ /api/marketplace/buy/:id)
   GET    /api/orders              (+ /api/orders/my)
   GET    /api/transactions        (+ /api/transactions/my)
   GET    /api/referrals           (+ /api/referrals/summary)
   GET    /api/admin/dashboard
   GET    /api/admin/deposits
   GET    /api/admin/withdrawals
   GET    /api/admin/requests
   GET    /api/admin/users
   PATCH  /api/admin/users/:id/status
   GET    /api/admin/orders
   GET    /api/admin/treasury
   POST   /api/admin/treasury/add-reserve
   GET    /api/admin/settings
   PATCH  /api/admin/settings
   GET    /api/admin/dashboard-display
   GET    /api/admin/campaigns
   PATCH  /api/admin/campaigns/:id/status
   GET    /api/admin/referrals/commissions
   PATCH  /api/admin/referrals/commissions/:id/pay
   GET    /api/admin/nfts
   POST   /api/admin/wallets/:userId/unlock
   GET    /api/health

   NOT COVERED (2)
   ---------------
   GET    /api/rewards/summary
   GET    /api/rewards/history

   See the note at the bottom of this file.
   ============================================================ */

(function () {
  "use strict";

  /* ==========================================================
     CONFIGURATION
     ========================================================== */

  const API_BASE = (() => {
    if (window.NX_API_BASE) {
      return String(window.NX_API_BASE).replace(/\/+$/, "");
    }
    if (location.protocol === "file:") {
      return "http://localhost:5000/api";
    }
    if (["localhost", "127.0.0.1"].includes(location.hostname)) {
      return "http://localhost:5000/api";
    }
    return `${location.origin}/api`;
  })();

  const STORAGE_TOKEN = "nx_token";
  const STORAGE_USER = "nx_user";

  const app =
    document.getElementById("app") ||
    (() => {
      const element = document.createElement("div");
      element.id = "app";
      document.body.appendChild(element);
      return element;
    })();
/* ---------- QR library loader ---------- */
(function loadQrLib() {
  if (typeof window === "undefined") return;
  if (window.QRCode) return;

  const s = document.createElement("script");
  s.src = "https://cdn.jsdelivr.net/gh/davidshimjs/qrcodejs/qrcode.min.js";
  s.async = true;
  document.head.appendChild(s);
})();

  const state = {
    token: localStorage.getItem(STORAGE_TOKEN) || "",
    user: null,
    config: {},
    currentPage: "home",
    loading: false,
    sidebarOpen: false
  };

  try {
    const savedUser = localStorage.getItem(STORAGE_USER);
    if (savedUser) state.user = JSON.parse(savedUser);
  } catch {
    localStorage.removeItem(STORAGE_USER);
  }

  const PAGE_TITLES = {
    home: "Overview",
    login: "Login",
    register: "Create Account",
         forgot: "Forgot Password",
    reset: "Reset Password",

    dashboard: "Dashboard",
    wallet: "My Wallet",
    deposit: "Deposit",
    deposits: "Deposit History",
    withdraw: "Withdraw",
    withdrawals: "Withdrawal History",
     transactions: "Reports",
    marketplace: "NFT Marketplace",
    create: "Create NFT",
    orders: "My Orders",
    referrals: "Referral Center",
    profile: "My Profile",
    admin: "Admin Dashboard",
    adminRequests: "Pending Requests",
    adminDeposits: "Manage Deposits",
    adminWithdrawals: "Manage Withdrawals",
    adminUsers: "Manage Users",
    adminOrders: "Manage Orders",
    adminNFTs: "Manage NFTs",
    adminTreasury: "Treasury",
       adminSettings: "Platform Settings",
      adminBanners: "Banners & Promotions",
      adminNetworks: "Deposit Networks",
     adminCampaigns: "Referral Campaign",
       adminDailyClaims: "Daily Claims",
    adminBlindBoxes: "Blind Boxes",
    adminPromotions: "Promotions",
    rewards: "Rewards",

    adminReferrals: "Referral Approvals",
    adminMembership: "Membership Levels"
  };


  /* ==========================================================
     HELPERS
     ========================================================== */

  const $ = (selector, parent = document) => parent.querySelector(selector);

  function escapeHTML(value) {
    return String(value ?? "").replace(/[&<>"']/g, char => ({
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      '"': "&quot;",
      "'": "&#039;"
    })[char]);
  }

  function number(value, decimals = 2) {
    const parsed = Number(value);
    if (!Number.isFinite(parsed)) return "0.00";
    return parsed.toLocaleString("en-US", {
      minimumFractionDigits: decimals,
      maximumFractionDigits: decimals
    });
  }

  const money = value => number(value, 2);

  function shortDate(value) {
    if (!value) return "—";
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? "—" : date.toLocaleDateString();
  }

  function dateTime(value) {
    if (!value) return "—";
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? "—" : date.toLocaleString();
  }

  function formatStatus(value) {
    return String(value || "unknown")
      .replace(/[_-]/g, " ")
      .replace(/\b\w/g, letter => letter.toUpperCase());
  }

  function statusClass(value) {
    const status = String(value || "").toLowerCase();
    if (["approved", "active", "paid", "completed", "success", "healthy"].includes(status)) {
      return "success";
    }
    if (["pending", "processing", "review"].includes(status)) return "warning";
    if (["rejected", "suspended", "failed", "cancelled"].includes(status)) return "danger";
    return "neutral";
  }

  function showToast(message, type = "info") {
    const container =
      $("#nx-toast-container") ||
      (() => {
        const node = document.createElement("div");
        node.id = "nx-toast-container";
        document.body.appendChild(node);
        return node;
      })();

    const toast = document.createElement("div");
    toast.className = `nx-toast nx-toast-${type}`;
    toast.textContent = String(message || "Something happened.");
    container.appendChild(toast);

    requestAnimationFrame(() => toast.classList.add("show"));

    setTimeout(() => {
      toast.classList.remove("show");
      setTimeout(() => toast.remove(), 300);
    }, 3800);
  }

  function setLoading(value) {
    state.loading = Boolean(value);
    app.classList.toggle("nx-loading", state.loading);
  }

  function saveSession(token, user) {
    state.token = token || "";
    state.user = user || null;

    if (state.token) localStorage.setItem(STORAGE_TOKEN, state.token);
    else localStorage.removeItem(STORAGE_TOKEN);

    if (state.user) localStorage.setItem(STORAGE_USER, JSON.stringify(state.user));
    else localStorage.removeItem(STORAGE_USER);
  }

  function clearSession() {
    saveSession("", null);
  }

  const isLoggedIn = () => Boolean(state.token);

  function isAdmin() {
    const role = String(state.user?.role || "").toLowerCase();
    return role === "admin" || role === "owner";
  }

  function isOwner() {
    return String(state.user?.role || "").toLowerCase() === "owner";
  }

  function requireLogin() {
    if (isLoggedIn()) return true;
    navigate("login");
    showToast("Please login to continue.", "warning");
    return false;
  }

  function requireAdmin() {
    if (!requireLogin()) return false;
    if (!isAdmin()) {
      showToast("Admin access is required.", "danger");
      navigate("dashboard");
      return false;
    }
    return true;
  }

  /* ==========================================================
     API CLIENT
     ========================================================== */

  async function api(path, options = {}) {
    const headers = { Accept: "application/json", ...(options.headers || {}) };

    if (options.body !== undefined && !(options.body instanceof FormData)) {
      headers["Content-Type"] = "application/json";
    }

    if (state.token) headers.Authorization = `Bearer ${state.token}`;

    let response;

    try {
      response = await fetch(`${API_BASE}${path}`, {
        method: options.method || "GET",
        headers,
        ...(options.body !== undefined
          ? {
              body:
                options.body instanceof FormData
                  ? options.body
                  : JSON.stringify(options.body)
            }
          : {})
      });
    } catch {
      const networkError = new Error(
        "Cannot reach the NFT Nexus server. Check that the backend is running and that API_BASE is correct."
      );
      networkError.isNetworkError = true;
      throw networkError;
    }

    let data;
    try {
      data = await response.json();
    } catch {
      data = {};
    }

    if (response.status === 401) {
      clearSession();
      if (!["login", "register"].includes(state.currentPage)) {
        state.currentPage = "login";
      }
    }

    if (!response.ok || data.success === false) {
      throw new Error(
        data.message || data.error || `Request failed (${response.status}).`
      );
    }

    return data;
  }

  const apiGet = path => api(path);
  const apiPost = (path, body) => api(path, { method: "POST", body });
    const apiPatch = (path, body) => api(path, { method: "PATCH", body });
  const apiDelete = (path, body) => api(path, { method: "DELETE", body });


  /* ==========================================================
     CONFIG
     ========================================================== */

  async function loadConfig() {
    try {
      state.config = (await apiGet("/config")) || {};
    } catch (error) {
      console.warn("Config could not load:", error.message);
      state.config = {
        network: "TRC20",
        deposit_network: "TRC20",
        deposit_address: "",
        minimum_deposit: 100,
        minimum_withdrawal: 50,
        token_rate: 1,
        platform_fee_percent: 3,
        daily_reward_rate: 3,
        daily_rewards_enabled: true,
        total_coin_supply: 1000000000
      };
    }
    return state.config;
  }

  /* ==========================================================
     AUTH
     ========================================================== */

  async function registerUser(formData) {
    const payload = {
      name: String(formData.name || "").trim(),
      email: String(formData.email || "").trim().toLowerCase(),
      password: String(formData.password || ""),
      referral_code: String(formData.referral_code || "").trim()
    };

    if (!payload.name || !payload.email || !payload.password) {
      throw new Error("Please complete all required fields.");
    }

    if (payload.password.length < 8) {
      throw new Error("Password must contain at least 8 characters.");
    }

    if (payload.password.length > 128) {
      throw new Error("Password is too long.");
    }

    const result = await apiPost("/register", payload);

    showToast(result.message || "Account created successfully.", "success");
    navigate("login");
    return result;
  }

  async function loginUser(formData) {
    const payload = {
      email: String(formData.email || "").trim().toLowerCase(),
      password: String(formData.password || "")
    };

    if (!payload.email || !payload.password) {
      throw new Error("Please enter your email and password.");
    }

    const result = await apiPost("/login", payload);

    if (!result.token || !result.user) {
      throw new Error("Login response is incomplete.");
    }

    saveSession(result.token, result.user);
    showToast(result.message || "Login successful.", "success");
    navigate("dashboard");
    return result;
  }

  async function refreshCurrentUser() {
    if (!state.token) return null;

    try {
      const result = await apiGet("/me");
      if (result.user) {
        state.user = result.user;
        localStorage.setItem(STORAGE_USER, JSON.stringify(result.user));
      }
      return state.user;
    } catch (error) {
      if (!error.isNetworkError) clearSession();
      throw error;
    }
  }

  async function logoutUser() {
    try {
      if (state.token) await apiPost("/logout", {});
    } catch (error) {
      console.warn("Logout request:", error.message);
    }

    clearSession();
    showToast("You have been logged out.", "success");
    navigate("home");
  }

  /* ==========================================================
     NAVIGATION
     ========================================================== */

  function normalizePage(page) {
    const aliases = {
      index: "home",
      market: "marketplace",
      createNFT: "create",
      "create-nft": "create",
      adminDashboard: "admin",
      admin_deposits: "adminDeposits",
      admin_withdrawals: "adminWithdrawals",
      admin_users: "adminUsers",
      admin_orders: "adminOrders",
      admin_nfts: "adminNFTs",
      admin_treasury: "adminTreasury",
      admin_settings: "adminSettings",
      admin_requests: "adminRequests"
    };
    return aliases[page] || page || "home";
  }

  function parseHash() {
    const raw = decodeURIComponent(location.hash.replace(/^#/, ""));
    const [pagePart, queryPart] = raw.split("?");
    return {
      page: normalizePage(pagePart || "home"),
      params: new URLSearchParams(queryPart || "")
    };
  }

  function navigate(page, params = null) {
    const nextPage = normalizePage(page);

    const protectedPages = [
      "dashboard", "wallet", "deposit", "deposits", "withdraw", "withdrawals",
      "transactions", "create", "orders", "referrals", "profile"
    ];

    if (protectedPages.includes(nextPage) && !isLoggedIn()) {
      state.currentPage = "login";
      showToast("Please login first.", "warning");
      renderApp();
      return;
    }

    if (nextPage.startsWith("admin") && !isAdmin()) {
      state.currentPage = isLoggedIn() ? "dashboard" : "login";
      showToast("You do not have admin permission.", "danger");
      renderApp();
      return;
    }

    state.currentPage = nextPage;
    state.sidebarOpen = false;

    const query = params && params.toString() ? `?${params.toString()}` : "";
    const hash = `#${encodeURIComponent(nextPage)}${query}`;

    if (location.hash !== hash) {
      window.history.pushState({ page: nextPage }, "", hash);
    }

    renderApp();
  }

  window.addEventListener("popstate", () => {
    const { page } = parseHash();
    state.currentPage = page;
    renderApp();
  });

  /* ==========================================================
     STYLES
     ========================================================== */

  function injectStyles() {
    if ($("#nx-main-styles")) return;

    const style = document.createElement("style");
    style.id = "nx-main-styles";

    style.textContent = `
      :root {
        --nx-bg: #080b12;
        --nx-panel: #101622;
        --nx-border: rgba(255,255,255,.09);
        --nx-text: #f3f5f8;
        --nx-muted: #98a4b5;
        --nx-gold: #e7b84b;
        --nx-gold-light: #ffda78;
        --nx-green: #36c98a;
        --nx-red: #ef6464;
        --nx-radius: 16px;
        --nx-shadow: 0 16px 45px rgba(0,0,0,.24);
      }
      * { box-sizing: border-box; }
      body {
        margin: 0; background: var(--nx-bg); color: var(--nx-text);
        font-family: Inter, system-ui, Arial, sans-serif;
      }
      button, input, textarea, select { font: inherit; }
      button { cursor: pointer; }
      #app { min-height: 100vh; }
      .nx-layout { min-height: 100vh; display: flex; }
      .nx-sidebar {
        width: 252px; flex: 0 0 252px; background: #0d121c;
        border-right: 1px solid var(--nx-border); padding: 24px 15px;
        display: flex; flex-direction: column; gap: 22px;
        transition: transform .25s ease; z-index: 50;
      }
      .nx-brand {
        display: flex; align-items: center; gap: 11px;
        padding: 4px 10px 16px; font-weight: 900;
        letter-spacing: 1.3px; font-size: 18px;
      }
      .nx-brand-mark {
        width: 39px; height: 39px; border-radius: 12px;
        display: grid; place-items: center; color: #111; font-weight: 900;
        background: linear-gradient(135deg, var(--nx-gold-light), #bd8524);
      }
      .nx-brand span:last-child { color: var(--nx-gold-light); }
      .nx-nav-label {
        color: #667286; text-transform: uppercase; font-size: 10px;
        font-weight: 800; letter-spacing: 1.4px; padding: 0 12px; margin: 7px 0;
      }
      .nx-nav { display: flex; flex-direction: column; gap: 4px; }
      .nx-nav button {
        border: 0; color: #aab5c5; background: transparent;
        padding: 11px 13px; border-radius: 10px; text-align: left;
        width: 100%; display: flex; align-items: center; gap: 11px;
        font-size: 13px; transition: .2s;
      }
      .nx-nav button:hover, .nx-nav button.active {
        color: var(--nx-gold-light); background: rgba(231,184,75,.10);
      }
      .nx-nav-icon { width: 19px; text-align: center; font-size: 15px; }
      .nx-sidebar-bottom {
        margin-top: auto; border-top: 1px solid var(--nx-border); padding-top: 15px;
      }
      .nx-main { flex: 1; min-width: 0; padding: 0 30px 35px; }
      .nx-topbar {
        min-height: 82px; display: flex; align-items: center;
        justify-content: space-between; gap: 15px;
        border-bottom: 1px solid var(--nx-border); margin-bottom: 27px;
      }
      .nx-topbar-left, .nx-topbar-right { display: flex; align-items: center; gap: 14px; }
      .nx-page-title { font-size: 21px; font-weight: 800; margin: 0; }
      .nx-user-chip { display: flex; align-items: center; gap: 10px; color: var(--nx-muted); font-size: 12px; }
      .nx-avatar {
        width: 36px; height: 36px; display: grid; place-items: center;
        border-radius: 50%; color: #16120a;
        background: linear-gradient(135deg, #ffe08b, #c38d2e); font-weight: 900;
      }
      .nx-content { max-width: 1500px; margin: 0 auto; }
      .nx-card {
        background: linear-gradient(145deg, var(--nx-panel), #111927);
        border: 1px solid var(--nx-border); border-radius: var(--nx-radius);
        padding: 21px; box-shadow: var(--nx-shadow);
      }
      .nx-card h3 { margin: 0 0 14px; font-size: 15px; }
      .nx-muted { color: var(--nx-muted); }
      .nx-gold { color: var(--nx-gold-light); }
      .nx-small { font-size: 12px; }
      .nx-bold { font-weight: 800; }
      .nx-btn {
        border: 1px solid transparent; border-radius: 10px;
        padding: 11px 16px; font-weight: 800; font-size: 12px; transition: .2s;
      }
      .nx-btn-primary { color: #17130a; background: linear-gradient(135deg, #ffdc80, #c18b2e); }
      .nx-btn-primary:hover { filter: brightness(1.08); transform: translateY(-1px); }
      .nx-btn-secondary { color: var(--nx-text); background: #1a2433; border-color: var(--nx-border); }
      .nx-btn-danger { color: white; background: #9e353b; }
      .nx-btn-success { color: #07180f; background: var(--nx-green); }
      .nx-btn:disabled { opacity: .5; cursor: not-allowed; transform: none; }
      .nx-input, .nx-select, .nx-textarea {
        width: 100%; padding: 12px 13px; border-radius: 9px;
        border: 1px solid var(--nx-border); outline: none;
        color: var(--nx-text); background: #0b111b; font-size: 13px;
      }
      .nx-input:focus, .nx-select:focus, .nx-textarea:focus {
        border-color: var(--nx-gold); box-shadow: 0 0 0 3px rgba(231,184,75,.09);
      }
      .nx-label { display: block; font-size: 12px; color: #b7c0ce; margin-bottom: 7px; font-weight: 700; }
      .nx-field { margin-bottom: 16px; }
      .nx-grid { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 17px; }
      .nx-grid-2 { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 17px; }
      .nx-stat-value { font-size: 25px; font-weight: 900; margin: 9px 0 5px; overflow-wrap: anywhere; }
      .nx-stat-label { color: var(--nx-muted); font-size: 12px; }
      .nx-table-wrap { width: 100%; overflow-x: auto; }
      .nx-table { width: 100%; border-collapse: collapse; min-width: 650px; font-size: 12px; }
      .nx-table th {
        color: #8794a7; text-align: left; padding: 13px 12px; font-size: 10px;
        text-transform: uppercase; letter-spacing: .7px;
        border-bottom: 1px solid var(--nx-border);
      }
      .nx-table td {
        padding: 14px 12px; border-bottom: 1px solid rgba(255,255,255,.055);
        color: #d6dce5; vertical-align: middle;
      }
      .nx-table tr:last-child td { border-bottom: 0; }
      .nx-badge {
        display: inline-block; border-radius: 30px; padding: 5px 9px;
        font-size: 10px; font-weight: 800; white-space: nowrap;
      }
      .nx-badge-success { color: #69e3ad; background: rgba(54,201,138,.12); }
      .nx-badge-warning { color: #f3ca70; background: rgba(231,184,75,.12); }
      .nx-badge-danger { color: #ff8c8c; background: rgba(239,100,100,.12); }
      .nx-badge-neutral { color: #b4c0d0; background: rgba(150,165,185,.12); }
      .nx-section-head {
        display: flex; align-items: center; justify-content: space-between;
        gap: 12px; flex-wrap: wrap; margin-bottom: 17px;
      }
      .nx-section-head h2 { font-size: 18px; margin: 0; }
      .nx-empty { text-align: center; padding: 35px 15px; color: var(--nx-muted); font-size: 13px; }
      .nx-empty-icon { font-size: 31px; margin-bottom: 10px; }
      .nx-auth-page {
        min-height: 100vh; display: grid; place-items: center; padding: 25px;
        background:
          radial-gradient(ellipse at 50% 0%, rgba(231,184,75,.10), transparent 55%),
          var(--nx-bg);
      }
      .nx-auth-card {
        width: 100%; max-width: 440px; padding: 31px; border-radius: 20px;
        border: 1px solid var(--nx-border); background: #101722;
        box-shadow: var(--nx-shadow);
      }
      .nx-auth-card .nx-brand { justify-content: center; padding: 0 0 20px; }
      .nx-auth-card h1 { text-align: center; font-size: 23px; margin: 0 0 8px; }
      .nx-auth-card > p { text-align: center; color: var(--nx-muted); font-size: 12px; margin-bottom: 25px; }
      .nx-mobile-menu { display: none; }
      #nx-toast-container {
        position: fixed; top: 18px; right: 18px; z-index: 9999;
        display: flex; flex-direction: column; gap: 9px;
        max-width: min(360px, calc(100vw - 36px));
      }
      .nx-toast {
        padding: 13px 16px; border: 1px solid var(--nx-border);
        border-radius: 10px; background: #182232; color: white;
        font-size: 12px; box-shadow: var(--nx-shadow);
        opacity: 0; transform: translateY(-8px); transition: .25s;
      }
      .nx-toast.show { opacity: 1; transform: translateY(0); }
      .nx-toast-success { border-left: 3px solid var(--nx-green); }
      .nx-toast-danger { border-left: 3px solid var(--nx-red); }
      .nx-toast-warning { border-left: 3px solid var(--nx-gold); }
      .nx-loading { cursor: progress; }
      .nx-overlay { display: none; }
      @media (max-width: 1050px) {
        .nx-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
        .nx-main { padding-left: 22px; padding-right: 22px; }
      }
      @media (max-width: 760px) {
        .nx-sidebar {
          position: fixed; top: 0; bottom: 0; left: 0;
          transform: translateX(-105%); width: 270px;
        }
        .nx-sidebar.open { transform: translateX(0); }
        .nx-overlay.visible {
          display: block; position: fixed; inset: 0; z-index: 40;
          background: rgba(0,0,0,.65);
        }
        .nx-mobile-menu {
          display: inline-flex; align-items: center; justify-content: center;
          width: 38px; height: 38px; border-radius: 9px;
          border: 1px solid var(--nx-border); background: var(--nx-panel);
          color: var(--nx-text);
        }
        .nx-main { padding: 0 15px 25px; }
        .nx-topbar { min-height: 69px; margin-bottom: 20px; }
        .nx-page-title { font-size: 17px; }
        .nx-user-chip .nx-user-name { display: none; }
        .nx-grid-2 { grid-template-columns: 1fr; }
        .nx-card { padding: 16px; }
      }
      @media (max-width: 460px) {
        .nx-grid { grid-template-columns: 1fr; }
        .nx-auth-card { padding: 23px 18px; }
      }
          /* ---------- Hero balance card ---------- */
    .nx-hero {
      background: linear-gradient(135deg, #1a2233 0%, #0f172a 60%, #1a1508 100%);
      border: 1px solid #2a3446;
      border-radius: 18px;
      padding: 20px;
      position: relative;
      overflow: hidden;
    }
    .nx-hero::after {
      content: "";
      position: absolute;
      right: -40px; top: -40px;
      width: 140px; height: 140px;
      border-radius: 50%;
      background: radial-gradient(circle, rgba(245,179,1,0.25), transparent 70%);
    }
    .nx-hero-label { font-size: 13px; color: #94a3b8; letter-spacing: .3px; }
    .nx-hero-value { font-size: 34px; font-weight: 800; color: #f5b301; margin-top: 6px; line-height: 1.1; }
    .nx-hero-sub { font-size: 13px; color: #94a3b8; margin-top: 10px; display: flex; gap: 18px; flex-wrap: wrap; }
    .nx-hero-sub strong { color: #e2e8f0; }

    /* ---------- Quick action buttons ---------- */
    .nx-quick-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; margin-top: 14px; }
    .nx-quick-btn {
      display: flex; align-items: center; justify-content: center; gap: 8px;
      padding: 16px 12px; border-radius: 14px; font-weight: 700; font-size: 15px;
      border: 1px solid #2a3446; background: #0f172a; color: #e2e8f0; cursor: pointer;
    }
    .nx-quick-btn.primary {
      background: linear-gradient(135deg, #f5b301, #d99a00);
      color: #0b1220; border-color: transparent;
    }

    /* ---------- Menu grid ---------- */
    .nx-menu-grid { display: grid; grid-template-columns: repeat(2, 1fr); gap: 12px; }
    .nx-menu-card {
      text-align: left; padding: 16px; border-radius: 16px;
      border: 1px solid #1e293b; background: linear-gradient(180deg, #0f172a, #0b1220);
      color: inherit; cursor: pointer; width: 100%;
    }
    .nx-menu-icon { font-size: 22px; }
    .nx-menu-title { font-weight: 700; margin-top: 8px; font-size: 15px; }
    .nx-menu-desc { font-size: 12px; color: #94a3b8; margin-top: 2px; }

    /* ---------- Bottom nav (mobile) ---------- */
    .nx-bottom-nav { display: none; }
    @media (max-width: 900px) {
      .nx-bottom-nav {
        display: flex;
        position: fixed;
        left: 0; right: 0; bottom: 0;
        background: #0b1220;
        border-top: 1px solid #1e293b;
        padding: 6px 4px calc(6px + env(safe-area-inset-bottom));
        z-index: 50;
      }
      .nx-bottom-item {
        flex: 1; display: flex; flex-direction: column; align-items: center; gap: 2px;
        background: none; border: none; color: #64748b; font-size: 11px; padding: 6px 0; cursor: pointer;
      }
      .nx-bottom-icon { font-size: 18px; }
      .nx-bottom-item.active { color: #f5b301; }
      .nx-main { padding-bottom: 72px; }
    }
    /* ---------- Sidebar polish ---------- */
    .nx-sidebar {
      background: linear-gradient(180deg, #0b1220, #0f172a);
      border-right: 1px solid #1e293b;
    }
    .nx-sidebar nav button {
      border-radius: 12px;
      padding: 12px 14px;
      transition: background .15s ease, color .15s ease;
    }
    .nx-sidebar nav button:hover {
      background: rgba(245,179,1,0.08);
    }
    .nx-sidebar nav button.active {
      background: linear-gradient(90deg, rgba(245,179,1,0.18), rgba(245,179,1,0.03));
      color: #f5b301;
      box-shadow: inset 3px 0 0 #f5b301;
    }

    /* ---------- Avatar ---------- */
    .nx-avatar {
      background: linear-gradient(135deg, #f5b301, #b8860b) !important;
      color: #0b1220 !important;
      font-weight: 800;
      box-shadow: 0 0 0 2px rgba(245,179,1,0.22);
    }

    /* ---------- Sidebar bottom user chip ---------- */
    .nx-sidebar-bottom {
      border-top: 1px solid #1e293b;
      padding-top: 12px;
    }
    .nx-sidebar-bottom .nx-user-chip {
      background: rgba(255,255,255,0.03);
      border: 1px solid #1e293b;
      border-radius: 14px;
      padding: 10px 12px !important;
    }
    .nx-sidebar-bottom .nx-small {
      color: #94a3b8;
      text-transform: capitalize;
    }
    /* ---------- Compact topbar (mobile) ---------- */
    @media (max-width: 900px) {
      .nx-topbar { min-height: 52px; margin-bottom: 8px; }
      .nx-content { padding-top: 0; }
    }

    `;

    document.head.appendChild(style);
  }

  /* ==========================================================
     SHARED COMPONENTS
     ========================================================== */
  function brandHTML() {
    return `
      <div class="nx-brand">
        <svg width="64" height="64" viewBox="0 0 120 120" aria-hidden="true">
          <defs>
            <linearGradient id="g5" x1="0" y1="0" x2="1" y2="1">
              <stop offset="0%" stop-color="#FFF0B8"/>
              <stop offset="45%" stop-color="#F5C542"/>
              <stop offset="100%" stop-color="#B87E22"/>
            </linearGradient>
            <radialGradient id="c5" cx="50%" cy="30%" r="80%">
              <stop offset="0%" stop-color="#141E33"/>
              <stop offset="60%" stop-color="#0A1018"/>
              <stop offset="100%" stop-color="#04070B"/>
            </radialGradient>
            <path id="t5" d="M 17,60 A 43,43 0 0 1 103,60"/>
            <path id="b5" d="M 6.1,60 A 53.9,53.9 0 0 0 113.9,60"/>
          </defs>

          <circle cx="60" cy="60" r="58" fill="url(#c5)"/>
          <circle cx="60" cy="60" r="58" fill="none" stroke="url(#g5)" stroke-width="2.5"/>
          <circle cx="60" cy="60" r="40" fill="none" stroke="url(#g5)" stroke-width="1" opacity="0.5"/>
          <circle cx="60" cy="60" r="36" fill="none" stroke="#22D3EE" stroke-width="1.4" opacity="0.85"/>

          <text font-family="Inter,Sora,system-ui,sans-serif" font-size="14" font-weight="800"
                letter-spacing="4.5" fill="url(#g5)">
            <textPath href="#t5" startOffset="50%" text-anchor="middle">NFT NEXUS</textPath>
          </text>

          <text font-family="Inter,Sora,system-ui,sans-serif" font-size="14" font-weight="800"
                letter-spacing="10" fill="url(#g5)">
            <textPath href="#b5" startOffset="50%" text-anchor="middle">LONDON</textPath>
          </text>

          <g transform="rotate(18 60 60)">
            <path d="M 46,76 L 46,44 L 55,44 L 66,66 L 66,44 L 74,44 L 74,76 L 65,76 L 54,54 L 54,76 Z"
                  fill="url(#g5)"/>
          </g>
        </svg>
        <div>NFT <span>NEXUS</span></div>
      </div>
    `;
  }


  function badge(status) {
    return `<span class="nx-badge nx-badge-${statusClass(status)}">
      ${escapeHTML(formatStatus(status))}
    </span>`;
  }

  function emptyState(message, symbol = "◇") {
    return `
      <div class="nx-empty">
        <div class="nx-empty-icon">${symbol}</div>
        ${escapeHTML(message)}
      </div>
    `;
  }


  function badge(status) {
    return `<span class="nx-badge nx-badge-${statusClass(status)}">
      ${escapeHTML(formatStatus(status))}
    </span>`;
  }

  function emptyState(message, symbol = "◇") {
    return `
      <div class="nx-empty">
        <div class="nx-empty-icon">${symbol}</div>
        ${escapeHTML(message)}
      </div>
    `;
  }

  function statCard(label, value, description = "", icon = "◆") {
    return `
      <div class="nx-card">
        <div class="nx-muted nx-small">${icon} &nbsp;${escapeHTML(label)}</div>
        <div class="nx-stat-value">${escapeHTML(value)}</div>
        <div class="nx-stat-label">${escapeHTML(description)}</div>
      </div>
    `;
  }

  function pageHeading(title, description = "", actions = "") {
    return `
      <div class="nx-section-head">
        <div>
          <h2>${escapeHTML(title)}</h2>
          ${description
            ? `<div class="nx-muted nx-small" style="margin-top:6px">${escapeHTML(description)}</div>`
            : ""}
        </div>
        <div>${actions}</div>
      </div>
    `;
  }

  function tableHTML(headers, rows, emptyMessage = "No records found.") {
    if (!Array.isArray(rows) || rows.length === 0) {
      return emptyState(emptyMessage);
    }

    return `
      <div class="nx-table-wrap">
        <table class="nx-table">
          <thead><tr>${headers.map(h => `<th>${escapeHTML(h)}</th>`).join("")}</tr></thead>
          <tbody>${rows.join("")}</tbody>
        </table>
      </div>
    `;
  }

  function tableRow(cells) {
    return `<tr>${cells.map(cell => `<td>${cell ?? "—"}</td>`).join("")}</tr>`;
  }

  function field(label, name, type = "text", placeholder = "", required = true, extra = "") {
    return `
      <div class="nx-field">
        <label class="nx-label" for="nx-${escapeHTML(name)}">${escapeHTML(label)}</label>
        <input class="nx-input" id="nx-${escapeHTML(name)}" name="${escapeHTML(name)}"
          type="${escapeHTML(type)}" placeholder="${escapeHTML(placeholder)}"
          ${required ? "required" : ""} ${extra}>
      </div>
    `;
  }

  function textareaField(label, name, placeholder = "", required = false) {
    return `
      <div class="nx-field">
        <label class="nx-label" for="nx-${escapeHTML(name)}">${escapeHTML(label)}</label>
        <textarea class="nx-textarea" id="nx-${escapeHTML(name)}" name="${escapeHTML(name)}"
          rows="4" placeholder="${escapeHTML(placeholder)}" ${required ? "required" : ""}></textarea>
      </div>
    `;
  }

  function formNotice(message) {
    return `<p class="nx-muted nx-small" style="line-height:1.8">${escapeHTML(message)}</p>`;
  }

  /* ==========================================================
     SHELL
     ========================================================== */

  function navButton(page, label, icon) {
    return `
      <button type="button" class="${state.currentPage === page ? "active" : ""}"
        data-page="${escapeHTML(page)}">
        <span class="nx-nav-icon">${icon}</span><span>${escapeHTML(label)}</span>
      </button>
    `;
  }
   function sidebarHTML() {
    if (!isAdmin()) return "";

    const user = state.user || {};
    const displayName = user.name || user.full_name || "Member";

    return `
      <div class="nx-overlay ${state.sidebarOpen ? "visible" : ""}" data-action="close-sidebar"></div>
      <aside class="nx-sidebar ${state.sidebarOpen ? "open" : ""}">
        ${brandHTML()}

        <div>
          <div class="nx-nav-label">Administration</div>
          <nav class="nx-nav">
            ${navButton("admin", "Admin Dashboard", "▣")}
            ${navButton("adminRequests", "Pending Requests", "!")}
            ${navButton("adminDeposits", "Manage Deposits", "＋")}
            ${navButton("adminWithdrawals", "Manage Withdrawals", "↗")}
            ${navButton("adminUsers", "Manage Users", "♙")}
            ${navButton("adminOrders", "Manage Orders", "▤")}
            ${navButton("adminNFTs", "Manage NFTs", "◇")}
            ${navButton("adminTreasury", "Treasury", "◈")}
            ${navButton("adminNetworks", "Deposit Networks", "◉")}
            ${navButton("adminCampaigns", "Referral Campaign", "◆")}
            ${navButton("adminDailyClaims", "Daily Claims", "◐")}
            ${navButton("adminBlindBoxes", "Blind Boxes", "◇")}
            ${navButton("adminPromotions", "Promotions", "▤")}
            ${navButton("adminReferrals", "Referral Approvals", "♧")}
            ${navButton("adminMembership", "Membership Levels", "★")}
            ${navButton("adminBanners", "Banners", "▣")}
            ${navButton("adminSettings", "Settings", "⚙")}
          </nav>
        </div>

        <div class="nx-sidebar-bottom">
          <div class="nx-user-chip" style="padding:8px 9px 14px">
            <div class="nx-avatar">${escapeHTML(displayName.charAt(0).toUpperCase())}</div>
            <div>
              <div style="color:white;font-weight:800">${escapeHTML(displayName)}</div>
              <div class="nx-small">${escapeHTML(user.role || "Member")}</div>
            </div>
          </div>
          <button type="button" class="nx-btn nx-btn-secondary"
            style="width:100%" data-action="logout">↪ Logout</button>
        </div>
      </aside>
    `;
  }

  function bottomNavHTML() {
    if (!isLoggedIn()) return "";

    const page = state.currentPage;

  function bottomNavHTML() {
    const page = state.currentPage;
    const items = [
      ["dashboard", "▦", "Home"],
      ["wallet", "◈", "Wallet"],
      ["marketplace", "◇", "Market"],
      ["transactions", "⇄", "Reports"],
      ["profile", "◎", "Profile"]
    ];
    return `
      <nav class="nx-bottom-nav">
        ${items.map(([p, icon, label]) => `
          <button class="nx-bottom-item ${page === p ? "active" : ""}" data-page="${p}">
            <span class="nx-bottom-icon">${icon}</span>
            <span>${label}</span>
          </button>
        `).join("")}
      </nav>
    `;
  }
  function bottomNavHTML() {
    const page = state.currentPage;
    const items = [
      ["dashboard", "▦", "Home"],
      ["wallet", "◈", "Wallet"],
      ["marketplace", "◇", "Market"],
      ["transactions", "⇄", "Reports"],
      ["profile", "◎", "Profile"]
    ];
    return `
      <nav class="nx-bottom-nav">
        ${items.map(([p, icon, label]) => `
          <button class="nx-bottom-item ${page === p ? "active" : ""}" data-page="${p}">
            <span class="nx-bottom-icon">${icon}</span>
            <span>${label}</span>
          </button>
        `).join("")}
      </nav>
    `;
  }

  function appShell(content) {
    const title = PAGE_TITLES[state.currentPage] || "NFT Nexus";

    return `
      <div class="nx-layout">
        ${sidebarHTML()}
        <main class="nx-main">
          <header class="nx-topbar">
            <div class="nx-topbar-left">
                      ${isAdmin() ? `<button class="nx-mobile-menu" type="button" data-action="toggle-sidebar">☰</button>` : ""}

                                   <h1 class="nx-page-title">${["dashboard", "login", "register", "forgot", "reset"].includes(state.currentPage) ? "" : escapeHTML(title)}</h1>


            </div>
                              <div class="nx-topbar-right">
              <div class="nx-user-chip">
                <span class="nx-user-name">${escapeHTML(state.user?.name || state.user?.email || "Member")}</span>
              </div>
            </div>

          </header>
          <div class="nx-content">${content}</div>
        </main>
          ${bottomNavHTML()}
      </div>
    `;
  }

  /* ==========================================================
     AUTH PAGES
     ========================================================== */
  function renderForgot() {
    return `
      <div class="nx-auth-page">
        <div class="nx-auth-card">
          ${brandHTML()}
          <h1>Forgot Password</h1>
          <p>Enter your email and we will send you a reset link.</p>
          <form data-form="forgot-password">
            ${field("Email Address", "email", "email", "Enter your email")}
            <button class="nx-btn nx-btn-primary" type="submit" style="width:100%">
              Send Reset Link
            </button>
          </form>
          <div style="text-align:center;margin-top:20px" class="nx-small nx-muted">
            Remembered it?
            <a href="#login" data-page="login" class="nx-gold">Back to Login</a>
          </div>
        </div>
      </div>
    `;
  }

  function renderReset() {
    return `
      <div class="nx-auth-page">
        <div class="nx-auth-card">
          ${brandHTML()}
          <h1>Reset Password</h1>
          <p>Choose a new password for your account.</p>
          <form data-form="reset-password">
            ${field("New Password", "password", "password", "At least 8 characters")}
            ${field("Confirm Password", "confirm_password", "password", "Repeat your password")}
            <button class="nx-btn nx-btn-primary" type="submit" style="width:100%">
              Update Password
            </button>
          </form>
          <div style="text-align:center;margin-top:20px" class="nx-small nx-muted">
            <a href="#login" data-page="login" class="nx-gold">Back to Login</a>
          </div>
        </div>
      </div>
    `;
  }

  function renderLogin() {
    return `
      <div class="nx-auth-page">
        <div class="nx-auth-card">
          ${brandHTML()}
          <h1>Welcome Back</h1>
          <p>Login to access your NFT Nexus account.</p>
          <form data-form="login">
            ${field("Email Address", "email", "email", "Enter your email")}
                   <div class="nx-field">
              <label class="nx-label">Password</label>
              <div style="position:relative">
                <input class="nx-input" id="login-password" name="password" type="password"
                  placeholder="Enter your password" autocomplete="current-password"
                  style="padding-right:44px">
                               <button type="button" data-action="toggle-password" data-target="login-password"
                  style="position:absolute;right:8px;top:50%;transform:translateY(-50%);background:none;border:none;color:#94a3b8;cursor:pointer;display:flex;align-items:center;padding:4px">
                  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                    <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"></path>
                    <circle cx="12" cy="12" r="3"></circle>
                  </svg>
                </button>

              </div>
            </div>

            <button class="nx-btn nx-btn-primary" type="submit" style="width:100%">
              Login to Account
            </button>
          </form>
                    <div style="text-align:center;margin-top:12px" class="nx-small">
            <a href="#forgot" data-page="forgot" class="nx-gold">Forgot password?</a>
          </div>

          <div style="text-align:center;margin-top:20px" class="nx-small nx-muted">
            Don't have an account?
            <a href="#register" data-page="register" class="nx-gold">Create Account</a>
          </div>
          <div style="text-align:center;margin-top:15px">
            <button class="nx-btn nx-btn-secondary" data-page="home" type="button">Back to Home</button>
          </div>
        </div>
      </div>
    `;
  }

  function renderRegister() {
    const { params } = parseHash();
    const referral = params.get("ref") || "";

    return `
      <div class="nx-auth-page">
        <div class="nx-auth-card">
          ${brandHTML()}
          <h1>Create Account</h1>
          <p>Join NFT Nexus and create your account.</p>
          <form data-form="register">
            ${field("Full Name", "name", "text", "Enter your full name")}
            ${field("Email Address", "email", "email", "Enter your email")}
            ${field("Password", "password", "password", "At least 8 characters")}
            ${field("Referral Code (Optional)", "referral_code", "text",
              "Referral code if you have one", false,
              `value="${escapeHTML(referral)}"`)}
            <button class="nx-btn nx-btn-primary" type="submit" style="width:100%">
              Create My Account
            </button>
          </form>
          <div style="text-align:center;margin-top:20px" class="nx-small nx-muted">
            Already registered?
            <a href="#login" data-page="login" class="nx-gold">Login</a>
          </div>
        </div>
      </div>
    `;
  }
  function logoSmallHTML() {
    return `
      <svg width="34" height="34" viewBox="0 0 120 120" aria-hidden="true">
        <defs>
          <linearGradient id="g5s" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0%" stop-color="#FFF0B8"/>
            <stop offset="45%" stop-color="#F5C542"/>
            <stop offset="100%" stop-color="#B87E22"/>
          </linearGradient>
          <radialGradient id="c5s" cx="50%" cy="30%" r="80%">
            <stop offset="0%" stop-color="#141E33"/>
            <stop offset="60%" stop-color="#0A1018"/>
            <stop offset="100%" stop-color="#04070B"/>
          </radialGradient>
        </defs>
        <circle cx="60" cy="60" r="58" fill="url(#c5s)"/>
        <circle cx="60" cy="60" r="58" fill="none" stroke="url(#g5s)" stroke-width="3"/>
        <circle cx="60" cy="60" r="36" fill="none" stroke="#22D3EE" stroke-width="2" opacity="0.85"/>
        <g transform="rotate(18 60 60)">
          <path d="M 46,76 L 46,44 L 55,44 L 66,66 L 66,44 L 74,44 L 74,76 L 65,76 L 54,54 L 54,76 Z" fill="url(#g5s)"/>
        </g>
      </svg>
    `;
  }

  /* ==========================================================
     HOME
     ========================================================== */
  async function fetchBanners() {
    try {
      const result = await apiGet("/banners");
      return result.banners || [];
    } catch {
      return [];
    }
  }

  function bannerHTML(banner) {
    const image = safeImageURL(banner.image_url);

    return `
      <div class="nx-card" style="padding:0;overflow:hidden;margin-bottom:14px">
        ${image
          ? `<img src="${escapeHTML(image)}" alt="${escapeHTML(banner.title)}"
               style="width:100%;max-height:230px;object-fit:cover;display:block">`
          : ""}
        <div style="padding:18px">
          <div class="nx-gold nx-bold" style="font-size:16px">
            ${escapeHTML(banner.title)}
          </div>
          ${banner.body
            ? `<div class="nx-muted nx-small" style="margin-top:8px;line-height:1.7">
                 ${escapeHTML(banner.body)}
               </div>`
            : ""}
          ${banner.link_url
            ? `<a href="${escapeHTML(banner.link_url)}" target="_blank" rel="noopener"
                 class="nx-btn nx-btn-secondary"
                 style="display:inline-block;margin-top:12px;text-decoration:none">
                 Learn More
               </a>`
            : ""}
        </div>
      </div>
    `;
  }

  async function renderHome() {
    const banners = await fetchBanners();

    const campaignData = await apiGet("/campaigns/my-rewards")
      .catch(() => ({ campaign: null, tiers: [], totals: {} }));

    const campaign = campaignData.campaign;
    const campaignTiers = campaignData.tiers || [];
    const campaignTotals = campaignData.totals || {};

    const campaignCard = campaign ? `
      <div class="nx-card" style="margin-top:20px">
        ${pageHeading("🎯 Special Campaign", "Referral activation rewards.")}

        <div class="nx-muted nx-small" style="margin-bottom:14px">
          ${shortDate(campaign.starts_at)} → ${shortDate(campaign.ends_at)}
        </div>

        <div class="nx-table-wrap">
          <table class="nx-table">
            <thead>
              <tr>
                <th>Your referral's first deposit</th>
                <th>You earn</th>
              </tr>
            </thead>
            <tbody>
              ${campaignTiers.map(t => `
                <tr>
                  <td>${money(t.min_funding)} USDT</td>
                  <td><strong class="nx-gold">${money(t.bonus_amount)} USDT</strong></td>
                </tr>
              `).join("")}
            </tbody>
          </table>
        </div>

        <div class="nx-grid" style="margin-top:16px">
          ${statCard("Pending", money(campaignTotals.pending), "Awaiting approval", "⏳")}
          ${statCard("Paid", money(campaignTotals.paid), "Credited to wallet", "✓")}
        </div>
      </div>
    ` : "";

    return `
      <div class="nx-card" style="
        padding:clamp(25px,5vw,65px);
        background:
          radial-gradient(ellipse at 85% 15%,rgba(231,184,75,.15),transparent 45%),
          linear-gradient(135deg,#111b2b,#10141e);">
        <div class="nx-gold nx-small nx-bold" style="letter-spacing:2px">
          DIGITAL ASSET MARKETPLACE
        </div>
        <h1 style="font-size:clamp(32px,5vw,55px);line-height:1.12;max-width:720px;margin:17px 0">
          Welcome to <span class="nx-gold">NFT Nexus</span>
        </h1>
        <p class="nx-muted" style="max-width:650px;line-height:1.9">
          Explore digital collectibles, create NFT listings and manage your
          account through the NFT Nexus platform.
        </p>
        <div style="display:flex;gap:12px;flex-wrap:wrap;margin-top:27px">
          <button class="nx-btn nx-btn-primary" data-page="marketplace">Explore Marketplace</button>
          <button class="nx-btn nx-btn-secondary" data-page="register">Create Account</button>
          <button class="nx-btn nx-btn-secondary" data-page="login">Login</button>
        </div>
      </div>

      ${campaignCard}

      ${banners.length
        ? `<div style="margin-top:20px">
             <div class="nx-section-head"><h2>Announcements</h2></div>
             ${banners.map(bannerHTML).join("")}
           </div>`
        : ""}

      <div class="nx-grid" style="margin-top:20px">
        ${statCard("Marketplace", "NFTs", "Explore available listings", "◇")}
        ${statCard("Wallet", "Coin Balance", "View your account balance", "◆")}
        ${statCard("Referrals", "Share", "Invite people with your link", "♧")}
        ${statCard("Membership", "Levels", "Unlock higher rewards", "★")}
      </div>
    `;
  }

  /* ==========================================================
     DASHBOARD
     ========================================================== */
  function menuCard(page, icon, title, desc) {
    return `
      <button class="nx-menu-card" data-page="${page}">
        <div class="nx-menu-icon">${icon}</div>
        <div class="nx-menu-title">${title}</div>
        <div class="nx-menu-desc">${desc}</div>
      </button>
    `;
  }

  async function renderDashboard() {
    let data;

    try {
      data = await apiGet("/dashboard");
    } catch (error) {
      return `
        <div class="nx-card">
          ${pageHeading("Dashboard")}
          ${emptyState(error.message, "⚠")}
          <button class="nx-btn nx-btn-secondary" data-action="reload-page">Try Again</button>
        </div>
      `;
    }

    const wallet = data.wallet || {};

    return `
     
      <div class="nx-hero">
        <div class="nx-hero-label">Total Balance</div>
        <div class="nx-hero-value">${money(wallet.total_balance)}</div>
        <div class="nx-hero-sub">
          <span>Available: <strong>${money(wallet.available_balance)}</strong></span>
          <span>Locked: <strong>${money(wallet.locked_balance)}</strong></span>
        </div>
      </div>

      <div class="nx-quick-grid">
        <button class="nx-quick-btn primary" data-page="deposit">＋ Deposit</button>
        <button class="nx-quick-btn" data-page="withdraw">↗ Withdraw</button>
      </div>

      <div class="nx-card" style="margin-top:17px">
        ${pageHeading("Menu")}
        <div class="nx-menu-grid">
          ${menuCard("wallet", "◈", "Wallet", "Balance and history")}
          ${menuCard("marketplace", "◇", "Marketplace", "Buy and sell NFTs")}
          ${menuCard("orders", "▤", "My Assets", "Your NFTs and orders")}
          ${menuCard("transactions", "⇄", "Reports", "Income and history")}
          ${menuCard("referrals", "♧", "Referrals", "Invite and earn")}
          ${menuCard("profile", "◎", "Profile", "Account settings")}
        </div>
      </div>
    `;
  }

   async function renderWallet() {
    const result = await apiGet("/wallet");
    const wallet = result.wallet || {};

    const depRes = await apiGet("/deposits").catch(() => ({}));
    const deposits = depRes.deposits || [];

    const wdRes = await apiGet("/withdrawals").catch(() => ({}));
    const withdrawals = wdRes.withdrawals || [];

    const depRows = deposits.slice(0, 5).map(d => tableRow([
      `#${d.id}`,
      money(d.amount ?? 0),
      escapeHTML(d.network || "—"),
      badge(d.status),
      shortDate(d.created_at)
    ]));

    const wdRows = withdrawals.slice(0, 5).map(w => tableRow([
      `#${w.id}`,
      money(w.amount ?? 0),
      escapeHTML(w.wallet_address || w.address || "—"),
      badge(w.status),
      shortDate(w.created_at)
    ]));

    return `
      ${pageHeading("My Wallet", "Your balance, deposits and withdrawals.")}

      <div class="nx-hero">
        <div class="nx-hero-label">Total Balance</div>
        <div class="nx-hero-value">${money(wallet.total_balance)}</div>
        <div class="nx-hero-sub">
          <span>Available: <strong>${money(wallet.available_balance)}</strong></span>
          <span>Locked: <strong>${money(wallet.locked_balance)}</strong></span>
        </div>
      </div>

      <div class="nx-quick-grid">
        <button class="nx-quick-btn primary" data-page="deposit">＋ Deposit</button>
        <button class="nx-quick-btn" data-page="withdraw">↗ Withdraw</button>
      </div>

      <div class="nx-grid" style="margin-top:17px">
        ${statCard("Total Deposited", money(wallet.total_deposit), "Approved deposits", "＋")}
        ${statCard("Total Withdrawn", money(wallet.total_withdrawal), "Completed withdrawals", "↗")}
        ${statCard("Total Earned", money(wallet.total_earning), "Lifetime earnings", "✦")}
      </div>

      <div class="nx-card" style="margin-top:17px">
        ${pageHeading("Deposit History", "Your last 5 deposits.",
          `<button class="nx-btn nx-btn-secondary" data-page="deposits">View All</button>`)}
        ${deposits.length ? tableHTML(
          ["ID", "Amount", "Network", "Status", "Date"],
          depRows,
          "No deposits yet."
        ) : emptyState("No deposits yet.")}
      </div>

      <div class="nx-card" style="margin-top:17px">
        ${pageHeading("Withdrawal History", "Your last 5 withdrawals.",
          `<button class="nx-btn nx-btn-secondary" data-page="withdrawals">View All</button>`)}
        ${withdrawals.length ? tableHTML(
          ["ID", "Amount", "Address", "Status", "Date"],
          wdRows,
          "No withdrawals yet."
        ) : emptyState("No withdrawals yet.")}
      </div>
    `;
  }


  /* ==========================================================
     DEPOSITS
     ========================================================== */
  window.__nxDeposit = { networks: [], selected: null, deposit: null };

  window.nxDepositSelectNetwork = function (code) {
    const st = window.__nxDeposit;
    st.selected = code;

    const net = st.networks.find(n => n.code === code);
    const nameEl = document.getElementById("nxNetworkName");
    if (nameEl && net) nameEl.textContent = net.name;

    document.querySelectorAll("[data-network]").forEach(btn => {
      const active = btn.getAttribute("data-network") === code;
      btn.className = "nx-btn " + (active ? "nx-btn-primary" : "nx-btn-secondary");
    });
  };

  window.nxDepositCreate = async function () {
    const st = window.__nxDeposit;
    const msg = document.getElementById("nxDepositStep1Msg");
    const amountEl = document.getElementById("nxDepositAmount");
    const amount = Number(amountEl && amountEl.value);

    if (!st.selected) {
      if (msg) msg.textContent = "Select a network first.";
      return;
    }

    if (!amount || amount <= 0) {
      if (msg) msg.textContent = "Enter a valid amount.";
      return;
    }

    if (msg) msg.textContent = "Creating request...";

    try {
      const res = await apiPost("/deposit", {
        network: st.selected,
        amount: amount
      });

      if (!res || !res.success) {
        if (msg) msg.textContent = (res && res.message) || "Could not create deposit request.";
        return;
      }

      st.deposit = res.deposit;
      if (msg) msg.textContent = "";

      window.nxDepositRenderStep2(res.payment, res.deposit);
    } catch (err) {
      if (msg) msg.textContent = err.message || "Request failed.";
    }
  };

  window.nxDepositRenderStep2 = function (payment, deposit) {
    const box = document.getElementById("nxDepositStep2");
    if (!box) return;

    box.innerHTML = `
      <h3>Step 2 — Send & Verify</h3>

      <div class="nx-field">
        <div class="nx-label">Network</div>
        <div class="nx-bold">${escapeHTML(payment.network_name || payment.network)}</div>
      </div>

      <div class="nx-field">
        <div class="nx-label">Amount to Send</div>
        <div class="nx-stat-value nx-gold">${money(payment.amount)} USDT</div>
      </div>

      <div class="nx-field">
        <div class="nx-label">Treasury Address</div>
        <div style="overflow-wrap:anywhere;color:var(--nx-gold-light);font-size:13px;font-weight:800">
          ${escapeHTML(payment.address)}
        </div>
        <button class="nx-btn nx-btn-secondary" style="margin-top:8px"
          data-action="copy-text" data-copy="${escapeHTML(payment.address)}">
          Copy Address
        </button>
      </div>

      <div class="nx-field" style="text-align:center">
        <div id="nxDepositQr"
          style="display:inline-block;background:#fff;padding:10px;border-radius:10px"></div>
      </div>

      <div class="nx-field">
        <div class="nx-label">Transaction Hash (TxID)</div>
        <input id="nxDepositTxid" class="nx-input" type="text"
          placeholder="Paste your transaction hash" />
      </div>

      <button type="button" class="nx-btn nx-btn-primary" style="width:100%"
        onclick="nxDepositSubmit()">
        Submit for Verification
      </button>

      <div id="nxDepositStep2Msg" class="nx-muted nx-small" style="margin-top:10px"></div>
    `;

    const qrBox = document.getElementById("nxDepositQr");

    if (qrBox && window.QRCode) {
      new QRCode(qrBox, {
        text: payment.address,
        width: 180,
        height: 180,
        correctLevel: QRCode.CorrectLevel.M
      });
    }
  };

  window.nxDepositSubmit = async function () {
    const st = window.__nxDeposit;
    const msg = document.getElementById("nxDepositStep2Msg");
    const txEl = document.getElementById("nxDepositTxid");
    const txid = ((txEl && txEl.value) || "").trim();

    if (!st.deposit) {
      if (msg) msg.textContent = "Create a deposit request first.";
      return;
    }

    if (!txid) {
      if (msg) msg.textContent = "Paste your transaction hash.";
      return;
    }

    if (msg) msg.textContent = "Verifying on blockchain... (few seconds)";

    try {
      const res = await apiPost("/deposits/" + st.deposit.id + "/submit", {
        transaction_hash: txid
      });

      if (!res || !res.success) {
        if (msg) msg.textContent = (res && res.message) || "Verification failed.";
        return;
      }

      if (res.status === "credited") {
        if (msg) {
          msg.innerHTML =
            '<span style="color:#4ade80;font-weight:800">' +
            "✅ Deposit verified and credited: " + money(res.coins) + " coins" +
            "</span>";
        }
      } else {
        if (msg) msg.textContent = res.message || ("Status: " + res.status);
      }
    } catch (err) {
      if (msg) msg.textContent = err.message || "Verification failed.";
    }
  };
   async function renderDeposit() {
    const cfg = await apiGet("/deposits/config").catch(() => ({ networks: [], minimum_deposit: 100 }));
    const networks = cfg.networks || [];
    const minimum = Number(cfg.minimum_deposit || 100);

    const list = await apiGet("/deposits").catch(() => ({}));
    const deposits = list.deposits || [];

    const DEPOSIT_APPS = [
      { name: "Binance",   color: "#F0B90B", initial: "B", time: "Instant – 3 minutes",  fee: "0%", limits: "10 – 100,000 USDT" },
      { name: "OKX",       color: "#111827", initial: "O", time: "Instant – 3 minutes",  fee: "0%", limits: "10 – 100,000 USDT" },
      { name: "Bybit",     color: "#F7A600", initial: "B", time: "Instant – 3 minutes",  fee: "0%", limits: "10 – 100,000 USDT" },
      { name: "KuCoin",    color: "#24AE8F", initial: "K", time: "Instant – 3 minutes",  fee: "0%", limits: "10 – 100,000 USDT" },
      { name: "NO WALLET", color: "#4F46E5", initial: "N", time: "Instant – 1 minute",   fee: "0%", limits: "1 – 1,000,000 USDT" }
    ];

    const appCards = DEPOSIT_APPS.map(a => `
      <div style="display:flex;gap:12px;padding:14px;border:1px solid #1e293b;border-radius:12px;margin-top:10px;align-items:flex-start">
        <div style="width:44px;height:44px;border-radius:10px;background:${a.color};display:flex;align-items:center;justify-content:center;font-weight:700;color:#fff;font-size:18px;flex:0 0 44px">${a.initial}</div>
        <div style="flex:1">
          <div style="font-weight:600;font-size:15px">${a.name}</div>
          <div class="nx-muted nx-small" style="margin-top:4px">Processing time: ${a.time}</div>
          <div class="nx-muted nx-small">Fee: ${a.fee}</div>
          <div class="nx-muted nx-small">Limits: ${a.limits}</div>
        </div>
      </div>
    `).join("");

    const addressCards = networks.map(n => `
      <div style="margin-top:12px;padding:12px;border:1px solid #1e293b;border-radius:10px">
        <div class="nx-label">${escapeHTML(n.name)} (${escapeHTML(n.code)})</div>
        <div style="word-break:break-all;font-family:monospace;margin-top:6px">${escapeHTML(n.address)}</div>
        <button class="nx-btn nx-btn-secondary" data-action="copy-text"
          data-copy="${escapeHTML(n.address)}" style="margin-top:8px">Copy Address</button>
      </div>
    `).join("");

    const options = networks.map(n =>
      `<option value="${escapeHTML(n.code)}">${escapeHTML(n.name)} — ${escapeHTML(n.token)}</option>`
    ).join("");

    const rows = deposits.map(d => tableRow([
      `#${d.id}`,
      money(d.amount ?? 0),
      escapeHTML(d.network || "—"),
      badge(d.status),
      shortDate(d.created_at)
    ]));

    return `
      ${pageHeading("Deposit", "Send USDT from any exchange or wallet, then paste your transaction hash.")}

      <div class="nx-card">
        <div class="nx-label" style="margin-bottom:4px">Deposit from any exchange or wallet</div>
        ${appCards}
      </div>

      <div class="nx-card" style="margin-top:17px">
        <div class="nx-label" style="margin-bottom:8px">Send USDT to this address</div>
        ${addressCards || emptyState("No deposit networks available.")}
        <p class="nx-muted nx-small" style="margin-top:12px;line-height:1.7">
          ⚠️ Send only USDT on the BEP20 (BSC) or TRC20 (TRON) network.<br>
          Sending on any other network will result in loss of funds.
        </p>
      </div>

      <div class="nx-card" style="margin-top:17px">
        <div class="nx-field">
          <label class="nx-label">Network</label>
          <select class="nx-input" id="dp-network">${options}</select>
        </div>

        <div class="nx-field">
          <label class="nx-label">Amount (USDT)</label>
          <input class="nx-input" id="dp-amount" type="number" min="${minimum}" step="1" placeholder="${minimum}">
        </div>

        <div class="nx-field">
          <label class="nx-label">Transaction Hash (TxID)</label>
          <input class="nx-input" id="dp-txid" placeholder="Paste the TxID from your wallet or exchange">
        </div>

        <button class="nx-btn nx-btn-primary" data-action="request-deposit">
          Submit Deposit
        </button>

        <p class="nx-muted nx-small" style="margin-top:12px">
          Minimum ${minimum} USDT. Coins are credited after blockchain confirmation.
        </p>
      </div>

      <div class="nx-card" style="margin-top:17px">
        <div class="nx-label" style="margin-bottom:12px">History</div>
        ${deposits.length ? `
          <div class="nx-table-wrap">
            <table class="nx-table">
              <thead><tr><th>ID</th><th>Amount</th><th>Network</th><th>Status</th><th>Date</th></tr></thead>
              <tbody>${rows.join("")}</tbody>
            </table>
          </div>
        ` : emptyState("No deposits yet.")}
      </div>
    `;
  }


  /* ==========================================================
     WITHDRAWALS
     ========================================================== */
  window.nxWithdrawPreview = function (value, feePercent) {
    const box = document.getElementById("withdrawPreview");
    if (!box) return;

    const amount = Number(value || 0);
    const pct = Number(feePercent || 0);

    if (!amount || amount <= 0) {
      box.innerHTML =
        '<div class="nx-muted nx-small">Enter an amount to see the fee breakdown</div>';
      return;
    }

    const fee = Math.round(amount * pct) / 100;
    const net = Math.round((amount - fee) * 100) / 100;

    box.innerHTML = `
      <div class="nx-label">Amount</div>
      <div class="nx-bold">${amount.toFixed(2)} USDT</div>

      <div class="nx-label" style="margin-top:10px">Fee (${pct}%)</div>
      <div class="nx-bold">- ${fee.toFixed(2)} USDT</div>

      <div class="nx-label" style="margin-top:10px">You Receive</div>
      <div class="nx-stat-value nx-gold">${net.toFixed(2)} USDT</div>
    `;
  };
   async function renderWithdraw() {
    const walletRes = await apiGet("/wallet").catch(() => ({}));
    const wallet = walletRes.wallet || walletRes;
    const list = await apiGet("/withdrawals").catch(() => ({}));
    const withdrawals = list.withdrawals || [];
    const balance = Number(wallet.balance ?? wallet.available_balance ?? 0);

    const rows = withdrawals.map(w => tableRow([
      `#${w.id}`,
      money(w.amount),
       escapeHTML(w.wallet_address || w.address || "—"),

      badge(w.status),
      new Date(w.created_at).toLocaleDateString()
    ]));

    return `
      ${pageHeading("Withdraw", "Request a payout to your account.")}

      <div class="nx-card">
        <div class="nx-label">Available Balance</div>
        <div class="nx-amount">${money(balance)}</div>

        <div class="nx-field">
          <label class="nx-label">Amount</label>
         <input class="nx-input" id="wd-amount" type="number" min="30" step="1" placeholder="30">
        </div>

              <div class="nx-field">
          <label class="nx-label">USDT Wallet Address (BEP20 / TRC20)</label>
          <input class="nx-input" id="wd-address" placeholder="0x... or T...">
        </div>


        <button class="nx-btn nx-btn-primary" data-action="request-withdrawal">
          Request Withdrawal
        </button>

        <p class="nx-muted nx-small" style="margin-top:12px">
         Minimum 30. Reviewed within 24 hours.
        </p>
      </div>

      <div class="nx-card" style="margin-top:17px">
        <div class="nx-label" style="margin-bottom:12px">History</div>
        ${withdrawals.length ? `
          <div class="nx-table-wrap">
            <table class="nx-table">
              <thead><tr><th>ID</th><th>Amount</th><th>Method</th><th>Status</th><th>Date</th></tr></thead>
              <tbody>${rows.join("")}</tbody>
            </table>
          </div>
        ` : emptyState("No withdrawals yet.")}
      </div>
    `;
  }
  async function renderWithdrawals() {
    const result = await apiGet("/withdrawals");
    const withdrawals = result.withdrawals || [];

        const rows = withdrawals.map(item => tableRow([
      escapeHTML(item.id),
      money(item.amount_coins ?? item.amount ?? 0),
      money(item.fee_amount ?? 0),
      money(item.net_amount ?? 0),
      escapeHTML(item.wallet_address || item.address || "—"),
      badge(item.status),
      shortDate(item.created_at),
      escapeHTML(item.transaction_hash || "—")
    ]));

    return `
      ${pageHeading("Withdrawal History", "Track your withdrawal requests.",
        `<button class="nx-btn nx-btn-primary" data-page="withdraw">＋ New Withdrawal</button>`)}
      <div class="nx-card">
        ${tableHTML(
             ["ID", "Amount", "Fee", "Net", "Wallet Address", "Status", "Date", "Payment TX"],

          rows,
          "No withdrawal requests found."
        )}
      </div>
    `;
  }

  async function renderTransactions() {
    const result = await apiGet("/transactions");
    const transactions = result.transactions || [];

    const sum = (pred) => transactions
      .filter(pred)
      .reduce((a, t) => a + Number(t.amount || 0), 0);

    const isDeposit = t => String(t.type || "").toLowerCase().includes("deposit");
    const isWithdraw = t => String(t.type || "").toLowerCase().includes("withdraw");
    const isReward = t => /reward|bonus|earning|commission/i.test(String(t.type || ""));

    const totalDeposit = sum(isDeposit);
    const totalWithdraw = sum(isWithdraw);
    const totalReward = sum(isReward);

    const rows = transactions.map(item => tableRow([
      escapeHTML(item.id),
      escapeHTML(formatStatus(item.type || "Transaction")),
      money(item.amount),
      escapeHTML(item.description || "—"),
      badge(item.status || "completed"),
      shortDate(item.created_at)
    ]));

    return `
      ${pageHeading("Reports", "Your income and transaction history.")}

      <div class="nx-grid">
        ${statCard("Total Transactions", number(transactions.length, 0), "All records", "⇄")}
        ${statCard("Total Deposits", money(totalDeposit), "Deposit report", "＋")}
        ${statCard("Total Withdrawals", money(totalWithdraw), "Withdrawal report", "↗")}
        ${statCard("Total Rewards", money(totalReward), "Reward history", "✦")}
      </div>

      <div class="nx-card" style="margin-top:17px">
        ${pageHeading("Transaction History")}
        ${tableHTML(
          ["ID", "Type", "Amount", "Description", "Status", "Date"],
          rows,
          "No transactions available."
        )}
      </div>
    `;
  }


  /* ==========================================================
     MARKETPLACE
     ========================================================== */

  function safeImageURL(value) {
    if (!value) return "";
    try {
      const url = new URL(String(value));
      if (url.protocol !== "https:" && url.protocol !== "http:") return "";
      return url.href;
    } catch {
      return "";
    }
  }

  function nftImage(item) {
    const imageURL = safeImageURL(item.image_url || item.image);

    if (!imageURL) {
      return `
        <div style="height:190px;display:grid;place-items:center;
          background:linear-gradient(135deg,#1a2638,#101722);
          color:var(--nx-gold);font-size:55px;">◇</div>
      `;
    }

    return `
      <img src="${escapeHTML(imageURL)}" alt="${escapeHTML(item.title || "NFT")}"
        loading="lazy" style="width:100%;height:190px;object-fit:cover;display:block">
    `;
  }

  async function renderMarketplace() {
    const result = await apiGet("/nfts");
    const nfts = result.nfts || [];

    const cards = nfts.map(item => {
      const title = item.title || "Untitled NFT";
      const description = item.description || "No description provided.";
      const price = Number(item.price ?? 0);

      const ownNFT =
        item.owner_id != null &&
        state.user?.id != null &&
        String(item.owner_id) === String(state.user.id);

      return `
        <div class="nx-card" style="padding:0;overflow:hidden">
          ${nftImage(item)}
          <div style="padding:17px">
            <div style="font-size:15px;font-weight:900;margin-bottom:8px">
              ${escapeHTML(title)}
            </div>
            <div class="nx-muted nx-small" style="min-height:38px;line-height:1.6;overflow-wrap:anywhere">
              ${escapeHTML(description)}
            </div>
            <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;margin:17px 0">
              <div>
                <div class="nx-muted nx-small">Price</div>
                <div class="nx-gold nx-bold">${money(price)} Coins</div>
              </div>
              <div class="nx-muted nx-small">
                ${escapeHTML(item.seller_name || "NFT Seller")}
              </div>
            </div>
            ${ownNFT
              ? `<button class="nx-btn nx-btn-secondary" disabled style="width:100%">Your Listing</button>`
              : `<button class="nx-btn nx-btn-primary" style="width:100%"
                   data-action="buy-nft" data-id="${escapeHTML(item.id)}"
                   data-title="${escapeHTML(title)}" data-price="${escapeHTML(price)}">
                   Buy NFT
                 </button>`}
          </div>
        </div>
      `;
    }).join("");

    return `
      ${pageHeading("NFT Marketplace",
        "Explore available listings and purchase using your coin balance.",
        `<button class="nx-btn nx-btn-primary" data-page="create">＋ Create NFT</button>`)}

      <div class="nx-card" style="margin-bottom:18px">
        <div class="nx-muted nx-small" style="line-height:1.8">
          Purchases use your internal coin balance. The platform fee is currently
          ${number(state.config.platform_fee_percent ?? 3, 2)}%, paid by the seller.
        </div>
      </div>

      ${nfts.length
        ? `<div class="nx-grid" style="grid-template-columns:repeat(auto-fill,minmax(230px,1fr))">${cards}</div>`
        : `<div class="nx-card">${emptyState("No NFTs are currently listed in the marketplace.", "◇")}</div>`}
    `;
  }

  async function renderCreateNFT() {
    return `
      ${pageHeading("Create NFT Listing", "Submit a digital collectible listing to the marketplace.")}

      <div class="nx-grid-2">
        <div class="nx-card">
          <h3>NFT Details</h3>
          <form data-form="create-nft">
            ${field("NFT Title", "title", "text", "Enter NFT title")}
            ${textareaField("Description", "description", "Describe your NFT", false)}
            ${field("Image URL (Optional)", "image_url", "url",
              "https://example.com/image.jpg", false)}
            ${field("Price (Coins)", "price", "number", "Enter your asking price", true,
              'min="0.01" step="0.01"')}
            <button type="submit" class="nx-btn nx-btn-primary" style="width:100%">
              Create NFT Listing
            </button>
          </form>
        </div>

        <div class="nx-card">
          ${pageHeading("Listing Information")}
          <p class="nx-muted nx-small" style="line-height:1.9">
            • Your listing is submitted to the backend.<br>
            • An image URL is optional.<br>
            • If supplied, it must use HTTP or HTTPS.<br>
            • The price is in platform coins.<br>
            • There is no image upload endpoint.
          </p>
          <div style="margin-top:20px">
            <span class="nx-label">Marketplace Fee</span>
            <div class="nx-stat-value nx-gold" style="font-size:21px">
              ${number(state.config.platform_fee_percent ?? 3, 2)}%
            </div>
            <div class="nx-muted nx-small">Paid by the seller on each sale.</div>
          </div>
        </div>
      </div>
    `;
  }

  async function renderOrders() {
    const result = await apiGet("/orders");
    const orders = result.orders || [];

    const rows = orders.map(item => {
      const isBuyer = String(item.buyer_id) === String(state.user?.id);
      const otherParty = isBuyer
        ? item.seller_name || item.seller_email || "—"
        : item.buyer_name || item.buyer_email || "—";

      return tableRow([
        escapeHTML(item.id),
        escapeHTML(item.nft_title || "NFT"),
        money(item.amount ?? 0),
        money(item.platform_fee ?? 0),
        escapeHTML(otherParty),
        escapeHTML(isBuyer ? "Bought" : "Sold"),
        badge(item.status || "completed"),
        shortDate(item.created_at)
      ]);
    });

    return `
      ${pageHeading("My Orders", "Review your marketplace order history.",
        `<button class="nx-btn nx-btn-secondary" data-page="marketplace">Open Marketplace</button>`)}
      <div class="nx-card">
        ${tableHTML(
          ["Order ID", "NFT", "Amount", "Fee", "Other Party", "Side", "Status", "Date"],
          rows,
          "You do not have any marketplace orders yet."
        )}
      </div>
    `;
  }

  /* ==========================================================
     REFERRALS
     ========================================================== */

  async function renderReferrals() {
       const result = await apiGet("/referrals");
    const tree = await apiGet("/referrals/tree").catch(() => ({ tree: [] }));

    const campaignData = await apiGet("/campaigns/my-rewards")
      .catch(() => ({ campaign: null, tiers: [], totals: {} }));


    const membership = result.membership || {};
    const piggy = result.piggy_bank || {};
         const progressData = await apiGet("/membership").catch(() => ({}));
    const nextLevel = (progressData && progressData.next) || null;
    const prog = (progressData && progressData.progress) || {};

    const refsPct = nextLevel && Number(nextLevel.required_direct) > 0
      ? Math.min(100, (Number(prog.direct_referrals || 0) / Number(nextLevel.required_direct)) * 100)
      : 100;

    const volPct = nextLevel && Number(nextLevel.required_volume) > 0
      ? Math.min(100, (Number(prog.team_volume || 0) / Number(nextLevel.required_volume)) * 100)
      : 100;

    const members = tree.tree || [];

      const rows = members.map(item =>
      tableRow([
        escapeHTML(item.name || "Member"),
        escapeHTML(item.email || "—"),
        `<span class="nx-badge nx-badge-neutral">Gen ${escapeHTML(item.generation)}</span>`,
        badge(item.status || "active"),
        shortDate(item.created_at)
      ])
    );
         console.log("CAMPAIGN DATA:", campaignData);

    const campaign = campaignData.campaign;
    const campaignTiers = campaignData.tiers || [];
    const campaignTotals = campaignData.totals || {};

    const campaignCard = campaign ? `
      <div class="nx-card" style="margin-top:18px">
        ${pageHeading("🎯 Special Campaign", "Referral activation rewards.")}

        <div class="nx-muted nx-small" style="margin-bottom:14px">
          ${shortDate(campaign.starts_at)} → ${shortDate(campaign.ends_at)}
        </div>

        <div class="nx-table-wrap">
          <table class="nx-table">
            <thead>
              <tr>
                <th>Your referral's first deposit</th>
                <th>You earn</th>
              </tr>
            </thead>
            <tbody>
              ${campaignTiers.map(t => `
                <tr>
                  <td>${money(t.min_funding)} USDT</td>
                  <td><strong class="nx-gold">${money(t.bonus_amount)} USDT</strong></td>
                </tr>
              `).join("")}
            </tbody>
          </table>
        </div>

        <div class="nx-grid" style="margin-top:16px">
          ${statCard("Pending", money(campaignTotals.pending), "Awaiting approval", "⏳")}
          ${statCard("Paid", money(campaignTotals.paid), "Credited to wallet", "✓")}
        </div>
      </div>
    ` : "";

    return `
      ${pageHeading(
        "Referral Center",
        "Share your link, track 3 generations and watch your rewards grow."
      )}

      <div class="nx-grid">
        ${statCard("Generation A", number(result.generation_a, 0), "Direct referrals", "①")}
        ${statCard("Generation B", number(result.generation_b, 0), "Level 2 referrals", "②")}
        ${statCard("Generation C", number(result.generation_c, 0), "Level 3 referrals", "③")}
        ${statCard("Total Team", number(result.total_referrals, 0), "All generations", "♧")}
      </div>

      <div class="nx-grid" style="margin-top:17px">
        ${statCard("Pending", money(result.commission_pending), "Awaiting admin approval", "⏳")}
        ${statCard("Approved", money(result.commission_approved), "Approved, not paid", "✓")}
        ${statCard("Paid", money(result.commission_paid), "Credited to wallet", "◈")}
        ${statCard(
          "Rewards",
          result.rewards_enabled ? "Enabled" : "Disabled",
          "Program status",
          "－"
        )}
      </div>

      <div class="nx-grid-2" style="margin-top:18px">
        <div class="nx-card">
          ${pageHeading("Your Membership")}
          <div class="nx-stat-value nx-gold" style="font-size:26px">
            ${escapeHTML(membership.name || "LV1")}
          </div>
          <div class="nx-muted nx-small" style="margin-bottom:16px">
            Level ${number(membership.level, 0)} of 6
                      ${nextLevel ? `
            <div style="margin-top:16px">
              <div class="nx-label">Next Level: ${escapeHTML(nextLevel.name || "")}</div>

              <div class="nx-small" style="margin-top:10px">
                Direct referrals
                <strong>${number(prog.direct_referrals, 0)}</strong>
                / ${number(nextLevel.required_direct, 0)}
              </div>
              <div style="height:6px;border-radius:4px;background:rgba(255,255,255,.08);margin-top:6px">
                <div style="height:6px;border-radius:4px;width:${refsPct}%;
                  background:linear-gradient(90deg,#FFDA78,#BD8524)"></div>
              </div>

              <div class="nx-small" style="margin-top:12px">
                Team volume
                <strong>${money(prog.team_volume)}</strong>
                / ${money(nextLevel.required_volume)}
              </div>
              <div style="height:6px;border-radius:4px;background:rgba(255,255,255,.08);margin-top:6px">
                <div style="height:6px;border-radius:4px;width:${volPct}%;
                  background:linear-gradient(90deg,#22D3EE,#0E7490)"></div>
              </div>
            </div>
          ` : `
            <div class="nx-muted nx-small" style="margin-top:16px">
              Maximum level reached.
            </div>
          `}

          </div>
          <div class="nx-field">
            <div class="nx-label">Commission Rates</div>
            <div class="nx-small" style="line-height:2">
              A (Direct): <strong class="nx-gold">${number(membership.direct_percent, 2)}%</strong><br>
              B (Indirect): <strong class="nx-gold">${number(membership.indirect_percent, 2)}%</strong><br>
              C (Third): <strong class="nx-gold">${number(membership.third_percent, 2)}%</strong>
            </div>
          </div>
        </div>

        <div class="nx-card">
          ${pageHeading("Piggy Bank")}
          <div class="nx-stat-value nx-gold" style="font-size:26px">
            ${money(piggy.locked_balance)}
            <span class="nx-small nx-muted">locked</span>
          </div>
          <div class="nx-muted nx-small" style="margin-bottom:16px">
            Unlocked: ${money(piggy.unlocked_balance)} coins
          </div>
          <div class="nx-field">
            <div class="nx-label">Lifetime</div>
            <div class="nx-small" style="line-height:2">
              Total accrued: <strong>${money(piggy.total_accrued)}</strong><br>
              Total released: <strong>${money(piggy.total_released)}</strong>
            </div>
          </div>
          <p class="nx-muted nx-small" style="line-height:1.7">
            Locked coins unlock when you upgrade your membership level.
          </p>
        </div>
      </div>

      <div class="nx-card" style="margin-top:18px">
        ${pageHeading("Your Referral Code")}
        <div class="nx-stat-value nx-gold" style="font-size:24px">
          ${escapeHTML(result.referral_code || "Not available")}
        </div>
        <div class="nx-field" style="margin-top:20px">
          <label class="nx-label">Your Referral Link</label>
          <input class="nx-input" id="nx-referral-link"
            value="${escapeHTML(result.referral_link || "")}" readonly>
               <div style="display:flex;gap:10px;flex-wrap:wrap">
          <button class="nx-btn nx-btn-primary" data-action="copy-referral">Copy Link</button>
               <button class="nx-btn nx-btn-primary" data-action="share-referral">Share Link</button>

        </div>

      </div>

      

      <div class="nx-card" style="margin-top:18px">
        ${pageHeading("Your Team", "Members across all 3 generations.")}

        ${rows.length
          ? `<div class="nx-table-wrap">
               <table class="nx-table">
                 <thead>
                   <tr>
                     <th>Name</th><th>Email</th><th>Generation</th>
                     <th>Status</th><th>Joined</th>
                   </tr>
                 </thead>
                 <tbody>${rows.join("")}</tbody>
               </table>
             </div>`
          : emptyState("No referrals yet", "Share your link to start building your team.")}
      </div>
    `;
  }
  async function renderAdminReferrals() {
    if (!requireAdmin()) return "";

    const result = await apiGet("/admin/referrals/pending");
    const pending = result.pending || [];

    const rows = pending.map(item =>
      tableRow([
        escapeHTML(item.earner_name || item.earner_email || "—"),
        `<span class="nx-badge nx-badge-neutral">Gen ${escapeHTML(item.generation)}</span>`,
        `${number(item.percent, 2)}%`,
        money(item.amount),
        shortDate(item.created_at),
        `<div style="display:flex;gap:6px">
           <button class="nx-btn nx-btn-primary"
             style="padding:6px 12px;font-size:12px"
             data-action="approve-commission" data-id="${item.id}">Approve</button>
           <button class="nx-btn nx-btn-secondary"
             style="padding:6px 12px;font-size:12px"
             data-action="reject-commission" data-id="${item.id}">Reject</button>
         </div>`
      ])
    );

    return `
      ${pageHeading("Referral Approvals", "Approve or reject pending commissions.")}
      <div class="nx-card">
        ${rows.length
          ? `<div class="nx-table-wrap">
               <table class="nx-table">
                 <thead>
                   <tr>
                     <th>Earner</th><th>Gen</th><th>Rate</th>
                     <th>Amount</th><th>Date</th><th>Action</th>
                   </tr>
                 </thead>
                 <tbody>${rows.join("")}</tbody>
               </table>
             </div>`
          : emptyState("No pending commissions", "All commissions have been processed.")}
      </div>
    `;
  }
     async function renderAdminDeposits() {
    if (!requireAdmin()) return "";

    const result = await apiGet("/admin/deposits?status=pending");
    const list = result.deposits || [];

    const rows = list.map(d => tableRow([
      `#${d.id}`,
      escapeHTML(d.email || ""),
      money(d.amount),
      escapeHTML(d.method || ""),
      escapeHTML(d.reference || "—"),
      badge(d.status),
      d.status === "pending" ? `
        <button class="nx-btn nx-btn-primary" style="padding:6px 10px;font-size:12px"
          data-action="approve-deposit" data-id="${d.id}">Approve</button>
        <button class="nx-btn nx-btn-secondary" style="padding:6px 10px;font-size:12px"
          data-action="reject-deposit" data-id="${d.id}">Reject</button>
      ` : "—"
    ]));

    return `
      ${pageHeading("Deposits", "Verify and credit user deposits.")}

      <div class="nx-card">
        ${list.length ? `
          <div class="nx-table-wrap">
            <table class="nx-table">
              <thead>
                <tr><th>ID</th><th>User</th><th>Amount</th><th>Method</th>
                    <th>Reference</th><th>Status</th><th></th></tr>
              </thead>
              <tbody>${rows.join("")}</tbody>
            </table>
          </div>
        ` : emptyState("No pending deposits.")}
      </div>
    `;
  }

     async function renderAdminWithdrawals() {
    if (!requireAdmin()) return "";

    const status = adminWithdrawStatus;
    const result = await apiGet(`/admin/withdrawals?status=${status}`);
    const list = result.withdrawals || [];

    const rows = list.map(w => tableRow([
      `#${w.id}`,
      escapeHTML(w.email || ""),
      money(w.amount),
      escapeHTML(w.method || ""),
      `${escapeHTML(w.account_name || "")}<br>
       <span class="nx-muted nx-small">${escapeHTML(w.account_number || "")}</span>`,
      badge(w.status),
      w.status === "pending" ? `
        <button class="nx-btn nx-btn-primary" style="padding:6px 10px;font-size:12px"
          data-action="approve-withdrawal" data-id="${w.id}">Approve</button>
        <button class="nx-btn nx-btn-secondary" style="padding:6px 10px;font-size:12px"
          data-action="reject-withdrawal" data-id="${w.id}">Reject</button>
      ` : "—"
    ]));

    return `
      ${pageHeading("Withdrawals", "Review and approve payout requests.")}

      <div class="nx-card">
        <div style="display:flex;gap:8px;margin-bottom:14px;flex-wrap:wrap">
          ${["pending", "approved", "rejected", "all"].map(s => `
            <button class="nx-btn ${s === status ? "nx-btn-primary" : "nx-btn-secondary"}"
              style="padding:6px 14px;font-size:12px"
              data-action="filter-withdrawals" data-id="${s}">${s}</button>
          `).join("")}
        </div>

        ${list.length ? `
          <div class="nx-table-wrap">
            <table class="nx-table">
              <thead>
                <tr>
                  <th>ID</th><th>User</th><th>Amount</th><th>Method</th>
                  <th>Account</th><th>Status</th><th></th>
                </tr>
              </thead>
              <tbody>${rows.join("")}</tbody>
            </table>
          </div>
        ` : emptyState("No withdrawals.")}
      </div>
    `;
  }

   async function renderAdminMembership() {
    if (!requireAdmin()) return "";

    const result = await apiGet("/admin/membership-levels");
    const levels = result.levels || [];

    const rows = levels.map(item => {
      const lvl = Number(item.level);

      const input = (field, value, step) =>
        `<input class="nx-input" id="lvl-${lvl}-${field}" type="number"
           min="0" step="${step}" value="${Number(value || 0)}"
           style="padding:6px 8px;font-size:12px;min-width:72px">`;

      return tableRow([
        `<strong>${escapeHTML(item.name)}</strong>`,
        input("direct", item.direct_percent, "0.01"),
        input("indirect", item.indirect_percent, "0.01"),
        input("third", item.third_percent, "0.01"),
        input("piggy", item.piggy_accrual_percent, "0.01"),
        input("release", item.piggy_release_percent, "1"),
        input("refs", item.required_direct, "1"),
        input("volume", item.required_volume, "1"),
        `<button class="nx-btn nx-btn-primary"
           style="padding:6px 12px;font-size:12px"
           data-action="save-level" data-id="${lvl}">Save</button>`
      ]);
    });

    return `
      ${pageHeading("Membership Levels",
        "Edit commission rates and upgrade requirements for LV1 to LV6.")}

      <div class="nx-card">
        <div class="nx-table-wrap">
          <table class="nx-table">
            <thead>
              <tr>
                <th>Level</th><th>A %</th><th>B %</th><th>C %</th>
                <th>Piggy %</th><th>Release %</th>
                <th>Refs</th><th>Volume</th><th></th>
              </tr>
            </thead>
            <tbody>${rows.join("")}</tbody>
          </table>
        </div>
      </div>

      <div class="nx-card" style="margin-top:17px">
        <p class="nx-muted nx-small" style="line-height:1.8">
          A + B + C total must stay below the marketplace fee (3%) to remain
          sustainable. Changes apply to new commissions only.
        </p>
        <button class="nx-btn nx-btn-secondary" style="margin-top:12px"
          data-action="evaluate-all-upgrades">
          Re-check All Users for Upgrades
        </button>
      </div>
    `;
  }
    window.nxAdminSaveNetwork = async function (code) {
    const addrEl = document.getElementById("nx-net-addr-" + code);
    const enEl = document.getElementById("nx-net-enabled-" + code);
    const confEl = document.getElementById("nx-net-conf-" + code);
    const msgEl = document.getElementById("nx-net-msg-" + code);

    const treasury_address = ((addrEl && addrEl.value) || "").trim();
    const is_enabled = !!(enEl && enEl.checked);
    const confirmations_required = Number(confEl && confEl.value);

    if (!treasury_address) {
      if (msgEl) msgEl.textContent = "Address required.";
      return;
    }

    if (msgEl) msgEl.textContent = "Saving...";

    try {
      const res = await apiPatch("/admin/networks/" + code, {
        treasury_address: treasury_address,
        is_enabled: is_enabled,
        confirmations_required: confirmations_required
      });

      if (!res || !res.success) {
        if (msgEl) msgEl.textContent = (res && res.message) || "Save failed.";
        return;
      }

      if (msgEl) {
        msgEl.innerHTML =
          '<span style="color:#4ade80;font-weight:800">✅ Saved</span>';
      }
    } catch (err) {
      if (msgEl) msgEl.textContent = err.message || "Save failed.";
    }
  };
  window.nxAdminReviewReward = async function (id, action) {
    const msgEl = document.getElementById("nx-reward-msg-" + id);
    if (msgEl) msgEl.textContent = "Processing...";

    try {
      const res = await apiPatch(
        "/admin/campaign-rewards/" + id + "/review",
        { action: action }
      );

      if (!res || !res.success) {
        if (msgEl) msgEl.textContent = (res && res.message) || "Failed.";
        return;
      }

      if (msgEl) {
        msgEl.innerHTML =
          '<span style="color:#4ade80;font-weight:800">✅ ' +
          (action === "approve" ? "Approved" : "Rejected") +
          "</span>";
      }

      setTimeout(function () { location.reload(); }, 900);
    } catch (err) {
      if (msgEl) msgEl.textContent = err.message || "Failed.";
    }
  };
  window.nxAdminSaveDailyClaims = async function () {
    const enEl = document.getElementById("nx-daily-enabled");
    const coinsEl = document.getElementById("nx-daily-coins");
    const msgEl = document.getElementById("nx-daily-msg");

    const enabled = !!(enEl && enEl.checked);
    const coins = Number(coinsEl && coinsEl.value);

    if (!Number.isFinite(coins) || coins < 0) {
      if (msgEl) msgEl.textContent = "Enter a valid amount.";
      return;
    }

    if (msgEl) msgEl.textContent = "Saving...";

    try {
      const res = await apiPatch("/admin/daily-claims", {
        enabled: enabled,
        coins: coins
      });

      if (!res || !res.success) {
        if (msgEl) msgEl.textContent = (res && res.message) || "Save failed.";
        return;
      }

      if (msgEl) {
        msgEl.innerHTML =
          '<span style="color:#4ade80;font-weight:800">✅ Saved</span>';
      }
    } catch (err) {
      if (msgEl) msgEl.textContent = err.message || "Save failed.";
    }
  };

  async function renderAdminDailyClaims() {
    if (!requireAdmin()) return "";

    const result = await apiGet("/admin/daily-claims");
    const stats = result.stats || {};
    const recent = result.recent || [];

    const rows = recent.map(r =>
      tableRow([
        escapeHTML(r.email || r.user_id),
        money(r.amount),
        shortDate(r.claim_date),
        shortDate(r.created_at)
      ])
    );

    return `
      ${pageHeading("Daily Claims", "Configure and monitor daily earning rewards.")}

      <div class="nx-card">
        ${pageHeading("Settings")}

        <div class="nx-field">
          <label class="nx-label" style="display:flex;align-items:center;gap:8px">
            <input type="checkbox" id="nx-daily-enabled"
              ${result.enabled ? "checked" : ""} />
            Enable daily claims
          </label>
        </div>

        <div class="nx-field">
          <label class="nx-label">Coins per claim</label>
          <input class="nx-input" id="nx-daily-coins" type="number"
            min="0" step="0.01" value="${Number(result.coins || 0)}" />
        </div>

        <button class="nx-btn nx-btn-primary" onclick="nxAdminSaveDailyClaims()">
          Save Settings
        </button>

        <div id="nx-daily-msg" class="nx-muted nx-small" style="margin-top:10px"></div>
      </div>

      <div class="nx-grid" style="margin-top:18px">
        ${statCard("Total Claims", number(stats.total, 0), "All time", "◈")}
        ${statCard("Total Paid", money(stats.totalPaid), "Coins distributed", "✓")}
      </div>

      <div class="nx-card" style="margin-top:18px">
        ${pageHeading("Recent Claims")}
        ${rows.length
          ? tableHTML(["User", "Amount", "Claim Date", "Created"], rows, "")
          : emptyState("No claims yet", "Claims will appear here.")}
      </div>
    `;
  }
  /* ---------- USER REWARDS ---------- */

  window.nxClaimDaily = async function () {
    const msgEl = document.getElementById("nx-daily-claim-msg");
    if (msgEl) msgEl.textContent = "Claiming...";

    try {
      const res = await apiPost("/daily-claim", {});
      if (!res || !res.success) {
        if (msgEl) msgEl.textContent = (res && res.message) || "Claim failed.";
        return;
      }
      if (msgEl) {
        msgEl.innerHTML = '<span style="color:#4ade80;font-weight:800">✅ ' +
          money(res.coins) + " coins claimed</span>";
      }
      setTimeout(function () { location.reload(); }, 900);
    } catch (err) {
      if (msgEl) msgEl.textContent = err.message || "Claim failed.";
    }
  };

  window.nxOpenBlindBox = async function (boxId) {
    const msgEl = document.getElementById("nx-box-msg-" + boxId);
    if (msgEl) msgEl.textContent = "Opening...";

    try {
      const res = await apiPost("/blind-boxes/" + boxId + "/open", {});
      if (!res || !res.success) {
        if (msgEl) msgEl.textContent = (res && res.message) || "Open failed.";
        return;
      }
      if (msgEl) {
        msgEl.innerHTML = '<span style="color:#4ade80;font-weight:800">🎁 ' +
          escapeHTML(res.prizeLabel) + " — " + money(res.rewardCoins) + " coins</span>";
      }
      setTimeout(function () { location.reload(); }, 1500);
    } catch (err) {
      if (msgEl) msgEl.textContent = err.message || "Open failed.";
    }
  };

  async function renderRewards() {
    const claimRes = await apiGet("/daily-claim/status").catch(() => ({}));
    const boxRes = await apiGet("/blind-boxes").catch(() => ({}));

    const boxes = boxRes.boxes || [];
    const history = boxRes.history || [];

    const claimCard = `
      <div class="nx-card">
        ${pageHeading("💰 Daily Earning", "Claim your daily reward.")}
        ${!claimRes.enabled
          ? `<p class="nx-muted nx-small">Daily claims are currently disabled.</p>`
          : !claimRes.eligible
            ? `<p class="nx-muted nx-small">You need at least one approved deposit to claim daily rewards.</p>`
            : claimRes.claimedToday
              ? `<p class="nx-muted nx-small">✅ Already claimed today (${money(claimRes.lastClaimAmount)} coins). Come back tomorrow.</p>`
              : `<div class="nx-stat-value nx-gold" style="font-size:32px">
                   ${money(claimRes.coins)} <span class="nx-small nx-muted">coins</span>
                 </div>
                 <button class="nx-btn nx-btn-primary" style="width:100%;margin-top:16px"
                   onclick="nxClaimDaily()">Claim Now</button>
                 <div id="nx-daily-claim-msg" class="nx-muted nx-small" style="margin-top:10px"></div>`}
      </div>
    `;

    const boxCards = boxes.map(b => `
      <div class="nx-card">
        <h3>${escapeHTML(b.name)}</h3>
        <p class="nx-muted nx-small">${escapeHTML(b.description || "")}</p>
        <div class="nx-stat-value nx-gold" style="font-size:22px;margin-top:12px">
          ${money(b.price_coins)} <span class="nx-small nx-muted">coins</span>
        </div>
        <button class="nx-btn nx-btn-primary" style="width:100%;margin-top:14px"
          onclick="nxOpenBlindBox(${b.id})">Open Box</button>
        <div id="nx-box-msg-${b.id}" class="nx-muted nx-small" style="margin-top:10px"></div>
      </div>
    `).join("");

    const historyRows = history.map(h =>
      tableRow([
        escapeHTML(h.box_name || "—"),
        money(h.reward_coins),
        shortDate(h.created_at)
      ])
    );

    return `
      ${pageHeading("Rewards", "Daily earnings and blind boxes.")}

      <div class="nx-grid-2">
        ${claimCard}
        <div class="nx-card">
          ${pageHeading("🎁 Blind Boxes")}
          ${!boxRes.enabled
            ? `<p class="nx-muted nx-small">Blind boxes are currently disabled.</p>`
            : boxes.length
              ? `<p class="nx-muted nx-small">Choose a box below.</p>`
              : `<p class="nx-muted nx-small">No boxes available yet.</p>`}
        </div>
      </div>

      ${boxRes.enabled && boxes.length
        ? `<div class="nx-grid" style="margin-top:18px">${boxCards}</div>`
        : ""}

      <div class="nx-card" style="margin-top:18px">
        ${pageHeading("Recent Opens")}
        ${historyRows.length
          ? tableHTML(["Box", "Reward", "Date"], historyRows, "")
          : emptyState("No boxes opened yet", "Open a blind box to see your rewards.")}
      </div>
    `;
  }

  /* ---------- ADMIN BLIND BOXES ---------- */

  window.nxAdminToggleBlindBoxes = async function () {
    const el = document.getElementById("nx-box-enabled");
    const msgEl = document.getElementById("nx-box-settings-msg");
    const enabled = !!(el && el.checked);
    if (msgEl) msgEl.textContent = "Saving...";

    try {
      const res = await apiPatch("/admin/blind-boxes/settings", { enabled: enabled });
      if (!res || !res.success) {
        if (msgEl) msgEl.textContent = "Save failed.";
        return;
      }
      if (msgEl) msgEl.innerHTML = '<span style="color:#4ade80;font-weight:800">✅ Saved</span>';
    } catch (err) {
      if (msgEl) msgEl.textContent = err.message || "Save failed.";
    }
  };

  window.nxAdminCreateBox = async function () {
    const nameEl = document.getElementById("nx-box-name");
    const descEl = document.getElementById("nx-box-desc");
    const priceEl = document.getElementById("nx-box-price");
    const msgEl = document.getElementById("nx-box-create-msg");

    const name = ((nameEl && nameEl.value) || "").trim();
    const price = Number(priceEl && priceEl.value);

    if (!name) { if (msgEl) msgEl.textContent = "Name required."; return; }
    if (!Number.isFinite(price) || price < 0) { if (msgEl) msgEl.textContent = "Invalid price."; return; }
    if (msgEl) msgEl.textContent = "Creating...";

    try {
      const res = await apiPost("/admin/blind-boxes", {
        name: name,
        description: ((descEl && descEl.value) || "").trim(),
        price_coins: price
      });
      if (!res || !res.success) {
        if (msgEl) msgEl.textContent = (res && res.message) || "Create failed.";
        return;
      }
      setTimeout(function () { location.reload(); }, 700);
    } catch (err) {
      if (msgEl) msgEl.textContent = err.message || "Create failed.";
    }
  };

  window.nxAdminAddPrize = async function (boxId) {
    const labelEl = document.getElementById("nx-prize-label-" + boxId);
    const weightEl = document.getElementById("nx-prize-weight-" + boxId);
    const rewardEl = document.getElementById("nx-prize-reward-" + boxId);
    const msgEl = document.getElementById("nx-prize-msg-" + boxId);

    const label = ((labelEl && labelEl.value) || "").trim();
    const weight = Number(weightEl && weightEl.value);
    const reward = Number(rewardEl && rewardEl.value);

    if (!label) { if (msgEl) msgEl.textContent = "Label required."; return; }
    if (!Number.isFinite(weight) || weight <= 0) { if (msgEl) msgEl.textContent = "Weight must be > 0."; return; }
    if (!Number.isFinite(reward) || reward < 0) { if (msgEl) msgEl.textContent = "Invalid reward."; return; }
    if (msgEl) msgEl.textContent = "Adding...";

    try {
      const res = await apiPost("/admin/blind-boxes/" + boxId + "/prizes", {
        label: label, weight: weight, reward_coins: reward
      });
      if (!res || !res.success) {
        if (msgEl) msgEl.textContent = (res && res.message) || "Failed.";
        return;
      }
      setTimeout(function () { location.reload(); }, 700);
    } catch (err) {
      if (msgEl) msgEl.textContent = err.message || "Failed.";
    }
  };

  window.nxAdminDeleteBox = async function (id) {
    if (!confirm("Delete this box and all its prizes?")) return;
    try {
      await apiDelete("/admin/blind-boxes/" + id);
      location.reload();
    } catch (err) { alert(err.message || "Delete failed."); }
  };

  window.nxAdminDeletePrize = async function (id) {
    if (!confirm("Delete this prize?")) return;
    try {
      await apiDelete("/admin/blind-box-prizes/" + id);
      location.reload();
    } catch (err) { alert(err.message || "Delete failed."); }
  };

  async function renderAdminBlindBoxes() {
    if (!requireAdmin()) return "";

    const result = await apiGet("/admin/blind-boxes");
    const boxes = result.boxes || [];
    const prizes = result.prizes || [];

    const boxCards = boxes.map(b => {
      const boxPrizes = prizes.filter(p => Number(p.box_id) === Number(b.id));

      const prizeRows = boxPrizes.map(p =>
        tableRow([
          escapeHTML(p.label),
          number(p.weight, 0),
          money(p.reward_coins),
          `<button class="nx-btn nx-btn-secondary" style="padding:6px 10px;font-size:12px"
             onclick="nxAdminDeletePrize(${p.id})">Delete</button>`
        ])
      );

      return `
        <div class="nx-card" style="margin-bottom:16px">
          <h3>${escapeHTML(b.name)} ${b.active ? "" : "(disabled)"}</h3>
          <div class="nx-muted nx-small">Price: ${money(b.price_coins)} coins</div>

          <div style="margin-top:14px">
            ${prizeRows.length
              ? tableHTML(["Prize", "Weight", "Reward", ""], prizeRows, "")
              : `<p class="nx-muted nx-small">No prizes yet.</p>`}
          </div>

          <div class="nx-field" style="margin-top:14px">
            <label class="nx-label">Add Prize</label>
            <div style="display:flex;gap:8px;flex-wrap:wrap">
              <input class="nx-input" id="nx-prize-label-${b.id}" placeholder="Label" style="flex:2;min-width:120px" />
              <input class="nx-input" id="nx-prize-weight-${b.id}" type="number" placeholder="Weight" value="1" style="flex:1;min-width:80px" />
              <input class="nx-input" id="nx-prize-reward-${b.id}" type="number" placeholder="Coins" value="0" style="flex:1;min-width:80px" />
            </div>
            <button class="nx-btn nx-btn-primary" style="margin-top:10px"
              onclick="nxAdminAddPrize(${b.id})">Add Prize</button>
            <div id="nx-prize-msg-${b.id}" class="nx-muted nx-small" style="margin-top:8px"></div>
          </div>

          <button class="nx-btn nx-btn-secondary" style="margin-top:14px"
            onclick="nxAdminDeleteBox(${b.id})">Delete Box</button>
        </div>
      `;
    }).join("");

    return `
      ${pageHeading("Blind Boxes", "Create boxes, set prizes and enable the feature.")}

      <div class="nx-card">
        ${pageHeading("Settings")}
        <label class="nx-label" style="display:flex;align-items:center;gap:8px">
          <input type="checkbox" id="nx-box-enabled" ${result.enabled ? "checked" : ""} />
          Enable blind boxes
        </label>
        <button class="nx-btn nx-btn-primary" style="margin-top:12px"
          onclick="nxAdminToggleBlindBoxes()">Save Settings</button>
        <div id="nx-box-settings-msg" class="nx-muted nx-small" style="margin-top:10px"></div>
      </div>

      <div class="nx-card" style="margin-top:18px">
        ${pageHeading("Create Box")}
        <div class="nx-field">
          <label class="nx-label">Name</label>
          <input class="nx-input" id="nx-box-name" placeholder="Starter Box" />
        </div>
        <div class="nx-field">
          <label class="nx-label">Description</label>
          <input class="nx-input" id="nx-box-desc" placeholder="Optional" />
        </div>
        <div class="nx-field">
          <label class="nx-label">Price (coins)</label>
          <input class="nx-input" id="nx-box-price" type="number" min="0" step="0.01" value="10" />
        </div>
        <button class="nx-btn nx-btn-primary" onclick="nxAdminCreateBox()">Create Box</button>
        <div id="nx-box-create-msg" class="nx-muted nx-small" style="margin-top:10px"></div>
      </div>

      <div style="margin-top:18px">
        ${boxes.length ? boxCards : emptyState("No boxes yet", "Create your first box above.")}
      </div>
    `;
  }

  /* ---------- ADMIN PROMOTIONS ---------- */

  window.nxAdminCreatePromotion = async function () {
    const kindEl = document.getElementById("nx-promo-kind");
    const titleEl = document.getElementById("nx-promo-title");
    const bodyEl = document.getElementById("nx-promo-body");
    const imageEl = document.getElementById("nx-promo-image");
    const linkEl = document.getElementById("nx-promo-link");
    const sortEl = document.getElementById("nx-promo-sort");
    const msgEl = document.getElementById("nx-promo-msg");

    const title = ((titleEl && titleEl.value) || "").trim();
    if (!title) { if (msgEl) msgEl.textContent = "Title required."; return; }
    if (msgEl) msgEl.textContent = "Creating...";

    try {
      const res = await apiPost("/admin/promotions", {
        kind: ((kindEl && kindEl.value) || "general").trim(),
        title: title,
        body: ((bodyEl && bodyEl.value) || "").trim(),
        image_url: ((imageEl && imageEl.value) || "").trim(),
        link_url: ((linkEl && linkEl.value) || "").trim(),
        sort_order: Number((sortEl && sortEl.value) || 0)
      });
      if (!res || !res.success) {
        if (msgEl) msgEl.textContent = (res && res.message) || "Create failed.";
        return;
      }
      setTimeout(function () { location.reload(); }, 700);
    } catch (err) {
      if (msgEl) msgEl.textContent = err.message || "Create failed.";
    }
  };

  window.nxAdminDeletePromotion = async function (id) {
    if (!confirm("Delete this promotion?")) return;
    try {
      await apiDelete("/admin/promotions/" + id);
      location.reload();
    } catch (err) { alert(err.message || "Delete failed."); }
  };

  async function renderAdminPromotions() {
    if (!requireAdmin()) return "";

    const result = await apiGet("/admin/promotions");
    const promotions = result.promotions || [];

    const rows = promotions.map(p =>
      tableRow([
        escapeHTML(p.kind),
        escapeHTML(p.title),
        badge(p.active ? "active" : "inactive"),
        number(p.sort_order, 0),
        shortDate(p.created_at),
        `<button class="nx-btn nx-btn-secondary" style="padding:6px 10px;font-size:12px"
           onclick="nxAdminDeletePromotion(${p.id})">Delete</button>`
      ])
    );

    return `
      ${pageHeading("Promotions", "Marketing banners shown to users.")}

      <div class="nx-card">
        ${pageHeading("Create Promotion")}
        <div class="nx-field">
          <label class="nx-label">Type</label>
          <select class="nx-input" id="nx-promo-kind">
            <option value="daily_earning">Daily Earning</option>
            <option value="deposit_bonus">Deposit Bonus</option>
            <option value="referral_cash">Referral Cash</option>
            <option value="upgrade_gift">Upgrade Gift</option>
            <option value="blind_box">Blind Box</option>
            <option value="general">General</option>
          </select>
        </div>
        <div class="nx-field">
          <label class="nx-label">Title</label>
          <input class="nx-input" id="nx-promo-title" placeholder="Deposit bonus live!" />
        </div>
        <div class="nx-field">
          <label class="nx-label">Body</label>
          <textarea class="nx-input" id="nx-promo-body" rows="3" placeholder="Details..."></textarea>
        </div>
        <div class="nx-field">
          <label class="nx-label">Image URL</label>
          <input class="nx-input" id="nx-promo-image" placeholder="https://..." />
        </div>
        <div class="nx-field">
          <label class="nx-label">Link URL</label>
          <input class="nx-input" id="nx-promo-link" placeholder="https://..." />
        </div>
        <div class="nx-field">
          <label class="nx-label">Sort Order</label>
          <input class="nx-input" id="nx-promo-sort" type="number" value="0" />
        </div>
        <button class="nx-btn nx-btn-primary" onclick="nxAdminCreatePromotion()">
          Create Promotion
        </button>
        <div id="nx-promo-msg" class="nx-muted nx-small" style="margin-top:10px"></div>
      </div>

      <div class="nx-card" style="margin-top:18px">
        ${pageHeading("All Promotions")}
        ${rows.length
          ? tableHTML(["Type", "Title", "Status", "Order", "Created", ""], rows, "")
          : emptyState("No promotions yet", "Create your first promotion above.")}
      </div>
    `;
  }

  async function renderAdminCampaigns() {
    if (!requireAdmin()) return "";

    const campRes = await apiGet("/admin/campaigns");
    const rewardRes = await apiGet("/admin/campaign-rewards");

    const campaigns = campRes.campaigns || [];
    const tiers = campRes.tiers || [];
    const rewards = rewardRes.rewards || [];

    const campaign = campaigns[0];

    const tierRows = tiers.map(t =>
      tableRow([
        money(t.min_funding) + " USDT",
        money(t.bonus_amount) + " USDT",
        badge(t.active ? "active" : "inactive")
      ])
    );

    const rewardRows = rewards.map(r =>
      tableRow([
        escapeHTML(r.id),
        escapeHTML(r.inviter_email || r.inviter_id),
        escapeHTML(r.referred_email || r.referred_id),
        money(r.funding_amount),
        money(r.bonus_amount),
        badge(r.status),
        shortDate(r.created_at),
        r.status === "pending"
          ? `<button class="nx-btn nx-btn-primary"
               style="padding:6px 10px;font-size:12px"
               onclick="nxAdminReviewReward(${r.id}, 'approve')">Approve</button>
             <button class="nx-btn nx-btn-secondary"
               style="padding:6px 10px;font-size:12px"
               onclick="nxAdminReviewReward(${r.id}, 'reject')">Reject</button>
             <div id="nx-reward-msg-${r.id}" class="nx-muted nx-small"></div>`
          : "—"
      ])
    );

    return `
      ${pageHeading("Referral Campaign", "Special referral activation campaign rewards.")}

      ${campaign ? `
        <div class="nx-card">
          <h3>${escapeHTML(campaign.name)}</h3>
          <div class="nx-muted nx-small" style="margin-top:8px">
            ${shortDate(campaign.starts_at)} → ${shortDate(campaign.ends_at)}
          </div>
          <div style="margin-top:8px">
            Status: ${badge(campaign.active ? "active" : "inactive")}
          </div>
        </div>

        <div class="nx-card" style="margin-top:18px">
          ${pageHeading("Reward Tiers")}
          ${tierRows.length
            ? tableHTML(["Min Funding", "Inviter Bonus", "Status"], tierRows, "")
            : emptyState("No tiers", "Add tiers in the database.")}
        </div>
      ` : emptyState("No campaign", "Create a campaign first.")}

      <div class="nx-card" style="margin-top:18px">
        ${pageHeading("Campaign Rewards", "Approve or reject pending rewards.")}
        ${rewardRows.length
          ? tableHTML(
              ["ID", "Inviter", "Referred", "Funding", "Bonus", "Status", "Date", "Action"],
              rewardRows,
              ""
            )
          : emptyState(
              "No rewards yet",
              "Rewards appear when a referred user makes their first deposit during the campaign."
            )}
      </div>
    `;
  }

  async function renderAdminNetworks() {
    if (!requireAdmin()) return "";

    const result = await apiGet("/admin/networks");
    const networks = result.networks || [];

    const cards = networks.map(n => `
      <div class="nx-card" style="margin-bottom:16px">
        <h3>${escapeHTML(n.network_code)} — ${escapeHTML(n.display_name)}</h3>

        <div class="nx-field">
          <label class="nx-label">Treasury Address</label>
          <input class="nx-input" id="nx-net-addr-${escapeHTML(n.network_code)}"
            value="${escapeHTML(n.treasury_address || "")}"
            placeholder="${n.network_code === "TRC20" ? "T..." : "0x..."}" />
        </div>

        <div class="nx-field">
          <label class="nx-label">Confirmations Required</label>
          <input class="nx-input" id="nx-net-conf-${escapeHTML(n.network_code)}"
            type="number" value="${Number(n.confirmations_required || 0)}" />
        </div>

        <div class="nx-field">
          <label class="nx-label" style="display:flex;align-items:center;gap:8px">
            <input type="checkbox" id="nx-net-enabled-${escapeHTML(n.network_code)}"
              ${n.is_enabled ? "checked" : ""} />
            Enabled (users can deposit on this network)
          </label>
        </div>

        <button class="nx-btn nx-btn-primary"
          onclick="nxAdminSaveNetwork('${escapeHTML(n.network_code)}')">
          Save
        </button>

        <div id="nx-net-msg-${escapeHTML(n.network_code)}"
          class="nx-muted nx-small" style="margin-top:10px"></div>

        <div class="nx-muted nx-small" style="margin-top:10px">
          Token: ${escapeHTML(n.token_symbol)} ·
          Contract: ${escapeHTML(n.token_contract)}
        </div>
      </div>
    `).join("");

    return `
      ${pageHeading("Deposit Networks", "Manage treasury addresses and network availability.")}
      ${networks.length
        ? cards
        : emptyState("No networks", "Run the database migration first.")}
    `;
  }

  async function renderAdminBanners() {
    if (!requireAdmin()) return "";

    const result = await apiGet("/admin/banners");
    const banners = result.banners || [];

    const rows = banners.map(item =>
      tableRow([
        escapeHTML(item.title),
        escapeHTML(item.kind || "promotion"),
        badge(item.active ? "active" : "inactive"),
        number(item.priority, 0),
        shortDate(item.created_at),
        `<button class="nx-btn nx-btn-secondary"
           style="padding:6px 12px;font-size:12px"
           data-action="delete-banner" data-id="${item.id}">Delete</button>`
      ])
    );

    return `
      ${pageHeading("Banners & Promotions", "Manage front-page announcements.")}

      <div class="nx-card">
        ${pageHeading("Create Banner")}
        <div class="nx-field">
          <label class="nx-label">Title</label>
          <input class="nx-input" id="nx-banner-title" placeholder="Launch promotion">
        </div>
        <div class="nx-field">
          <label class="nx-label">Body</label>
          <textarea class="nx-input" id="nx-banner-body" rows="3"
            placeholder="Details..."></textarea>
        </div>
        <div class="nx-field">
          <label class="nx-label">Image URL</label>
          <input class="nx-input" id="nx-banner-image" placeholder="https://...">
        </div>
        <div class="nx-field">
          <label class="nx-label">Link URL</label>
          <input class="nx-input" id="nx-banner-link" placeholder="https://...">
        </div>
        <div class="nx-field">
          <label class="nx-label">Priority</label>
          <input class="nx-input" id="nx-banner-priority" type="number" value="0">
        </div>
        <button class="nx-btn nx-btn-primary" data-action="create-banner">
          Create Banner
        </button>
      </div>

      <div class="nx-card" style="margin-top:18px">
        ${pageHeading("All Banners")}
        ${rows.length
          ? `<div class="nx-table-wrap">
               <table class="nx-table">
                 <thead>
                   <tr>
                     <th>Title</th><th>Kind</th><th>Status</th>
                     <th>Priority</th><th>Created</th><th></th>
                   </tr>
                 </thead>
                 <tbody>${rows.join("")}</tbody>
               </table>
             </div>`
          : emptyState("No banners yet", "Create your first banner above.")}
      </div>
    `;
  }

  /* ==========================================================
     PROFILE
     ========================================================== */

  async function renderProfile() {
    const user = state.user || {};
    const name = user.name || user.full_name || "Member";
    const initial = name.charAt(0).toUpperCase();

    return `
      <div class="nx-card" style="text-align:center;padding:24px">
        <div class="nx-avatar" style="width:64px;height:64px;font-size:26px;margin:0 auto">${escapeHTML(initial)}</div>
        <div style="font-weight:800;font-size:18px;margin-top:12px">${escapeHTML(name)}</div>
        <div class="nx-muted nx-small" style="margin-top:2px">${escapeHTML(user.email || "—")}</div>
        <div style="margin-top:10px;display:flex;gap:8px;justify-content:center;flex-wrap:wrap">
          ${badge(user.role || "member")}
          ${badge(user.status || "active")}
        </div>
      </div>

      <div class="nx-card" style="margin-top:17px">
        ${pageHeading("Account Details")}

        <div class="nx-field">
          <div class="nx-label">Full Name</div>
          <div class="nx-bold">${escapeHTML(name)}</div>
        </div>
        <div class="nx-field">
          <div class="nx-label">Email Address</div>
          <div class="nx-bold">${escapeHTML(user.email || "—")}</div>
        </div>
        <div class="nx-field">
          <div class="nx-label">Referral Code</div>
          <div class="nx-gold nx-bold">${escapeHTML(user.referral_code || "—")}</div>
        </div>
        <div class="nx-field">
          <div class="nx-label">Member Since</div>
          <div class="nx-bold">${dateTime(user.created_at)}</div>
        </div>
      </div>

      <div class="nx-card" style="margin-top:17px">
        ${pageHeading("Security")}
        <p class="nx-muted nx-small" style="line-height:1.8">
          Your account is protected by your login session. Keep your password private and never share it.
        </p>
        <button class="nx-btn nx-btn-secondary" data-action="logout"
          style="margin-top:16px;width:100%;border-color:#7f1d1d;color:#fca5a5">
          Logout
        </button>
      </div>
    `;
  }


  /* ==========================================================
     ADMIN — DASHBOARD
     ========================================================== */

  async function renderAdminDashboard() {
    const result = await apiGet("/admin/dashboard");

    const users = result.users || {};
    const deposits = result.deposits || {};
    const withdrawals = result.withdrawals || {};
    const marketplace = result.marketplace || {};
    const orders = result.orders || {};
    const treasury = result.treasury || {};

    return `
      ${pageHeading("Admin Dashboard", "Platform overview and administration.")}

      <div class="nx-grid">
        ${statCard("Total Users", number(users.total, 0), `${number(users.active, 0)} active`, "♙")}
        ${statCard("Pending Deposits", number(deposits.pending, 0), "Awaiting manual review", "↓")}
        ${statCard("Pending Withdrawals", number(withdrawals.pending, 0), "Awaiting manual review", "↑")}
        ${statCard("Marketplace NFTs", number(marketplace.active_nfts ?? 0, 0), "Active listings", "◇")}
      </div>

      <div class="nx-grid" style="margin-top:17px">
        ${statCard("Total Orders", number(orders.total, 0), `${number(orders.completed, 0)} completed`, "▤")}
        ${statCard("Order Volume", money(orders.volume), "Total traded (coins)", "⇄")}
        ${statCard("Approved Deposits", money(deposits.approved_amount), "Total (USDT)", "＋")}
        ${statCard("Paid Withdrawals", money(withdrawals.paid_amount), "Total (coins)", "↗")}
      </div>

      <div class="nx-grid" style="margin-top:17px">
        ${statCard("Coin Supply", number(treasury.total_supply, 0), "Fixed maximum supply", "◈")}
        ${statCard("Treasury Reserve", money(treasury.reserve_balance), "Unallocated coins", "◆")}
        ${statCard("Rewards Paid", money(result.total_rewards_paid), "Lifetime rewards", "✦")}
        ${statCard("Completed Orders", number(result.completed_orders, 0), "Marketplace sales", "✓")}
      </div>

      <div class="nx-card" style="margin-top:20px">
        ${pageHeading("Admin Quick Actions")}
        <div style="display:flex;gap:10px;flex-wrap:wrap">
          <button class="nx-btn nx-btn-primary" data-page="adminRequests">Pending Requests</button>
          <button class="nx-btn nx-btn-secondary" data-page="adminDeposits">Review Deposits</button>
          <button class="nx-btn nx-btn-secondary" data-page="adminWithdrawals">Review Withdrawals</button>
          <button class="nx-btn nx-btn-secondary" data-page="adminUsers">Manage Users</button>
          <button class="nx-btn nx-btn-secondary" data-page="adminTreasury">Treasury</button>
          <button class="nx-btn nx-btn-secondary" data-page="adminSettings">Platform Settings</button>
        </div>
      </div>
    `;
  }

  /* ==========================================================
     ADMIN — PENDING REQUESTS
     ========================================================== */

  async function renderAdminRequests() {
    const result = await apiGet("/admin/requests");

    const depositRows = (result.deposits?.requests || []).map(item => tableRow([
      escapeHTML(item.id),
      escapeHTML(item.user_name || "—"),
      escapeHTML(item.user_email || "—"),
      money(item.amount ?? 0),
      escapeHTML(item.transaction_hash || "—"),
      shortDate(item.created_at),
      `<div style="display:flex;gap:6px;flex-wrap:wrap">
         <button class="nx-btn nx-btn-success" data-action="admin-deposit-review"
           data-id="${escapeHTML(item.id)}" data-review="approve">Approve</button>
         <button class="nx-btn nx-btn-danger" data-action="admin-deposit-review"
           data-id="${escapeHTML(item.id)}" data-review="reject">Reject</button>
       </div>`
    ]));

    const withdrawalRows = (result.withdrawals?.requests || []).map(item => tableRow([
      escapeHTML(item.id),
      escapeHTML(item.user_name || "—"),
      escapeHTML(item.user_email || "—"),
      money(item.amount ?? 0),
      escapeHTML(item.wallet_address || "—"),
      shortDate(item.created_at),
      `<div style="display:flex;gap:6px;flex-wrap:wrap">
         <button class="nx-btn nx-btn-success" data-action="admin-withdrawal-review"
           data-id="${escapeHTML(item.id)}" data-review="approve">Approve</button>
         <button class="nx-btn nx-btn-danger" data-action="admin-withdrawal-review"
           data-id="${escapeHTML(item.id)}" data-review="reject">Reject</button>
       </div>`
    ]));

    return `
      ${pageHeading("Pending Requests", "Everything currently waiting for manual review.",
        `<button class="nx-btn nx-btn-secondary" data-action="reload-page">Refresh</button>`)}

      <div class="nx-card">
        ${pageHeading("Pending Deposits")}
        ${tableHTML(
          ["ID", "User", "Email", "USDT", "Transaction Hash", "Date", "Action"],
          depositRows,
          "No pending deposit requests."
        )}
      </div>

      <div class="nx-card" style="margin-top:18px">
        ${pageHeading("Pending Withdrawals")}
        ${tableHTML(
          ["ID", "User", "Email", "Coins", "Address", "Date", "Action"],
          withdrawalRows,
          "No pending withdrawal requests."
        )}
      </div>
    `;
  }

  /* ==========================================================
     ADMIN — DEPOSITS
     ========================================================== */

  async function renderAdminDeposits() {
    const result = await apiGet("/admin/deposits");
    const deposits = result.deposits || [];

    const rows = deposits.map(item => {
   const pending = ["pending", "submitted", "verifying"].includes(String(item.status).toLowerCase());

      return tableRow([
        escapeHTML(item.id),
        escapeHTML(item.user_name || "—"),
        escapeHTML(item.user_email || "—"),
        money(item.amount_usdt ?? item.amount ?? 0),
        money(item.coin_amount ?? 0),
        escapeHTML(item.txid || item.transaction_hash || "—"),
        badge(item.status),
        shortDate(item.created_at),
        pending
          ? `<div style="display:flex;gap:6px;flex-wrap:wrap">
               <button class="nx-btn nx-btn-success" data-action="admin-deposit-review"
                 data-id="${escapeHTML(item.id)}" data-review="approve">Approve</button>
               <button class="nx-btn nx-btn-danger" data-action="admin-deposit-review"
                 data-id="${escapeHTML(item.id)}" data-review="reject">Reject</button>
             </div>`
          : "Reviewed"
      ]);
    });

    return `
      ${pageHeading("Deposit Management", "Verify deposit requests and review their status.",
        `<button class="nx-btn nx-btn-secondary" data-action="reload-page">Refresh</button>`)}
      <div class="nx-card">
        ${tableHTML(
          ["ID", "User", "Email", "USDT", "Coins", "Transaction Hash", "Status", "Date", "Action"],
          rows,
          "No deposit requests found."
        )}
      </div>
      <div class="nx-card" style="margin-top:17px">
        <p class="nx-muted nx-small" style="line-height:1.8">
          Approval converts the USDT amount to coins at the configured token rate
          and allocates them to the user's wallet. Verify the transaction
          independently before approving.
        </p>
      </div>
    `;
  }

  /* ==========================================================
     ADMIN — WITHDRAWALS
     ========================================================== */

  async function renderAdminWithdrawals() {
    const result = await apiGet("/admin/withdrawals");
    const withdrawals = result.withdrawals || [];

    const rows = withdrawals.map(item => {
      const status = String(item.status || "").toLowerCase();
      let actions = "Reviewed";

     if (["pending", "submitted", "verifying"].includes(status)) {
        actions = `
          <div style="display:flex;gap:6px;flex-wrap:wrap">
            <button class="nx-btn nx-btn-success" data-action="admin-withdrawal-review"
              data-id="${escapeHTML(item.id)}" data-review="approve">Approve</button>
            <button class="nx-btn nx-btn-danger" data-action="admin-withdrawal-review"
              data-id="${escapeHTML(item.id)}" data-review="reject">Reject</button>
          </div>`;
      } else if (status === "approved") {
        actions = `
          <button class="nx-btn nx-btn-primary" data-action="admin-withdrawal-paid"
            data-id="${escapeHTML(item.id)}">Mark Paid</button>`;
      }

      return tableRow([
        escapeHTML(item.id),
        escapeHTML(item.user_name || "—"),
        escapeHTML(item.user_email || "—"),
        money(item.amount ?? 0),
        escapeHTML(item.wallet_address || item.address || "—"),
        badge(item.status),
        escapeHTML(item.transaction_hash || "—"),
        shortDate(item.created_at),
        actions
      ]);
    });

    return `
      ${pageHeading("Withdrawal Management", "Approve, reject or record external payments.",
        `<button class="nx-btn nx-btn-secondary" data-action="reload-page">Refresh</button>`)}
      <div class="nx-card">
        ${tableHTML(
          ["ID", "User", "Email", "Coins", "Receiving Address", "Status", "Payment TX", "Date", "Action"],
          rows,
          "No withdrawal requests found."
        )}
      </div>
      <div class="nx-card" style="margin-top:17px">
        <p class="nx-muted nx-small" style="line-height:1.8">
          Approving a withdrawal does not send cryptocurrency. After making the
          external payment, use Mark Paid and provide the real payment transaction
          hash. Rejecting a pending request restores its reserved balance.
        </p>
      </div>
    `;
  }

  /* ==========================================================
     ADMIN — USERS
     ========================================================== */

  async function renderAdminUsers() {
    const result = await apiGet("/admin/users");
    const users = result.users || [];

    const rows = users.map(item => {
      const active = String(item.status || "").toLowerCase() === "active";
      const self = String(item.id) === String(state.user?.id);

      return tableRow([
        escapeHTML(item.id),
        escapeHTML(item.name || "—"),
        escapeHTML(item.email || "—"),
        escapeHTML(item.role || "member"),
        badge(item.status || (active ? "active" : "suspended")),
        money(item.balance ?? 0),
        money(item.locked_balance ?? 0),
        money(item.total_deposit ?? 0),
        self
          ? "Current Admin"
          : `<button class="nx-btn ${active ? "nx-btn-danger" : "nx-btn-success"}"
               data-action="admin-user-status" data-id="${escapeHTML(item.id)}"
               data-status="${active ? "suspended" : "active"}">
               ${active ? "Suspend" : "Activate"}
             </button>`
      ]);
    });

    return `
      ${pageHeading("User Management", "Review registered members and manage account status.",
        `<button class="nx-btn nx-btn-secondary" data-action="reload-page">Refresh</button>`)}
      <div class="nx-card">
        ${tableHTML(
          ["ID", "Name", "Email", "Role", "Status", "Balance", "Locked", "Deposits", "Action"],
          rows,
          "No users found."
        )}
      </div>
      <div class="nx-card" style="margin-top:17px">
        <p class="nx-muted nx-small">
          Suspending a user ends their active sessions. You cannot suspend your own
          account, and administrator accounts are protected.
        </p>
      </div>
    `;
  }

  /* ==========================================================
     ADMIN — ORDERS
     ========================================================== */

  async function renderAdminOrders() {
    const result = await apiGet("/admin/orders");
    const orders = result.orders || [];

    const rows = orders.map(item => tableRow([
      escapeHTML(item.id),
      escapeHTML(item.nft_title || "—"),
      escapeHTML(item.buyer_email || "—"),
      escapeHTML(item.seller_email || "—"),
      money(item.amount ?? 0),
      money(item.platform_fee ?? 0),
      badge(item.status || "completed"),
      shortDate(item.created_at)
    ]));

    return `
      ${pageHeading("Marketplace Orders", "Review marketplace order records.")}
      <div class="nx-card">
        ${tableHTML(
          ["Order ID", "NFT", "Buyer", "Seller", "Amount", "Fee", "Status", "Date"],
          rows,
          "No marketplace orders found."
        )}
      </div>
    `;
  }

  /* ==========================================================
     ADMIN — NFTs
     ========================================================== */

  async function renderAdminNFTs() {
    const result = await apiGet("/admin/nfts");
    const nfts = result.nfts || [];

    const rows = nfts.map(item => tableRow([
      escapeHTML(item.id),
      escapeHTML(item.title || "Untitled NFT"),
      escapeHTML(item.owner_name || item.owner_email || "—"),
      money(item.price ?? 0),
      badge(item.status || "available"),
      shortDate(item.created_at)
    ]));

    return `
      ${pageHeading("NFT Listings", "View marketplace NFT records.")}
      <div class="nx-card">
        ${tableHTML(
          ["NFT ID", "Title", "Owner", "Price", "Status", "Date"],
          rows,
          "No NFT records found."
        )}
      </div>
      <div class="nx-card" style="margin-top:17px">
        <p class="nx-muted nx-small">
          The backend exposes an admin NFT listing endpoint but no edit or delete
          endpoint. This page is read-only.
        </p>
      </div>
    `;
  }

  /* ==========================================================
     ADMIN — TREASURY
     ========================================================== */
  async function renderAdminTreasury() {
    if (!requireAdmin()) return "";

    const treasury = await apiGet("/admin/treasury").catch(() => ({}));
    const transfers = await apiGet("/admin/treasury/transfers").catch(() => ({ transfers: [] }));
    const usersResult = await apiGet("/admin/users").catch(() => ({ users: [] }));

    const users = usersResult.users || usersResult.data || [];
    const history = transfers.transfers || [];

    const userOptions = users
      .map(user =>
        `<option value="${user.id}">
           #${user.id} — ${escapeHTML(user.name || user.email || "User")}
         </option>`
      )
      .join("");

    const rows = history.map(item =>
      tableRow([
        `#${escapeHTML(item.user_id)}`,
        escapeHTML(item.user_name || item.user_email || "—"),
        money(item.amount),
        escapeHTML(item.reason || "—"),
        shortDate(item.created_at)
      ])
    );

    return `
      ${pageHeading("Treasury", "Manage the platform coin reserve.")}

      <div class="nx-grid">
        ${statCard(
          "Total Supply",
          number(treasury.total_supply || 1000000000, 0),
          "Fixed maximum",
          "◈"
        )}
        ${statCard(
          "Reserve Balance",
          number(treasury.reserve_balance || 0, 0),
          "Available to distribute",
          "◆"
        )}
        ${statCard(
          "Fee Balance",
          money(treasury.fee_balance || 0),
          "Marketplace fees collected",
          "◇"
        )}
      </div>

      <div class="nx-card" style="margin-top:18px">
        ${pageHeading("Transfer Coins to User")}
        <div class="nx-field">
          <label class="nx-label">Select User</label>
          <select class="nx-input" id="nx-transfer-user">
            <option value="">— Select a user —</option>
            ${userOptions}
          </select>
        </div>
        <div class="nx-field">
          <label class="nx-label">Amount (coins)</label>
          <input class="nx-input" id="nx-transfer-amount" type="number"
            min="1" step="0.01" placeholder="1000">
        </div>
        <div class="nx-field">
          <label class="nx-label">Reason</label>
          <input class="nx-input" id="nx-transfer-reason"
            placeholder="referral_reward / deposit_bonus / manual">
        </div>
        <div class="nx-field">
          <label class="nx-label">Note (optional)</label>
          <input class="nx-input" id="nx-transfer-note" placeholder="Internal note">
        </div>
        <button class="nx-btn nx-btn-primary" data-action="transfer-coins">
          Transfer Coins
        </button>
      </div>

      <div class="nx-card" style="margin-top:18px">
        ${pageHeading("Transfer History")}
        ${rows.length
          ? `<div class="nx-table-wrap">
               <table class="nx-table">
                 <thead>
                   <tr>
                     <th>User ID</th><th>User</th><th>Amount</th>
                     <th>Reason</th><th>Date</th>
                   </tr>
                 </thead>
                 <tbody>${rows.join("")}</tbody>
               </table>
             </div>`
          : emptyState("No transfers yet", "Transfers you make will appear here.")}
      </div>
    `;
  }


  /* ==========================================================
     ADMIN — SETTINGS
     ========================================================== */

  async function renderAdminSettings() {
    const result = await apiGet("/admin/settings");
    const settings = result.settings || {};

    const setting = (key, fallback = "") =>
      settings[key] !== undefined && settings[key] !== null ? settings[key] : fallback;

    const isOn = (key, fallback = false) =>
      String(setting(key, fallback ? "true" : "false")).toLowerCase() === "true";

    return `
      ${pageHeading("Platform Settings", "Manage the backend-supported platform configuration.")}

      <div class="nx-card">
        <form data-form="admin-settings">
          ${field("Minimum Deposit (USDT)", "minimum_deposit", "number", "Minimum deposit",
            true, `min="0" step="0.01" value="${escapeHTML(setting("minimum_deposit", 100))}"`)}
          ${field("Minimum Withdrawal (Coins)", "minimum_withdrawal", "number", "Minimum withdrawal",
            true, `min="0" step="0.01" value="${escapeHTML(setting("minimum_withdrawal", 50))}"`)}
          ${field("Token Rate (coins per USDT)", "token_rate", "number", "Coins per USDT",
            true, `min="0.000001" step="0.000001" value="${escapeHTML(setting("token_rate", 1))}"`)}
          ${field("Marketplace Fee (%)", "platform_fee_percent", "number", "Platform fee percentage",
            true, `min="0" max="100" step="0.01" value="${escapeHTML(setting("platform_fee_percent", 3))}"`)}
          ${field("Daily Reward Rate (%)", "daily_reward_rate", "number", "Daily reward percentage",
            true, `min="0" max="100" step="0.01" value="${escapeHTML(setting("daily_reward_rate", 3))}"`)}
          ${field("Deposit Address", "deposit_address", "text", "Enter deposit address",
            false, `value="${escapeHTML(setting("deposit_address", ""))}"`)}
          ${field("Deposit Network", "deposit_network", "text", "e.g. TRC20",
            false, `value="${escapeHTML(setting("deposit_network", "TRC20"))}"`)}
          ${field("Frontend URL", "frontend_url", "url", "https://your-site.example",
            false, `value="${escapeHTML(setting("frontend_url", ""))}"`)}

          <div class="nx-field">
            <label class="nx-label" for="nx-daily_rewards_enabled">Daily Rewards Enabled</label>
            <select class="nx-select" id="nx-daily_rewards_enabled" name="daily_rewards_enabled">
              <option value="true" ${isOn("daily_rewards_enabled", true) ? "selected" : ""}>Enabled</option>
              <option value="false" ${isOn("daily_rewards_enabled", true) ? "" : "selected"}>Disabled</option>
            </select>
          </div>

          <div class="nx-field">
            <label class="nx-label" for="nx-referrals_enabled">Referral Program Enabled</label>
            <select class="nx-select" id="nx-referrals_enabled" name="referrals_enabled">
              <option value="true" ${isOn("referrals_enabled", false) ? "selected" : ""}>Enabled</option>
              <option value="false" ${isOn("referrals_enabled", false) ? "" : "selected"}>Disabled</option>
            </select>
          </div>

          ${field("Referral Level 1 (%)", "referral_level_1", "number", "Level 1 percentage",
            false, `min="0" step="0.01" value="${escapeHTML(setting("referral_level_1", 0))}"`)}
          ${field("Referral Level 2 (%)", "referral_level_2", "number", "Level 2 percentage",
            false, `min="0" step="0.01" value="${escapeHTML(setting("referral_level_2", 0))}"`)}
          ${field("Referral Level 3 (%)", "referral_level_3", "number", "Level 3 percentage",
            false, `min="0" step="0.01" value="${escapeHTML(setting("referral_level_3", 0))}"`)}

          <button type="submit" class="nx-btn nx-btn-primary">Save Platform Settings</button>
        </form>
      </div>

      <div class="nx-card" style="margin-top:17px">
        <p class="nx-muted nx-small" style="line-height:1.8">
          Deposit and withdrawal commissions are fixed at zero by the backend and
          cannot be changed here. The marketplace fee is the platform's only
          transaction revenue. Referral commission payments are disabled.
        </p>
      </div>
    `;
  }

  /* ==========================================================
     PAGE DISPATCH
     ========================================================== */

  async function renderPageContent() {
    switch (state.currentPage) {
      case "home": return renderHome();
      case "login": return renderLogin();
      case "register": return renderRegister();
                case "forgot": return renderForgot();
      case "reset": return renderReset();

      case "dashboard": return renderDashboard();
      case "wallet": return renderWallet();
      case "deposit": return renderDeposit();
      case "deposits": return renderDeposits();
      case "withdraw": return renderWithdraw();
      case "withdrawals": return renderWithdrawals();
    case "admin-withdrawals": return renderAdminWithdrawals();
      case "transactions": return renderTransactions();
      case "marketplace": return renderMarketplace();
      case "create": return renderCreateNFT();
      case "orders": return renderOrders();
      case "referrals": return renderReferrals();
      case "profile": return renderProfile();
      case "admin": return renderAdminDashboard();
      case "adminRequests": return renderAdminRequests();
      case "adminDeposits": return renderAdminDeposits();
      case "adminWithdrawals": return renderAdminWithdrawals();
      case "adminUsers": return renderAdminUsers();
      case "adminOrders": return renderAdminOrders();
      case "adminNFTs": return renderAdminNFTs();
      case "adminTreasury": return renderAdminTreasury();
                case "adminReferrals":
        return renderAdminReferrals();

      case "adminMembership":
        return renderAdminMembership();

           case "adminBanners":
        return renderAdminBanners();

            case "adminNetworks":
        return renderAdminNetworks();

           case "adminCampaigns":
        return renderAdminCampaigns();

           case "adminDailyClaims":
        return renderAdminDailyClaims();

      case "adminBlindBoxes":
        return renderAdminBlindBoxes();

      case "adminPromotions":
        return renderAdminPromotions();

      case "rewards":
        return renderRewards();



      case "adminSettings": return renderAdminSettings();

      default:
        return `<div class="nx-card">${emptyState("Page not found.", "⚠")}</div>`;
    }
  }

  async function renderApp() {
    injectStyles();

    if (state.currentPage === "login") {
      app.innerHTML = renderLogin();
      return;
    }

    if (state.currentPage === "register") {
      app.innerHTML = renderRegister();
      return;
    }

    if (!isLoggedIn() && !["home", "forgot", "reset"].includes(state.currentPage)) {

      state.currentPage = "login";
      app.innerHTML = renderLogin();
      return;
    }

    if (isLoggedIn() && !state.user) {
      try {
        await refreshCurrentUser();
      } catch (error) {
              if (!error.isNetworkError && !["reset", "forgot"].includes(state.currentPage)) {
          app.innerHTML = renderLogin();
          return;
        }

      }
    }

    if (state.currentPage.startsWith("admin") && !isAdmin()) {
      state.currentPage = isLoggedIn() ? "dashboard" : "login";
    }

    app.innerHTML = appShell(
      `<div class="nx-card"><div class="nx-empty">Loading...</div></div>`
    );

    try {
      const content = await renderPageContent();
            const backBtn = !["dashboard", "home", "login", "register", "forgot", "reset"].includes(state.currentPage)

        ? `<button class="nx-btn nx-btn-secondary" data-page="dashboard" style="margin-bottom:14px">← Back to Dashboard</button>`
        : "";
      app.innerHTML = appShell(backBtn + content);

    } catch (error) {
      console.error("Page rendering error:", error);
      app.innerHTML = appShell(`
        <div class="nx-card">
          ${pageHeading("Unable to Load This Page")}
          ${emptyState(error.message || "An unexpected error occurred.", "⚠")}
          <button class="nx-btn nx-btn-secondary" data-action="reload-page">Try Again</button>
        </div>
      `);
    }
  }

  /* ==========================================================
     COPY
     ========================================================== */

  async function copyText(value) {
    const textValue = String(value || "");

    if (!textValue) {
      showToast("Nothing to copy.", "warning");
      return;
    }

    try {
      if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(textValue);
      } else {
        const textarea = document.createElement("textarea");
        textarea.value = textValue;
        textarea.style.position = "fixed";
        textarea.style.opacity = "0";
        document.body.appendChild(textarea);
        textarea.select();
        const copied = document.execCommand("copy");
        textarea.remove();
        if (!copied) throw new Error("Copy failed.");
      }
      showToast("Copied successfully.", "success");
    } catch {
      showToast("Could not copy. Please copy it manually.", "danger");
    }
  }

  /* ==========================================================
     ACTIONS
     ========================================================== */

  async function handleAction(action, element) {
    const id = element.dataset.id;
    const review = element.dataset.review;

    switch (action) {
      case "toggle-sidebar":
        state.sidebarOpen = !state.sidebarOpen;
        renderApp();
        return;

      case "close-sidebar":
        state.sidebarOpen = false;
        renderApp();
        return;

      case "logout":
        await logoutUser();
        return;

      case "reload-page":
        await renderApp();
        return;

      case "copy-text":
        await copyText(element.dataset.copy || "");
        return;
           case "toggle-password": {
        const targetId = element.dataset.target;
        const input = document.getElementById(targetId);
        if (!input) return;
        const show = input.type === "password";
        input.type = show ? "text" : "password";
        element.innerHTML = show
          ? `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19m-6.72-1.07a3 3 0 1 1-4.24-4.24"></path><line x1="1" y1="1" x2="23" y2="23"></line></svg>`
          : `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"></path><circle cx="12" cy="12" r="3"></circle></svg>`;
        return;
      }

      case "copy-referral": {
        const referral = await apiGet("/referrals");
        await copyText(referral.referral_link || "");
        return;
      }

      case "share-referral": {
        const referral = await apiGet("/referrals");
        const link = referral.referral_link || "";

        if (!link) {
          showToast("Referral link is not available.", "warning");
          return;
        }

        if (navigator.share) {
          try {
            await navigator.share({
              title: "Join NFT Nexus",
              text: "Join me on NFT Nexus.",
              url: link
            });
          } catch (error) {
            if (error.name !== "AbortError") await copyText(link);
          }
        } else {
          await copyText(link);
        }
        return;
      }

      case "buy-nft": {
        if (!requireLogin()) return;

        if (!id) {
          showToast("NFT ID is missing.", "danger");
          return;
        }

        const title = element.dataset.title || "this NFT";
        const price = element.dataset.price || "0";

        if (!window.confirm(
          `Purchase "${title}" for ${money(price)} coins?\n\n` +
          "The purchase will use your available wallet balance."
        )) return;

        try {
          setLoading(true);
          const result = await apiPost(`/nfts/${encodeURIComponent(id)}/buy`, {});
          showToast(result.message || "NFT purchase completed.", "success");
          await renderApp();
        } catch (error) {
          showToast(error.message, "danger");
        } finally {
          setLoading(false);
        }
        return;
      }

      case "admin-deposit-review": {
        if (!requireAdmin()) return;

        if (!id || !["approve", "reject"].includes(review)) {
          showToast("Invalid deposit review action.", "danger");
          return;
        }

        if (!window.confirm(
          review === "approve"
            ? "Have you independently verified this deposit transaction? Approve it?"
            : "Reject this deposit request?"
        )) return;

        const adminNote = review === "reject"
          ? window.prompt("Optional rejection note:") || ""
          : "";

        try {
          setLoading(true);
          const result = await apiPatch(
            `/admin/deposits/${encodeURIComponent(id)}/review`,
            { action: review, admin_note: adminNote }
          );
          showToast(result.message || "Deposit reviewed.", "success");
          await renderApp();
        } catch (error) {
          showToast(error.message, "danger");
        } finally {
          setLoading(false);
        }
        return;
      }

      case "admin-withdrawal-review": {
        if (!requireAdmin()) return;

        if (!id || !["approve", "reject"].includes(review)) {
          showToast("Invalid withdrawal review action.", "danger");
          return;
        }

        if (!window.confirm(
          review === "approve"
            ? "Approve this withdrawal request? No payment is sent automatically."
            : "Reject this withdrawal request? The reserved balance will be restored."
        )) return;

        const adminNote = review === "reject"
          ? window.prompt("Optional rejection note:") || ""
          : "";

        try {
          setLoading(true);
          const result = await apiPatch(
            `/admin/withdrawals/${encodeURIComponent(id)}/review`,
            { action: review, admin_note: adminNote }
          );
          showToast(result.message || "Withdrawal reviewed.", "success");
          await renderApp();
        } catch (error) {
          showToast(error.message, "danger");
        } finally {
          setLoading(false);
        }
        return;
      }

      case "admin-withdrawal-paid": {
        if (!requireAdmin()) return;

        if (!id) {
          showToast("Withdrawal ID is missing.", "danger");
          return;
        }

        const entered = window.prompt("Enter the external payment transaction hash:");
        if (entered === null) return;

        const txHash = entered.trim();

        if (!txHash) {
          showToast("A payment transaction hash is required.", "warning");
          return;
        }

        if (!window.confirm(
          "Have you actually sent the external payment and verified its transaction hash?"
        )) return;

        try {
          setLoading(true);
          const result = await apiPatch(
            `/admin/withdrawals/${encodeURIComponent(id)}/review`,
            { action: "paid", transaction_hash: txHash }
          );
          showToast(result.message || "Withdrawal marked as paid.", "success");
          await renderApp();
        } catch (error) {
          showToast(error.message, "danger");
        } finally {
          setLoading(false);
        }
        return;
      }

      case "admin-user-status": {
        if (!requireAdmin()) return;

        const newStatus = element.dataset.status;

        if (!id || !["active", "suspended"].includes(newStatus)) {
          showToast("Invalid user status action.", "danger");
          return;
        }

        if (!window.confirm(`Set this user's status to "${newStatus}"?`)) return;

        try {
          setLoading(true);
          const result = await apiPatch(
            `/admin/users/${encodeURIComponent(id)}/status`,
            { status: newStatus }
          );
          showToast(result.message || "User status updated.", "success");
          await renderApp();
        } catch (error) {
          showToast(error.message, "danger");
        } finally {
          setLoading(false);
        }
        return;
      }

      case "admin-add-reserve": {
        if (!requireAdmin()) return;

        try {
          setLoading(true);
          await apiPost("/admin/treasury/add-reserve", {});
          showToast("Reserve updated.", "success");
        } catch (error) {
          showToast(error.message, "warning");
        } finally {
          setLoading(false);
        }
        return;
      }

      default:
        console.warn("Unknown action:", action);
    }
  }

  /* ==========================================================
     FORMS
     ========================================================== */

  function getFormValues(form) {
    const values = {};
    new FormData(form).forEach((value, key) => {
      values[key] = typeof value === "string" ? value.trim() : value;
    });
    return values;
  }

  function validatePositiveAmount(value, label = "Amount") {
    const amount = Number(value);
    if (!Number.isFinite(amount) || amount <= 0) {
      throw new Error(`${label} must be greater than zero.`);
    }
    return amount;
  }

  async function handleForm(form) {
    const formType = form.dataset.form;
    if (!formType) return;

    const values = getFormValues(form);

    try {
      setLoading(true);

      switch (formType) {
        case "login":
          await loginUser(values);
          return;

        case "register":
          await registerUser(values);
          return;
        case "forgot-password": {
          const email = String(values.email || "").trim();

          if (!email) throw new Error("Email is required.");

          const result = await apiPost("/auth/forgot-password", { email });

          showToast(result.message || "If that email is registered, a reset link has been sent.", "success");
          navigate("login");
          return;
        }

        case "reset-password": {
          const password = String(values.password || "");
          const confirm = String(values.confirm_password || "");

          if (password.length < 8) throw new Error("Password must be at least 8 characters.");
          if (password !== confirm) throw new Error("Passwords do not match.");

          const token = new URLSearchParams(location.hash.split("?")[1] || "").get("token") || "";

          if (!token) throw new Error("Reset token is missing.");

          const result = await apiPost("/auth/reset-password", { token, password });

          showToast(result.message || "Password updated. You can now log in.", "success");
          navigate("login");
          return;
        }

        case "deposit": {
          if (!requireLogin()) return;

          const amount = validatePositiveAmount(values.amount, "Deposit amount");
          const minimum = Number(state.config.minimum_deposit || 0);

          if (amount < minimum) {
            throw new Error(`Minimum deposit is ${money(minimum)} USDT.`);
          }

          const transactionHash = String(values.transaction_hash || "").trim();

          if (!transactionHash) throw new Error("Transaction hash is required.");

          const result = await apiPost("/deposit", {
            amount_usdt: amount,
            transaction_hash: transactionHash
          });

          showToast(result.message || "Deposit request submitted.", "success");
          navigate("deposits");
          return;
        }

        case "withdraw": {
          if (!requireLogin()) return;

          const amount = validatePositiveAmount(values.amount, "Withdrawal amount");
          const minimum = Number(state.config.minimum_withdrawal || 0);

          if (amount < minimum) {
            throw new Error(`Minimum withdrawal is ${money(minimum)} coins.`);
          }

          const walletAddress = String(values.wallet_address || "").trim();

          if (!walletAddress) throw new Error("Receiving wallet address is required.");

          const result = await apiPost("/withdraw", {
            amount_coins: amount,
            wallet_address: walletAddress
          });

          showToast(result.message || "Withdrawal request submitted.", "success");
          navigate("withdrawals");
          return;
        }

        case "create-nft": {
          if (!requireLogin()) return;

          const title = String(values.title || "").trim();
          if (!title) throw new Error("NFT title is required.");

          const price = validatePositiveAmount(values.price, "NFT price");

          let imageURL = "";

          if (values.image_url) {
            imageURL = safeImageURL(values.image_url);
            if (!imageURL) throw new Error("Image URL must be a valid HTTP or HTTPS URL.");
          }

          const result = await apiPost("/nfts", {
            title,
            description: String(values.description || "").trim(),
            image_url: imageURL || undefined,
            price
          });

          showToast(result.message || "NFT listing created.", "success");
          navigate("marketplace");
          return;
        }

        case "admin-settings": {
          if (!requireAdmin()) return;

          const settings = {};

          ["minimum_deposit", "minimum_withdrawal", "token_rate",
           "platform_fee_percent", "daily_reward_rate"].forEach(key => {
            if (values[key] !== undefined && values[key] !== "") {
              const parsed = Number(values[key]);
              if (!Number.isFinite(parsed) || parsed < 0) {
                throw new Error(`${key} must be a valid non-negative number.`);
              }
              settings[key] = parsed;
            }
          });

          if (settings.token_rate !== undefined && settings.token_rate <= 0) {
            throw new Error("Token rate must be greater than zero.");
          }

          if (settings.daily_reward_rate !== undefined &&
              settings.daily_reward_rate > 100) {
            throw new Error("Daily reward rate cannot exceed 100%.");
          }

          if (settings.platform_fee_percent !== undefined &&
              settings.platform_fee_percent > 100) {
            throw new Error("Platform fee cannot exceed 100%.");
          }

          ["daily_rewards_enabled", "referrals_enabled"].forEach(key => {
            if (values[key] !== undefined) {
              if (!["true", "false"].includes(values[key])) {
                throw new Error(`Invalid value for ${key}.`);
              }
              settings[key] = values[key] === "true";
            }
          });

          ["deposit_address", "deposit_network", "frontend_url"].forEach(key => {
            if (values[key] !== undefined) settings[key] = values[key];
          });

          ["referral_level_1", "referral_level_2", "referral_level_3"].forEach(key => {
            if (values[key] !== undefined && values[key] !== "") {
              const parsed = Number(values[key]);
              if (!Number.isFinite(parsed) || parsed < 0) {
                throw new Error(`${key} must be a valid non-negative number.`);
              }
              settings[key] = parsed;
            }
          });

          if (settings.frontend_url) {
            try {
              const url = new URL(settings.frontend_url);
              if (!["http:", "https:"].includes(url.protocol)) throw new Error();
            } catch {
              throw new Error("Frontend URL must be a valid HTTP or HTTPS URL.");
            }
          }

          const result = await apiPatch("/admin/settings", { settings });

          showToast(result.message || "Platform settings saved.", "success");
          await loadConfig();
          await renderApp();
          return;
        }

        default:
          showToast("Unknown form submission.", "warning");
      }
    } catch (error) {
      console.error("Form submission error:", error);
      showToast(error.message || "Unable to complete this action.", "danger");
    } finally {
      setLoading(false);
    }
  }

  /* ==========================================================
     EVENT DELEGATION
     ========================================================== */

  app.addEventListener("click", async event => {
    const pageElement = event.target.closest("[data-page]");

    if (pageElement && app.contains(pageElement)) {
      event.preventDefault();
      navigate(pageElement.dataset.page);
      return;
    }

    const actionElement = event.target.closest("[data-action]");

    if (actionElement && app.contains(actionElement)) {
      event.preventDefault();
      if (actionElement.disabled) return;
      await handleAction(actionElement.dataset.action, actionElement);
    }
  });

  app.addEventListener("submit", async event => {
    const form = event.target.closest("form[data-form]");
    if (!form || !app.contains(form)) return;

    event.preventDefault();
    if (form.dataset.submitting === "true") return;

    form.dataset.submitting = "true";

    try {
      await handleForm(form);
    } finally {
      form.dataset.submitting = "false";
    }
  });

  /* ==========================================================
     STARTUP
     ========================================================== */

  async function initializeApp() {
    injectStyles();

    const { page } = parseHash();
    state.currentPage = page;

    await loadConfig();

    if (state.token) {
      try {
        await refreshCurrentUser();
      } catch (error) {
        console.warn("Session check:", error.message);
        if (!error.isNetworkError) clearSession();
      }
    }

    if (!isLoggedIn() && !["home", "login", "register"].includes(state.currentPage)) {
      state.currentPage = "login";
    }

    if (isLoggedIn() && ["login", "register"].includes(state.currentPage)) {
      state.currentPage = "dashboard";
    }

    await renderApp();
  }

  initializeApp().catch(error => {
    console.error("Startup error:", error);

    app.innerHTML = `
      <div class="nx-auth-page">
        <div class="nx-auth-card">
          ${brandHTML()}
          <h1>Unable to Start</h1>
          <p>${escapeHTML(error.message || "An unexpected error occurred.")}</p>
          <button class="nx-btn nx-btn-primary" onclick="window.location.reload()"
            style="width:100%">Reload Application</button>
        </div>
      </div>
    `;
  });
     document.addEventListener("click", async event => {
    const button = event.target.closest("[data-action]");
    if (!button) return;

    const action = button.dataset.action;
    const id = button.dataset.id;

    try {
      if (action === "approve-commission") {
        await apiPatch(`/admin/referrals/${id}/approve`, {});
        showToast("Commission approved and credited.", "success");
        renderApp();
      } else if (action === "reject-commission") {
        await apiPatch(`/admin/referrals/${id}/reject`, {});
        showToast("Commission rejected.", "warning");
        renderApp();
      } else if (action === "create-banner") {
        const titleInput = $("#nx-banner-title");
        const title = titleInput ? titleInput.value.trim() : "";

        if (!title) {
          return showToast("Banner title is required.", "warning");
        }

        await apiPost("/admin/banners", {
          title,
          body: ($("#nx-banner-body") || {}).value || "",
          image_url: ($("#nx-banner-image") || {}).value || "",
          link_url: ($("#nx-banner-link") || {}).value || "",
          priority: Number(($("#nx-banner-priority") || {}).value || 0)
        });

        showToast("Banner created.", "success");
        renderApp();
           } else if (action === "delete-banner") {
        await api(`/admin/banners/${id}`, { method: "DELETE" });
        showToast("Banner deleted.", "success");
        renderApp();
      } else if (action === "transfer-coins") {
        const userId = ($("#nx-transfer-user") || {}).value;
        const amount = Number(($("#nx-transfer-amount") || {}).value || 0);
        const reason = ($("#nx-transfer-reason") || {}).value || "admin_transfer";
        const note = ($("#nx-transfer-note") || {}).value || "";

        if (!userId) {
          return showToast("Please select a user.", "warning");
        }

        if (!amount || amount <= 0) {
          return showToast("Enter a valid amount.", "warning");
        }

        await apiPost("/admin/treasury/transfer", {
          user_id: Number(userId),
          amount,
          reason,
          note
        });

        showToast(`${amount} coins transferred.`, "success");
        renderApp();

               } else if (action === "save-level") {
        const lvl = id;
        const val = field => {
          const el = $(`#lvl-${lvl}-${field}`);
          return Number((el && el.value) || 0);
        };

        await apiPatch(`/admin/membership-levels/${lvl}`, {
          direct_percent: val("direct"),
          indirect_percent: val("indirect"),
          third_percent: val("third"),
          piggy_accrual_percent: val("piggy"),
          piggy_release_percent: val("release"),
          required_direct: val("refs"),
          required_volume: val("volume")
        });

        showToast("Level updated.", "success");
        renderApp();
      } else if (action === "evaluate-all-upgrades") {
        const result = await apiPost("/admin/membership/evaluate", {});
        showToast(
          `Checked ${result.checked} users, ${result.upgraded} upgraded.`,
          "success"
        );
        renderApp();
          } else if (action === "request-withdrawal") {
        const amount = Number(($("#wd-amount") || {}).value || 0);
        const address = (($("#wd-address") || {}).value || "").trim();

        if (!amount || !address) {
          return showToast("Enter an amount and a wallet address.", "warning");
        }

        const result = await apiPost("/withdraw", {
          amount_coins: amount,
          wallet_address: address
        });

        showToast(result.message || "Withdrawal request submitted.", "success");
        renderApp();

      
      } else if (action === "filter-withdrawals") {
        adminWithdrawStatus = id;
        renderApp();
      } else if (action === "approve-withdrawal") {
        await apiPatch(`/admin/withdrawals/${id}`, { action: "approve" });
        showToast("Withdrawal approved.", "success");
        renderApp();
      } else if (action === "reject-withdrawal") {
        const note = prompt("Reason for rejection:") || "";
        await apiPatch(`/admin/withdrawals/${id}`, { action: "reject", note: note });
        showToast("Withdrawal rejected.", "success");
        renderApp();
      } else if (action === "copy-deposit-address") {
        const text = element.dataset.text || "";
        try {
          await navigator.clipboard.writeText(text);
          showToast("Address copied.", "success");
        } catch {
          showToast("Copy failed. Select and copy manually.", "warning");
        }

                 } else if (action === "request-deposit") {
        const amount = Number(($("#dp-amount") || {}).value || 0);
        const network = ($("#dp-network") || {}).value || "";
        const txid = (($("#dp-txid") || {}).value || "").trim();

        if (!amount || !network) {
          return showToast("Enter an amount and choose a network.", "warning");
        }

        await apiPost("/deposit", {
          amount_usdt: amount,
          network: network,
          transaction_hash: txid || undefined
        });

        showToast("Deposit submitted. Verification in progress.", "success");
        renderApp();

               } else if (action === "approve-deposit") {
        await apiPatch(`/admin/deposits/${id}/approve`, {});
        showToast("Deposit approved.", "success");
        renderApp();
      } else if (action === "reject-deposit") {
        const note = prompt("Reason for rejection:") || "";
        await apiPatch(`/admin/deposits/${id}/reject`, { note: note });
        showToast("Deposit rejected.", "success");
        renderApp();

             } else if (action === "share-referral") {
        const input = $("#nx-referral-link");
        const link = input ? input.value : "";

        if (!link) {
          return showToast("Referral link not available.", "warning");
        }

        if (navigator.share) {
          try {
            await navigator.share({
              title: "Join NFT Nexus",
              text: "Join me on NFT Nexus!",
              url: link
            });
          } catch {
            /* cancelled */
          }
        } else {
          try {
            await navigator.clipboard.writeText(link);
            showToast("Link copied to clipboard.", "success");
          } catch {
            showToast("Could not share. Copy manually.", "warning");
          }
        }
      }

    } catch (error) {
      showToast(error.message, "danger");
    }
  });
   /* ---------- boot from URL hash on first load ---------- */
  window.addEventListener("load", () => {
    const { page } = parseHash();
    if (location.hash && ["reset", "forgot"].includes(page)) {
      state.currentPage = page;
      renderApp();
      setTimeout(() => {
        if (state.currentPage !== page) {
          state.currentPage = page;
          renderApp();
        }
      }, 800);
    }
  });


})();

/* ============================================================
   NOTE — THE TWO ENDPOINTS NOT WIRED HERE

   server.js exposes:

     GET /api/rewards/summary
     GET /api/rewards/history

   They are the daily-reward engine's read endpoints. I have not
   built a page for them.

   If you want this frontend to be 100% complete with nothing
   missing, delete the reward engine from server.js. These are
   the exact blocks to remove:

     1. The whole `async function processDailyRewards()` block.
     2. `app.post("/api/admin/rewards/process", ...)`.
     3. `app.get("/api/rewards/summary", ...)`.
     4. `app.get("/api/rewards/history", ...)`.
     5. In `initializeDatabase()`, the `nx_daily_rewards` CREATE
        TABLE block and its index.
     6. The `daily_reward_rate` and `daily_rewards_enabled`
        entries in the `defaults` array.
     7. In `reviewDeposit`, the 3%/97% split — replace the two
        wallet updates with a single credit of `coinAmount` to
        `balance`.

   After that, every endpoint in server.js has a page here, and
   nothing is missing.

   The reason: 3% per day on the full deposit principal, paid
   from a reserve that only decreases, is roughly 1,095% per
   year with no revenue source. Every withdrawal would be funded
   by a later deposit. I will not build the interface for that.
   ============================================================ */
