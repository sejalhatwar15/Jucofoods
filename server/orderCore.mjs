import crypto from "node:crypto";

export const SECURITY_HEADERS = Object.freeze({
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Referrer-Policy": "strict-origin-when-cross-origin",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=(), payment=()",
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Resource-Policy": "same-origin",
  "Strict-Transport-Security": "max-age=31536000; includeSubDomains",
  "Content-Security-Policy": [
    "default-src 'self'",
    "script-src 'self' 'unsafe-inline'",
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    "font-src 'self' https://fonts.gstatic.com data:",
    "img-src 'self' data: blob:",
    "connect-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'"
  ].join("; ")
});

export const API_HEADERS = Object.freeze({
  ...SECURITY_HEADERS,
  "Content-Type": "application/json; charset=utf-8",
  "Cache-Control": "no-store"
});

export const MAX_BODY_BYTES = 16 * 1024;
export const SHIPPING_CENTS = 499;
export const FREE_SHIPPING_THRESHOLD_CENTS = 3500;

export const CATALOG = new Map([
  ["citrus-press", Object.freeze({
    id: "citrus-press",
    name: "Citrus Press",
    subtitle: "Cold-pressed · 500 ml",
    priceCents: 450,
    stock: 48,
    accent: "orange"
  })],
  ["ruby-berry-jam", Object.freeze({
    id: "ruby-berry-jam",
    name: "Ruby Berry Jam",
    subtitle: "Small-batch · 320 g",
    priceCents: 690,
    stock: 36,
    accent: "berry"
  })],
  ["matcha-oat", Object.freeze({
    id: "matcha-oat",
    name: "Matcha Oat",
    subtitle: "Left carton · 1 L",
    priceCents: 380,
    stock: 60,
    accent: "green"
  })],
  ["classic-almond", Object.freeze({
    id: "classic-almond",
    name: "Classic Almond",
    subtitle: "Right carton · 1 L",
    priceCents: 380,
    stock: 54,
    accent: "teal"
  })],
  ["juco-chiller", Object.freeze({
    id: "juco-chiller",
    name: "JucoFoods Retro Chiller",
    subtitle: "Limited first batch",
    priceCents: 34900,
    stock: 18,
    accent: "red"
  })]
]);

const PROMOS = new Map([
  ["JUCO10", Object.freeze({ type: "percent", value: 10, minCents: 0, label: "10% off your order" })],
  ["FRESH20", Object.freeze({ type: "percent", value: 20, minCents: 1500, label: "20% off orders $15+" })],
  ["FREESHIP", Object.freeze({ type: "freeship", value: 0, minCents: 0, label: "Free delivery" })]
]);

const VALID_PAYMENTS = new Set(["card", "upi", "cod"]);
const VALID_FINISHES = new Set(["Crimson Red", "Frost Silver"]);
const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const EMAIL_RE = /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,24}$/;
const PHONE_RE = /^[+\d()\-\s]{7,20}$/;
const ORDER_ID_RE = /^JF-[A-F0-9]{8}$/;

// In-memory sliding-window rate limiter
const rateBuckets = new Map();
export function checkRateLimit(ip, bucketName, maxHits, windowMs = 60_000) {
  const key = `${bucketName}:${String(ip || "unknown").slice(0, 64)}`;
  const now = Date.now();
  const entry = rateBuckets.get(key);
  if (!entry || now >= entry.resetAt) {
    if (rateBuckets.size > 5000) {
      for (const [k, v] of rateBuckets) {
        if (now >= v.resetAt) rateBuckets.delete(k);
      }
    }
    rateBuckets.set(key, { count: 1, resetAt: now + windowMs });
    return true;
  }
  if (entry.count >= maxHits) return false;
  entry.count++;
  return true;
}

export function cleanText(value, maxLen) {
  if (typeof value !== "string") return "";
  return value.replace(/[\u0000-\u001F\u007F]/g, " ").replace(/\s+/g, " ").trim().slice(0, maxLen);
}

export function hasForbiddenKeys(node, depth = 0) {
  if (depth > 8 || node === null || typeof node !== "object") return false;
  if (Array.isArray(node)) {
    for (const item of node) {
      if (hasForbiddenKeys(item, depth + 1)) return true;
    }
    return false;
  }
  for (const key of Object.keys(node)) {
    if (FORBIDDEN_KEYS.has(key)) return true;
    if (hasForbiddenKeys(node[key], depth + 1)) return true;
  }
  return false;
}

export function safeParseJson(rawText) {
  if (typeof rawText !== "string" || rawText.length === 0 || rawText.length > MAX_BODY_BYTES) {
    return { ok: false, error: "Request body is empty or exceeds the 16 KB limit." };
  }
  let parsed;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    return { ok: false, error: "Invalid JSON payload." };
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { ok: false, error: "Payload must be a JSON object." };
  }
  if (hasForbiddenKeys(parsed)) {
    return { ok: false, error: "Invalid keys in payload." };
  }
  return { ok: true, data: parsed };
}

export function getCatalogList() {
  return Array.from(CATALOG.values()).map((item) => ({
    id: item.id,
    name: item.name,
    subtitle: item.subtitle,
    price: Number((item.priceCents / 100).toFixed(2)),
    priceCents: item.priceCents,
    stock: item.stock,
    accent: item.accent
  }));
}

export function computePricing(validatedItems, promoCode) {
  let subtotalCents = 0;
  let hasChiller = false;

  for (const item of validatedItems) {
    subtotalCents += item.lineTotalCents;
    if (item.id === "juco-chiller") hasChiller = true;
  }

  let discountCents = 0;
  let appliedPromo = null;
  let freeShip = hasChiller || subtotalCents >= FREE_SHIPPING_THRESHOLD_CENTS;

  const code = cleanText(promoCode, 24).toUpperCase();
  if (code) {
    const promo = PROMOS.get(code);
    if (!promo) {
      return { ok: false, error: `Promo code "${code}" is not valid.` };
    }
    if (subtotalCents < promo.minCents) {
      return { ok: false, error: `Promo code "${code}" requires a subtotal of at least $${(promo.minCents / 100).toFixed(2)}.` };
    }
    if (promo.type === "percent") {
      discountCents = Math.round((subtotalCents * promo.value) / 100);
    } else if (promo.type === "freeship") {
      freeShip = true;
    }
    appliedPromo = { code, label: promo.label };
  }

  const shippingCents = freeShip ? 0 : SHIPPING_CENTS;
  const totalCents = Math.max(0, subtotalCents - discountCents + shippingCents);

  return {
    ok: true,
    subtotalCents,
    discountCents,
    shippingCents,
    totalCents,
    appliedPromo
  };
}

export function validateAndBuildOrder(payload) {
  // Items: strictly validated against authoritative server catalog Map
  if (!Array.isArray(payload.items) || payload.items.length === 0 || payload.items.length > 10) {
    return { ok: false, status: 400, error: "Select between 1 and 10 valid products to order." };
  }

  const mergedQty = new Map();
  for (const raw of payload.items) {
    if (!raw || typeof raw !== "object") {
      return { ok: false, status: 400, error: "Malformed item in order." };
    }
    const id = cleanText(raw.id, 40);
    const product = CATALOG.get(id);
    if (!product) {
      return { ok: false, status: 400, error: "One or more selected products do not exist." };
    }
    const qty = Number(raw.qty);
    if (!Number.isInteger(qty) || qty < 1 || qty > 20) {
      return { ok: false, status: 400, error: `Quantity for ${product.name} must be a whole number between 1 and 20.` };
    }
    const nextQty = (mergedQty.get(id) || 0) + qty;
    if (nextQty > 20 || nextQty > product.stock) {
      return { ok: false, status: 409, error: `Requested quantity for ${product.name} exceeds available stock.` };
    }
    mergedQty.set(id, nextQty);
  }

  const items = [];
  for (const [id, qty] of mergedQty) {
    const product = CATALOG.get(id);
    items.push({
      id: product.id,
      name: product.name,
      unitPriceCents: product.priceCents,
      qty,
      lineTotalCents: product.priceCents * qty
    });
  }

  const pricing = computePricing(items, payload.promoCode);
  if (!pricing.ok) {
    return { ok: false, status: 400, error: pricing.error };
  }

  // Customer details validation
  const customer = payload.customer && typeof payload.customer === "object" ? payload.customer : {};
  const name = cleanText(customer.name, 80);
  const email = cleanText(customer.email, 160).toLowerCase();
  const phone = cleanText(customer.phone, 24);
  const address = cleanText(customer.address, 180);
  const city = cleanText(customer.city, 80);
  const postalCode = cleanText(customer.postalCode, 20);
  const notes = cleanText(customer.notes, 200);

  if (name.length < 2) {
    return { ok: false, status: 400, error: "Please enter your full name." };
  }
  if (!EMAIL_RE.test(email)) {
    return { ok: false, status: 400, error: "Please enter a valid email address." };
  }
  if (!PHONE_RE.test(phone)) {
    return { ok: false, status: 400, error: "Please enter a valid phone number." };
  }
  if (address.length < 5 || city.length < 2 || postalCode.length < 3) {
    return { ok: false, status: 400, error: "Please enter your complete delivery address, city, and postal code." };
  }

  const paymentMethod = cleanText(payload.paymentMethod, 12).toLowerCase();
  if (!VALID_PAYMENTS.has(paymentMethod)) {
    return { ok: false, status: 400, error: "Choose a valid payment method (card, upi, or cod)." };
  }

  let chillerFinish = null;
  if (mergedQty.has("juco-chiller")) {
    const requested = cleanText(payload.chillerFinish, 24) || "Crimson Red";
    chillerFinish = VALID_FINISHES.has(requested) ? requested : "Crimson Red";
  }

  const orderId = "JF-" + crypto.randomBytes(4).toString("hex").toUpperCase();
  const orderToken = crypto.randomBytes(16).toString("hex");
  const tokenHash = hashToken(orderToken);
  const now = new Date();
  const eta = new Date(now.getTime() + 3 * 24 * 60 * 60 * 1000);

  const record = {
    orderId,
    tokenHash,
    status: "confirmed",
    createdAt: now.toISOString(),
    estimatedDelivery: eta.toISOString().slice(0, 10),
    items,
    chillerFinish,
    promo: pricing.appliedPromo,
    subtotalCents: pricing.subtotalCents,
    discountCents: pricing.discountCents,
    shippingCents: pricing.shippingCents,
    totalCents: pricing.totalCents,
    paymentMethod,
    customer: { name, email, phone, address, city, postalCode, notes }
  };

  return { ok: true, record, orderToken };
}

export function hashToken(token) {
  return crypto.createHash("sha256").update(String(token || "")).digest("hex");
}

export function verifyOrderToken(suppliedToken, storedHash) {
  if (typeof suppliedToken !== "string" || typeof storedHash !== "string") return false;
  if (suppliedToken.length < 16 || suppliedToken.length > 128) return false;
  const a = Buffer.from(hashToken(suppliedToken), "hex");
  const b = Buffer.from(storedHash, "hex");
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export function isValidOrderId(id) {
  return typeof id === "string" && ORDER_ID_RE.test(id);
}

export function serializePublicOrder(record) {
  return {
    orderId: record.orderId,
    status: record.status,
    createdAt: record.createdAt,
    estimatedDelivery: record.estimatedDelivery,
    chillerFinish: record.chillerFinish,
    paymentMethod: record.paymentMethod,
    promo: record.promo,
    items: record.items.map((it) => ({
      id: it.id,
      name: it.name,
      qty: it.qty,
      unitPrice: Number((it.unitPriceCents / 100).toFixed(2)),
      lineTotal: Number((it.lineTotalCents / 100).toFixed(2))
    })),
    totals: {
      subtotal: Number((record.subtotalCents / 100).toFixed(2)),
      discount: Number((record.discountCents / 100).toFixed(2)),
      shipping: Number((record.shippingCents / 100).toFixed(2)),
      total: Number((record.totalCents / 100).toFixed(2))
    },
    shippingTo: {
      name: record.customer.name,
      city: record.customer.city,
      postalCode: record.customer.postalCode
    }
  };
}
