const express = require("express");
const cors = require("cors");
const fetch = require("node-fetch");
const crypto = require("crypto");

const app = express();
app.use(cors());
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

// ── CONFIG ──────────────────────────────────────────────
const SB_URL = "https://abdwbqnvzaprsmnvfbnl.supabase.co";
const SB_SERVICE_KEY = process.env.SUPABASE_SERVICE_KEY || "";
const CASHFREE_SECRET = process.env.CASHFREE_SECRET || "";
const PORT = process.env.PORT || 3000;

// ── SUPABASE HELPERS ────────────────────────────────────
async function sbQuery(endpoint, method = "GET", body = null, token = null) {
  const headers = {
    "Content-Type": "application/json",
    "apikey": SB_SERVICE_KEY,
    "Authorization": `Bearer ${SB_SERVICE_KEY}`,
  };
  if (token) headers["Authorization"] = `Bearer ${token}`;
  const res = await fetch(`${SB_URL}${endpoint}`, {
    method,
    headers,
    body: body ? JSON.stringify(body) : null,
  });
  return res.json();
}

// Get user by email
async function getUserByEmail(email) {
  const data = await sbQuery(`/rest/v1/profiles?email=eq.${encodeURIComponent(email)}&select=*`);
  return Array.isArray(data) ? data[0] : null;
}

// Update user plan
async function updateUserPlan(userId, plan, trialEnd = null) {
  const body = { plan, updated_at: new Date().toISOString() };
  if (trialEnd) body.trial_ends_at = trialEnd;
  await sbQuery(`/rest/v1/profiles?id=eq.${userId}`, "PATCH", body);
}

// Get user profile
async function getProfile(userId) {
  const data = await sbQuery(`/rest/v1/profiles?id=eq.${userId}&select=*`);
  return Array.isArray(data) ? data[0] : null;
}

// ── ROUTES ──────────────────────────────────────────────

// Health check
app.get("/", (req, res) => {
  res.json({ status: "✅ Vexula Backend Running", version: "1.0.0" });
});

// ── CHECK TRIAL STATUS ──────────────────────────────────
// Called by frontend to check if user's trial is active or expired
app.post("/api/check-trial", async (req, res) => {
  try {
    const { user_id } = req.body;
    if (!user_id) return res.json({ status: "error", message: "Missing user_id" });

    const profile = await getProfile(user_id);

    if (!profile) {
      // Create profile with 14-day trial
      const trialEnd = new Date();
      trialEnd.setDate(trialEnd.getDate() + 14);
      await sbQuery("/rest/v1/profiles", "POST", {
        id: user_id,
        plan: "trial",
        trial_ends_at: trialEnd.toISOString(),
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      });
      return res.json({
        status: "trial",
        plan: "trial",
        trial_ends_at: trialEnd.toISOString(),
        days_left: 14,
        message: "14-day free trial started!",
      });
    }

    const now = new Date();
    const trialEnd = profile.trial_ends_at ? new Date(profile.trial_ends_at) : null;
    const daysLeft = trialEnd ? Math.ceil((trialEnd - now) / (1000 * 60 * 60 * 24)) : 0;

    if (profile.plan === "pro" || profile.plan === "enterprise") {
      return res.json({ status: "active", plan: profile.plan, message: "Active paid plan" });
    }

    if (trialEnd && now > trialEnd) {
      return res.json({ status: "expired", plan: "trial", days_left: 0, message: "Trial expired. Please upgrade to continue." });
    }

    return res.json({
      status: "trial",
      plan: "trial",
      trial_ends_at: profile.trial_ends_at,
      days_left: Math.max(0, daysLeft),
      message: `${Math.max(0, daysLeft)} days left in your free trial`,
    });
  } catch (err) {
    res.json({ status: "error", message: err.message });
  }
});

// ── CREATE PAYMENT ORDER ─────────────────────────────────
// Creates a Cashfree payment order for a specific plan
app.post("/api/create-payment", async (req, res) => {
  try {
    const { user_id, email, plan } = req.body;
    if (!user_id || !email || !plan) return res.json({ status: "error", message: "Missing fields" });

    const amount = plan === "enterprise" ? 24999 : 8299;
    const planName = plan === "enterprise" ? "Vexula Enterprise" : "Vexula Pro";

    // Return Cashfree payment link directly
    const paymentLink = plan === "enterprise"
      ? "https://payments.cashfree.com/links?code=Oafm112r20lg_AAAAAAATxww"
      : "https://payments.cashfree.com/links?code=wafm0kcp0v5g_AAAAAAATxww";

    // Log payment attempt in Supabase
    await sbQuery("/rest/v1/payment_logs", "POST", {
      user_id,
      email,
      plan,
      amount,
      status: "pending",
      created_at: new Date().toISOString(),
    }).catch(() => {}); // ignore if table doesn't exist yet

    res.json({
      status: "ok",
      payment_link: paymentLink,
      amount,
      plan: planName,
      message: `Redirecting to ${planName} payment`,
    });
  } catch (err) {
    res.json({ status: "error", message: err.message });
  }
});

// ── CASHFREE WEBHOOK ─────────────────────────────────────
// Cashfree calls this when payment is successful
app.post("/api/webhook/cashfree", async (req, res) => {
  try {
    const payload = req.body;
    console.log("Cashfree webhook received:", JSON.stringify(payload));

    // Verify webhook signature
    const signature = req.headers["x-webhook-signature"];
    if (CASHFREE_SECRET && signature) {
      const expectedSig = crypto
        .createHmac("sha256", CASHFREE_SECRET)
        .update(JSON.stringify(payload))
        .digest("base64");
      if (signature !== expectedSig) {
        console.log("Invalid webhook signature");
        return res.status(400).json({ status: "invalid signature" });
      }
    }

    const event = payload?.type || payload?.event;
    const data = payload?.data || payload;

    // Payment successful
    if (event === "PAYMENT_SUCCESS" || event === "payment.success" || data?.payment?.payment_status === "SUCCESS") {
      const customerEmail = data?.customer?.customer_email || data?.order?.customer_email;
      const linkId = data?.link?.link_id || data?.payment?.cf_link_id;

      // Determine plan from link ID or amount
      const amount = data?.payment?.payment_amount || data?.order?.order_amount;
      const plan = amount >= 24000 ? "enterprise" : "pro";

      if (customerEmail) {
        // Find user by email and upgrade their plan
        const user = await getUserByEmail(customerEmail);
        if (user) {
          await updateUserPlan(user.id, plan);
          console.log(`✅ Upgraded ${customerEmail} to ${plan}`);
        } else {
          // Store pending upgrade by email
          await sbQuery("/rest/v1/pending_upgrades", "POST", {
            email: customerEmail,
            plan,
            payment_data: JSON.stringify(data),
            created_at: new Date().toISOString(),
          }).catch(() => {});
          console.log(`⏳ Pending upgrade stored for ${customerEmail}`);
        }
      }
      return res.json({ status: "ok", message: "Payment processed" });
    }

    res.json({ status: "ok", message: "Webhook received" });
  } catch (err) {
    console.error("Webhook error:", err);
    res.json({ status: "error", message: err.message });
  }
});

// ── MANUALLY UPGRADE USER ────────────────────────────────
// Admin endpoint to manually upgrade a user
app.post("/api/upgrade-user", async (req, res) => {
  try {
    const { user_id, plan, admin_key } = req.body;
    if (admin_key !== process.env.ADMIN_KEY) {
      return res.status(401).json({ status: "unauthorized" });
    }
    await updateUserPlan(user_id, plan);
    res.json({ status: "ok", message: `User upgraded to ${plan}` });
  } catch (err) {
    res.json({ status: "error", message: err.message });
  }
});

// ── GET ALL USERS (Admin) ────────────────────────────────
app.post("/api/admin/users", async (req, res) => {
  try {
    const { admin_key } = req.body;
    if (admin_key !== process.env.ADMIN_KEY) {
      return res.status(401).json({ status: "unauthorized" });
    }
    const users = await sbQuery("/rest/v1/profiles?select=*&order=created_at.desc");
    res.json({ status: "ok", users });
  } catch (err) {
    res.json({ status: "error", message: err.message });
  }
});

// ── START SERVER ─────────────────────────────────────────
app.listen(PORT, () => {
  console.log(`✅ Vexula Backend running on port ${PORT}`);
  console.log(`🌐 Health: http://localhost:${PORT}/`);
});

// ── CREATE INVOICE ──────────────────────────────────────
app.post("/api/create-invoice", async (req, res) => {
  try {
    const { user_id, client_id, client_name, amount, description, due_date } = req.body;
    if (!user_id || !amount) return res.json({ status: "error", message: "Missing fields" });

    const invoice = await sbQuery("/rest/v1/invoices", "POST", {
      user_id,
      client_id: client_id || null,
      client_name: client_name || "",
      amount,
      description: description || "",
      due_date: due_date || null,
      status: "pending",
      created_at: new Date().toISOString(),
    });

    res.json({ status: "ok", message: "Invoice created!", invoice });
  } catch (err) {
    res.json({ status: "error", message: err.message });
  }
});
