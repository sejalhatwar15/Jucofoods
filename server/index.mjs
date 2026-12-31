import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  API_HEADERS,
  MAX_BODY_BYTES,
  SECURITY_HEADERS,
  checkRateLimit,
  getCatalogList,
  isValidOrderId,
  safeParseJson,
  serializePublicOrder,
  validateAndBuildOrder,
  verifyOrderToken
} from "./orderCore.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const DATA_DIR = path.join(__dirname, "data");
const ORDERS_FILE = path.join(DATA_DIR, "orders.json");
const PORT = Number(process.env.PORT || 4173);

const ALLOWED_STATIC_EXTENSIONS = new Set([".html", ".webp", ".svg", ".png", ".jpg", ".jpeg", ".css", ".js", ".ico"]);
const MIME = {
  ".html": "text/html; charset=utf-8",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".ico": "image/x-icon"
};

// Publicly served allowlist prevents leaking server/, netlify/, .git/, or orders.json
const ALLOWED_TOP_PATHS = new Set(["index.html", "frames_1080_crisp"]);

fs.mkdirSync(DATA_DIR, { recursive: true });

function loadOrders() {
  try {
    if (!fs.existsSync(ORDERS_FILE)) return new Map();
    const list = JSON.parse(fs.readFileSync(ORDERS_FILE, "utf8"));
    const map = new Map();
    if (Array.isArray(list)) {
      for (const rec of list) {
        if (rec && typeof rec.orderId === "string") map.set(rec.orderId, rec);
      }
    }
    return map;
  } catch {
    return new Map();
  }
}

function persistOrders(map) {
  const tmp = `${ORDERS_FILE}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(Array.from(map.values()), null, 2), { encoding: "utf8", mode: 0o600 });
  fs.renameSync(tmp, ORDERS_FILE);
}

const orders = loadOrders();

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, { ...API_HEADERS, "Content-Length": Buffer.byteLength(body) });
  res.end(body);
}

function readLimitedBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on("data", (chunk) => {
      total += chunk.length;
      if (total > MAX_BODY_BYTES) {
        reject(Object.assign(new Error("Request body exceeds 16 KB limit."), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

function getClientIp(req) {
  return req.socket?.remoteAddress || "local";
}

function serveStatic(req, res, pathname) {
  if (req.method !== "GET" && req.method !== "HEAD") {
    return sendJson(res, 405, { error: "Method not allowed." });
  }
  if (pathname.includes("\0") || pathname.includes("\\")) {
    return sendJson(res, 400, { error: "Invalid path." });
  }
  let decoded;
  try {
    decoded = decodeURIComponent(pathname === "/" ? "/index.html" : pathname);
  } catch {
    return sendJson(res, 400, { error: "Malformed path." });
  }
  if (decoded.includes("\0") || decoded.includes("..") || decoded.includes("\\")) {
    return sendJson(res, 403, { error: "Forbidden." });
  }
  const rel = decoded.replace(/^\/+/, "");
  const topSegment = rel.split("/")[0];
  if (!ALLOWED_TOP_PATHS.has(topSegment)) {
    return sendJson(res, 404, { error: "Not found." });
  }
  const full = path.resolve(ROOT, rel);
  if (!full.startsWith(ROOT + path.sep) && full !== path.join(ROOT, "index.html")) {
    return sendJson(res, 403, { error: "Forbidden." });
  }
  const ext = path.extname(full).toLowerCase();
  if (!ALLOWED_STATIC_EXTENSIONS.has(ext)) {
    return sendJson(res, 404, { error: "Not found." });
  }
  fs.readFile(full, (err, buf) => {
    if (err) {
      return sendJson(res, 404, { error: "Not found." });
    }
    res.writeHead(200, {
      ...SECURITY_HEADERS,
      "Content-Type": MIME[ext] || "application/octet-stream",
      "Cache-Control": ext === ".webp" ? "public, max-age=3600" : "no-cache",
      "Content-Length": buf.length
    });
    res.end(req.method === "HEAD" ? undefined : buf);
  });
}

const server = http.createServer(async (req, res) => {
  res.setHeader("X-Powered-By", "");
  const url = new URL(req.url || "/", `http://${req.headers.host || "127.0.0.1"}`);
  const pathname = url.pathname.replace(/\/+$/, "") || "/";
  const method = (req.method || "GET").toUpperCase();
  const ip = getClientIp(req);

  try {
    if (pathname === "/api/health") {
      if (method !== "GET") return sendJson(res, 405, { error: "Method not allowed." });
      return sendJson(res, 200, { ok: true, service: "jucofoods-api", status: "healthy", ordersCount: orders.size });
    }

    if (pathname === "/api/catalog") {
      if (method !== "GET") return sendJson(res, 405, { error: "Method not allowed." });
      if (!checkRateLimit(ip, "catalog", 60)) return sendJson(res, 429, { error: "Too many requests." });
      return sendJson(res, 200, { products: getCatalogList(), currency: "USD" });
    }

    if (pathname === "/api/orders") {
      if (method !== "POST") return sendJson(res, 405, { error: "Method not allowed." });
      if (!checkRateLimit(ip, "orders-create", 15)) return sendJson(res, 429, { error: "Too many order attempts. Please wait a minute." });
      const contentType = String(req.headers["content-type"] || "").toLowerCase();
      if (!contentType.includes("application/json")) {
        return sendJson(res, 415, { error: "Content-Type must be application/json." });
      }
      const rawBody = await readLimitedBody(req);
      const parsed = safeParseJson(rawBody);
      if (!parsed.ok) return sendJson(res, 400, { error: parsed.error });
      const built = validateAndBuildOrder(parsed.data);
      if (!built.ok) return sendJson(res, built.status, { error: built.error });
      orders.set(built.record.orderId, built.record);
      persistOrders(orders);
      return sendJson(res, 201, {
        order: serializePublicOrder(built.record),
        orderToken: built.orderToken
      });
    }

    const orderMatch = pathname.match(/^\/api\/orders\/([^/]+)$/);
    if (orderMatch) {
      if (method !== "GET") return sendJson(res, 405, { error: "Method not allowed." });
      if (!checkRateLimit(ip, "orders-read", 40)) return sendJson(res, 429, { error: "Too many requests." });
      const orderId = orderMatch[1].toUpperCase();
      if (!isValidOrderId(orderId)) return sendJson(res, 400, { error: "Invalid order ID format." });
      const record = orders.get(orderId);
      const token = String(req.headers["x-order-token"] || url.searchParams.get("token") || "");
      if (!record || !verifyOrderToken(token, record.tokenHash)) {
        return sendJson(res, 404, { error: "Order not found or invalid access token." });
      }
      return sendJson(res, 200, { order: serializePublicOrder(record) });
    }

    if (pathname.startsWith("/api/")) {
      return sendJson(res, 404, { error: "API endpoint not found." });
    }

    return serveStatic(req, res, url.pathname);
  } catch (err) {
    const status = err?.status === 413 ? 413 : 500;
    const message = status === 413 ? "Request body exceeds 16 KB limit." : "Internal server error.";
    return sendJson(res, status, { error: message });
  }
});

server.listen(PORT, "127.0.0.1", () => {
  console.log(`JucoFoods server running at http://127.0.0.1:${PORT}/`);
});
