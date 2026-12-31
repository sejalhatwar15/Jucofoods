import {
  API_HEADERS,
  MAX_BODY_BYTES,
  checkRateLimit,
  getCatalogList,
  isValidOrderId,
  safeParseJson,
  serializePublicOrder,
  validateAndBuildOrder,
  verifyOrderToken
} from "../../server/orderCore.mjs";

// Note: serverless container memory persists across warm invocations;
// switch to @netlify/blobs or @netlify/database when long-term persistence is enabled.
const orderStore = new Map();

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: API_HEADERS
  });
}

export default async (req, context) => {
  const url = new URL(req.url);
  const path = url.pathname.replace(/\/+$/, "") || "/";
  const method = req.method.toUpperCase();
  const ip = context?.ip || "client";

  if (path === "/api/health" && method === "GET") {
    return jsonResponse({ ok: true, service: "jucofoods-api", status: "healthy" });
  }

  if (path === "/api/catalog" && method === "GET") {
    if (!checkRateLimit(ip, "catalog", 60)) {
      return jsonResponse({ error: "Too many requests. Please try again shortly." }, 429);
    }
    return jsonResponse({ products: getCatalogList(), currency: "USD" });
  }

  if (path === "/api/orders" && method === "POST") {
    if (!checkRateLimit(ip, "orders-create", 15)) {
      return jsonResponse({ error: "Too many order attempts. Please wait a minute." }, 429);
    }
    const contentType = (req.headers.get("content-type") || "").toLowerCase();
    if (!contentType.includes("application/json")) {
      return jsonResponse({ error: "Content-Type must be application/json." }, 415);
    }
    const lenHeader = Number(req.headers.get("content-length") || "0");
    if (lenHeader > MAX_BODY_BYTES) {
      return jsonResponse({ error: "Request body exceeds 16 KB limit." }, 413);
    }
    const rawText = await req.text();
    const parsed = safeParseJson(rawText);
    if (!parsed.ok) {
      return jsonResponse({ error: parsed.error }, 400);
    }
    const built = validateAndBuildOrder(parsed.data);
    if (!built.ok) {
      return jsonResponse({ error: built.error }, built.status);
    }
    orderStore.set(built.record.orderId, built.record);
    return jsonResponse({
      order: serializePublicOrder(built.record),
      orderToken: built.orderToken
    }, 201);
  }

  const orderMatch = path.match(/^\/api\/orders\/([^/]+)$/);
  if (orderMatch && method === "GET") {
    if (!checkRateLimit(ip, "orders-read", 40)) {
      return jsonResponse({ error: "Too many requests. Please try again shortly." }, 429);
    }
    const orderId = orderMatch[1].toUpperCase();
    if (!isValidOrderId(orderId)) {
      return jsonResponse({ error: "Invalid order ID format." }, 400);
    }
    const record = orderStore.get(orderId);
    const token = req.headers.get("x-order-token") || url.searchParams.get("token") || "";
    if (!record || !verifyOrderToken(token, record.tokenHash)) {
      return jsonResponse({ error: "Order not found or invalid access token." }, 404);
    }
    return jsonResponse({ order: serializePublicOrder(record) });
  }

  return jsonResponse({ error: "Endpoint not found or method not allowed." }, 404);
};

export const config = {
  path: ["/api/health", "/api/catalog", "/api/orders", "/api/orders/:orderId"]
};
