import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient, SupabaseClient } from "npm:@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, PATCH, PUT, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization, apikey",
};

const PRODUCTION_STAGES = [
  "Production In Progress",
  "Ready for Dispatch",
  "Dispatched",
  "In Transit",
];

function json(status: number, body: unknown) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", ...corsHeaders },
  });
}

function getEnvKey(jsonKey: string, fallbackKey: string): string {
  const raw = Deno.env.get(jsonKey);
  if (raw) {
    try {
      const parsed = JSON.parse(raw);
      if (parsed?.default) return parsed.default;
    } catch {
      // ignore parse failure
    }
  }
  return Deno.env.get(fallbackKey) ?? "";
}

function getRoute(urlStr: string): string {
  const pathname = new URL(urlStr).pathname;
  const idx = pathname.indexOf("/kapda-api");
  return idx >= 0 ? pathname.slice(idx + "/kapda-api".length) || "/" : pathname;
}

function uid(prefix: string): string {
  return `${prefix}-${Date.now()}-${crypto.randomUUID().slice(0, 6)}`;
}

function pickImageIdForProduct(parentGroup = "", subcategory = "") {
  const hay = `${parentGroup} ${subcategory}`.toLowerCase();
  if (hay.includes("denim")) return "denim-indigo-002";
  if (hay.includes("polyester") && hay.includes("yarn")) return "polyester-yarn-003";
  if (hay.includes("yarn")) return "cotton-yarn-003";
  if (hay.includes("raw") || hay.includes("fibre") || hay.includes("cotton bale")) return "raw-cotton-001";
  if (hay.includes("poplin") || hay.includes("shirting")) return "woven-poplin-001";
  if (hay.includes("linen")) return "woven-linen-006";
  if (hay.includes("twill") || hay.includes("chino")) return "woven-twill-002";
  if (hay.includes("print")) return "printed-digital-004";
  if (hay.includes("greige") || hay.includes("grey")) return "greige-cotton-001";
  if (hay.includes("technical") || hay.includes("aramid")) return "tech-aramid-010";
  if (hay.includes("terry") || hay.includes("fleece")) return "knitted-terry-004";
  return "knitted-jersey-001";
}

function nowStamp(): string {
  return new Date().toISOString().slice(0, 16).replace("T", " ");
}

function calculateLandedCost(
  unitPrice: number,
  quantity: number,
  shippingCost = 4500,
  gstPct = 5,
) {
  const qty = Math.max(1, Number(quantity) || 1);
  const price = Math.max(0, Number(unitPrice) || 0);
  const freight = Math.max(0, Number(shippingCost) || 0);
  const gstRate = Math.max(0, Number(gstPct) || 5);
  const materialCost = Math.round(price * qty);
  const gstAmount = Math.round((materialCost * gstRate) / 100);
  const grandTotal = Math.round(materialCost + gstAmount + freight);
  return {
    materialCost,
    freight,
    gstPct: gstRate,
    gstAmount,
    grandTotal,
    effectivePerUnit: Math.round((grandTotal / qty) * 100) / 100,
  };
}

function checkOrderStagePermission(actorRole: string, newStage: string) {
  const role = String(actorRole || "").toUpperCase();
  if (!role) return { ok: false, status: 401, error: "Authentication required." };
  if (role === "BUYER") {
    if (newStage === "Completed") return { ok: true, status: 200 };
    if (PRODUCTION_STAGES.includes(newStage)) {
      return {
        ok: false,
        status: 403,
        error: `BUYER_FORBIDDEN: Buyers cannot transition orders to '${newStage}' (production/dispatch/logistics actions are restricted).`,
      };
    }
    return {
      ok: false,
      status: 403,
      error: "BUYER_FORBIDDEN: Buyers can only confirm delivery ('Completed').",
    };
  }
  if (role === "SELLER" || role === "ADMIN") return { ok: true, status: 200 };
  return { ok: false, status: 403, error: `Role ${role} cannot update order production stage.` };
}

function sanitizeUserForClient(u: Record<string, unknown> | null) {
  if (!u || typeof u !== "object") return null;
  const fullName = String(u.full_name || u.name || "Enterprise User");
  return {
    id: u.id,
    email: u.email,
    full_name: fullName,
    name: fullName,
    mobile_number: u.mobile_number || "",
    role: u.role,
    organization_id: u.organization_id,
    email_verified: Boolean(u.email_verified ?? true),
    account_status: u.account_status || "ACTIVE",
    sub_role: u.sub_role || "",
    company_name: u.company_name || "",
    gst_number: u.gst_number || "",
    city: u.city || "",
    state: u.state || "",
    verification_status: u.verification_status || "Submitted",
    quality_score: Number(u.quality_score ?? 4.5),
    on_time_delivery_pct: Number(u.on_time_delivery_pct ?? 92),
    machinery_summary: u.machinery_summary || null,
    monthly_capacity: u.monthly_capacity || null,
    certifications: Array.isArray(u.certifications)
      ? u.certifications
      : ["ISO 9001:2015", "OEKO-TEX Standard 100"],
    avatar: fullName
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((part) => part[0].toUpperCase())
      .join(""),
  };
}

function sanitizePublicSupplierProfile(
  u: Record<string, unknown>,
  org: Record<string, unknown> | undefined,
) {
  const fullName = String(u.full_name || "Mill Representative");
  return {
    id: u.id,
    role: u.role,
    organization_id: u.organization_id,
    full_name: fullName,
    name: fullName,
    sub_role: u.sub_role || org?.org_type || "Textile Manufacturing Unit",
    company_name: u.company_name || org?.org_name || "Verified Textile Mill",
    gst_number: org?.gstin || u.gst_number || "",
    city: org?.city || u.city || "Surat",
    state: org?.state || u.state || "Gujarat",
    verification_status: org?.verification_status || u.verification_status || "Verified",
    quality_score: Number(org?.rating ?? u.quality_score ?? 4.8),
    on_time_delivery_pct: Number(org?.on_time_delivery_pct ?? u.on_time_delivery_pct ?? 94),
    machinery_summary: u.machinery_summary || null,
    monthly_capacity: u.monthly_capacity || null,
    certifications: Array.isArray(u.certifications)
      ? u.certifications
      : ["ISO 9001:2015", "OEKO-TEX Standard 100"],
  };
}

function sanitizeProductForActor(
  product: Record<string, unknown>,
  actorRole: string | null,
  actorOrgId: string | null,
  invByProduct: Map<string, Record<string, unknown>>,
) {
  const copy = { ...product };
  const inv = invByProduct.get(String(copy.id)) || null;
  const canSeeInventory =
    actorRole === "ADMIN" ||
    (actorRole === "SELLER" && actorOrgId && copy.seller_org_id === actorOrgId);

  if (canSeeInventory && inv) {
    copy.available_qty = Number(inv.available_stock_qty ?? 0);
    copy.reserved_qty = Number(inv.reserved_stock_qty ?? 0);
    copy.monthly_production_capacity = Number(inv.monthly_production_capacity ?? 0);
  } else {
    delete copy.available_qty;
    delete copy.available_stock_qty;
    delete copy.reserved_qty;
    delete copy.reserved_stock_qty;
    delete copy.monthly_production_capacity;
  }

  copy.stock_status =
    copy.stock_status ||
    (inv && Number(inv.available_stock_qty ?? 0) > 0 ? "IN_STOCK" : "PRODUCTION_ORDER");
  copy.listing_status =
    copy.listing_status || (copy.moderation_status === "PUBLISHED" ? "ACTIVE" : copy.moderation_status);
  return copy;
}

function scopeDatasetForActor(
  raw: Record<string, Record<string, unknown>[]>,
  actor: Record<string, unknown>,
) {
  const orgs = raw.organizations || [];
  const orgsById = new Map(orgs.map((o) => [String(o.id), o]));
  const invList = raw.inventory || [];
  const invByProduct = new Map(invList.map((i) => [String(i.product_id), i]));
  const actorRole = String(actor.role);
  const actorOrg = String(actor.organization_id);

  const products = (raw.products || [])
    .filter((p) => {
      if (actorRole === "ADMIN") return true;
      if (actorRole === "SELLER" && p.seller_org_id === actorOrg) return true;
      return p.moderation_status === "PUBLISHED";
    })
    .map((p) => sanitizeProductForActor(p, actorRole, actorOrg, invByProduct));

  const inventory =
    actorRole === "ADMIN"
      ? invList
      : actorRole === "SELLER"
        ? invList.filter((i) => i.seller_org_id === actorOrg)
        : [];

  const rfqs = (raw.rfqs || []).filter(
    (r) => actorRole === "ADMIN" || actorRole === "SELLER" || r.buyer_org_id === actorOrg,
  );
  const myRfqIds = new Set(rfqs.filter((r) => r.buyer_org_id === actorOrg).map((r) => r.id));

  const quotations = (raw.quotations || []).filter(
    (q) => actorRole === "ADMIN" || q.seller_org_id === actorOrg || myRfqIds.has(q.rfq_id),
  );

  const samples = (raw.samples || []).filter(
    (s) => actorRole === "ADMIN" || s.buyer_org_id === actorOrg || s.seller_org_id === actorOrg,
  );

  const shipments = (raw.shipments || []).filter(
    (s) =>
      actorRole === "ADMIN" ||
      s.buyer_org_id === actorOrg ||
      s.seller_org_id === actorOrg ||
      s.logistics_org_id === actorOrg,
  );
  const shipmentOrderIds = new Set(shipments.map((s) => s.order_id));

  const inspections = (raw.inspections || []).filter((ins) => {
    if (actorRole === "ADMIN" || ins.inspector_org_id === actorOrg) return true;
    return (raw.orders || []).some(
      (o) => o.id === ins.order_id && (o.buyer_org_id === actorOrg || o.seller_org_id === actorOrg),
    );
  });
  const inspectionOrderIds = new Set(inspections.map((i) => i.order_id));

  const orders = (raw.orders || []).filter(
    (o) =>
      actorRole === "ADMIN" ||
      o.buyer_org_id === actorOrg ||
      o.seller_org_id === actorOrg ||
      shipmentOrderIds.has(o.id) ||
      inspectionOrderIds.has(o.id),
  );
  const visibleOrderIds = new Set(orders.map((o) => o.id));

  const batches = (raw.batches || []).filter(
    (b) => actorRole === "ADMIN" || b.seller_org_id === actorOrg || visibleOrderIds.has(b.order_id),
  );
  const visibleBatchIds = new Set(batches.map((b) => b.id));
  const lots = (raw.lots || []).filter(
    (l) => actorRole === "ADMIN" || visibleBatchIds.has(l.batch_id),
  );

  const business_verification = (raw.business_verification || []).filter(
    (v) => actorRole === "ADMIN" || v.organization_id === actorOrg,
  );

  const business_documents = (raw.business_documents || []).filter((d) => {
    if (actorRole === "ADMIN") return true;
    if (d.visibility_scope === "PUBLIC_VERIFIED") return true;
    if (d.organization_id === actorOrg) return true;
    if (d.visibility_scope === "ORDER_PARTIES" && visibleOrderIds.has(d.linked_entity_id)) return true;
    return false;
  });

  const messages = (raw.messages || []).filter(
    (m) =>
      actorRole === "ADMIN" || m.sender_org_id === actorOrg || m.recipient_org_id === actorOrg,
  );

  const notifications = (raw.notifications || []).filter(
    (n) => actorRole === "ADMIN" || n.recipient_org_id === actorOrg,
  );

  const audit_logs = actorRole === "ADMIN" ? raw.audit_logs || [] : [];

  const sellerProfiles = (raw.users || [])
    .filter((u) => u && u.id !== actor.id && u.role === "SELLER" && u.account_status !== "SUSPENDED")
    .map((u) => sanitizePublicSupplierProfile(u, orgsById.get(String(u.organization_id))));

  const users =
    actorRole === "ADMIN"
      ? (raw.users || []).map(sanitizeUserForClient)
      : [sanitizeUserForClient(actor), ...sellerProfiles];

  const visibleOrgIds = new Set<string>([actorOrg]);
  orgs.forEach((o) => {
    if (o.primary_role === "SELLER" || o.primary_role === "LOGISTICS" || o.primary_role === "INSPECTOR") {
      visibleOrgIds.add(String(o.id));
    }
  });
  for (const r of rfqs) visibleOrgIds.add(String(r.buyer_org_id || ""));
  for (const o of orders) {
    visibleOrgIds.add(String(o.buyer_org_id || ""));
    visibleOrgIds.add(String(o.seller_org_id || ""));
  }
  for (const s of shipments) {
    visibleOrgIds.add(String(s.buyer_org_id || ""));
    visibleOrgIds.add(String(s.seller_org_id || ""));
    visibleOrgIds.add(String(s.logistics_org_id || ""));
  }
  for (const m of messages) {
    visibleOrgIds.add(String(m.sender_org_id || ""));
    visibleOrgIds.add(String(m.recipient_org_id || ""));
  }
  const scopedOrgs = actorRole === "ADMIN"
    ? orgs
    : orgs.filter((o) => visibleOrgIds.has(String(o.id)));

  const prefs = (raw.user_preferences || []).find((p) => p.user_id === actor.id);

  return {
    organizations: scopedOrgs,
    users,
    business_verification,
    manufacturing_capabilities: raw.manufacturing_capabilities || [],
    product_categories: raw.product_categories || [],
    products,
    inventory,
    rfqs,
    quotations,
    samples,
    orders,
    shipments,
    batches,
    lots,
    inspections,
    business_documents,
    messages,
    notifications,
    audit_logs,
    sourcing_list: prefs?.sourcing_list || [],
    compare_materials_list: prefs?.compare_materials_list || [],
    contact_inquiries: actorRole === "ADMIN" ? raw.contact_inquiries || [] : [],
  };
}

async function loadRawSnapshot(admin: SupabaseClient) {
  const tables = [
    "organizations",
    "product_categories",
    "products",
    "manufacturing_capabilities",
    "business_documents",
    "users",
    "business_verification",
    "inventory",
    "rfqs",
    "quotations",
    "samples",
    "orders",
    "shipments",
    "batches",
    "lots",
    "inspections",
    "messages",
    "notifications",
    "audit_logs",
    "user_preferences",
    "contact_inquiries",
  ];
  const entries = await Promise.all(
    tables.map(async (tbl) => {
      const orderCol =
        tbl === "product_categories" || tbl === "products" || tbl === "organizations"
          ? "id"
          : ["rfqs", "quotations", "samples", "orders", "messages", "notifications", "audit_logs"].includes(tbl)
            ? "created_at"
            : tbl === "user_preferences"
              ? "user_id"
              : "id";
      const ascending = tbl === "product_categories" || tbl === "products" || tbl === "organizations";
      const { data, error } = await admin.from(tbl).select("*").order(orderCol, { ascending });
      if (error) throw new Error(`Failed loading ${tbl}: ${error.message}`);
      return [tbl, data || []] as const;
    }),
  );
  return Object.fromEntries(entries);
}

async function getById(admin: SupabaseClient, table: string, id: string) {
  const { data, error } = await admin.from(table).select("*").eq("id", id).maybeSingle();
  if (error) throw error;
  return data;
}

async function insertRow(admin: SupabaseClient, table: string, row: Record<string, unknown>) {
  const { data, error } = await admin.from(table).insert(row).select().single();
  if (error) throw new Error(`${table} insert failed: ${error.message}`);
  return data;
}

async function updateRow(
  admin: SupabaseClient,
  table: string,
  id: string,
  patch: Record<string, unknown>,
) {
  const { data, error } = await admin.from(table).update(patch).eq("id", id).select().maybeSingle();
  if (error) throw new Error(`${table} update failed: ${error.message}`);
  return data;
}

async function writeAudit(
  admin: SupabaseClient,
  actor: Record<string, unknown>,
  actionType: string,
  targetType: string,
  targetId: string,
  reason: string,
) {
  await admin.from("audit_logs").insert({
    id: uid("aud"),
    actor_user_id: actor.id || null,
    actor_role: actor.role || "SYSTEM",
    action_type: actionType,
    target_entity_type: targetType,
    target_entity_id: String(targetId),
    reason: String(reason || ""),
  });
}

async function notifyOrg(
  admin: SupabaseClient,
  recipientOrgId: string | null | undefined,
  category: string,
  title: string,
  message: string,
) {
  if (!recipientOrgId) return;
  await admin.from("notifications").insert({
    id: uid("notif"),
    recipient_org_id: recipientOrgId,
    event_category: category,
    title,
    message,
  });
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: corsHeaders });
  }

  const route = getRoute(req.url);
  const method = req.method.toUpperCase();
  const url = Deno.env.get("SUPABASE_URL") ?? "";
  const serviceKey = getEnvKey("SUPABASE_SECRET_KEYS", "SUPABASE_SERVICE_ROLE_KEY");
  const admin = createClient(url, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } });

  try {
    const authHdr = req.headers.get("authorization") || "";
    const token = authHdr.toLowerCase().startsWith("bearer ") ? authHdr.slice(7).trim() : "";
    if (!token) {
      return json(401, { ok: false, error: "Authentication required. Missing bearer token." });
    }

    const { data: authData, error: authErr } = await admin.auth.getUser(token);
    if (authErr || !authData?.user) {
      return json(401, { ok: false, error: "Session expired or invalid. Please sign in again." });
    }

    const { data: actor, error: userErr } = await admin
      .from("users")
      .select("*")
      .eq("auth_user_id", authData.user.id)
      .maybeSingle();

    if (userErr || !actor) {
      return json(403, { ok: false, error: "Enterprise user profile not linked or missing." });
    }
    if (actor.account_status === "SUSPENDED") {
      return json(403, {
        ok: false,
        error: "Account suspended by Platform Governance. Contact compliance@kapdabazaar.com.",
      });
    }

    if (method === "GET" && route === "/workspace") {
      const raw = await loadRawSnapshot(admin);
      return json(200, {
        ok: true,
        user: sanitizeUserForClient(actor),
        db: scopeDatasetForActor(raw, actor),
      });
    }

    let body: Record<string, unknown> = {};
    if (!["GET", "HEAD"].includes(method)) {
      const txt = await req.text();
      body = txt ? JSON.parse(txt) : {};
    }

    const role = String(actor.role || "");
    const orgId = String(actor.organization_id || "");

    // --- RFQs ---
    if (method === "POST" && route === "/rfqs") {
      if (!["BUYER", "ADMIN"].includes(role)) {
        return json(403, { ok: false, error: "Only Buyers or Admins can create RFQs." });
      }
      const qty = Number(body.required_qty || body.quantity || 0);
      if (!body.title || qty <= 0) {
        return json(400, { ok: false, error: "RFQ title and positive quantity required." });
      }
      const prod = body.product_id ? await getById(admin, "products", String(body.product_id)) : null;
      const rfq = await insertRow(admin, "rfqs", {
        id: uid("rfq"),
        rfq_number: `RFQ-2026-${Math.floor(1100 + Math.random() * 8800)}`,
        buyer_org_id: orgId,
        created_by_user_id: actor.id,
        buyer_company: actor.company_name || "Verified Buyer",
        product_id: prod ? prod.id : null,
        title: String(body.title),
        material_category: String(body.material_category || prod?.parent_group || "Knitted Fabric"),
        composition: String(body.composition || prod?.composition || "100% Cotton"),
        gsm: body.gsm ? Number(body.gsm) : prod?.gsm || null,
        finish: body.finish ? String(body.finish) : prod?.finish || null,
        colour: body.colour ? String(body.colour) : prod?.colour || null,
        required_qty: qty,
        unit: String(body.unit || prod?.moq_unit || "kg"),
        target_price: Number(body.target_price || prod?.price_per_unit || 200),
        delivery_city: String(body.delivery_city || actor.city || "Mumbai"),
        required_delivery_days: Number(
          body.required_days || body.required_delivery_days || prod?.lead_time_days || 14,
        ),
        notes: body.notes ? String(body.notes) : "",
        required_specs: String(body.required_specs || body.notes || ""),
        status: "OPEN",
      });
      if (prod?.seller_org_id) {
        await notifyOrg(
          admin,
          String(prod.seller_org_id),
          "MATCHING_RFQ",
          `Smart-Matched RFQ: ${rfq.rfq_number}`,
          `${rfq.title} (${qty} ${rfq.unit}) matches your mill catalogue.`,
        );
      }
      return json(201, { ok: true, rfq });
    }

    let m = route.match(/^\/rfqs\/([^/]+)\/repeat$/);
    if (method === "POST" && m) {
      if (!["BUYER", "ADMIN"].includes(role)) {
        return json(403, { ok: false, error: "Only Buyers can repeat RFQs." });
      }
      const old = await getById(admin, "rfqs", m[1]);
      if (!old) return json(404, { ok: false, error: "RFQ not found." });
      if (role !== "ADMIN" && old.buyer_org_id !== orgId) {
        return json(403, { ok: false, error: "You can only repeat your own organization RFQs." });
      }
      const repeated = await insertRow(admin, "rfqs", {
        ...old,
        id: uid("rfq"),
        rfq_number: `RFQ-2026-${Math.floor(1100 + Math.random() * 8800)}`,
        status: "OPEN",
        created_at: new Date().toISOString(),
      });
      return json(201, { ok: true, rfq: repeated });
    }

    m = route.match(/^\/rfqs\/([^/]+)\/decision$/);
    if (method === "PATCH" && m) {
      if (!["SELLER", "ADMIN"].includes(role)) {
        return json(403, { ok: false, error: "Only Sellers or Admins can update RFQ status." });
      }
      const decision = String(body.decision || "DECLINED");
      const updated = await updateRow(admin, "rfqs", m[1], { status: decision });
      if (!updated) return json(404, { ok: false, error: "RFQ not found." });
      return json(200, { ok: true, rfq: updated });
    }

    // --- Quotations ---
    if (method === "POST" && route === "/quotations") {
      if (!["SELLER", "ADMIN"].includes(role)) {
        return json(403, { ok: false, error: "Only Sellers can submit quotations." });
      }
      const rfq = await getById(admin, "rfqs", String(body.rfq_id || ""));
      if (!rfq) return json(404, { ok: false, error: "RFQ not found." });
      const price = Number(body.offered_price || rfq.target_price);
      const days = Number(body.lead_time_days || 10);
      const ship = Number(body.shipping_cost ?? 4500);
      const qty = Number(rfq.required_qty || 1000);
      const lc = calculateLandedCost(price, qty, ship, 5);
      const quote = await insertRow(admin, "quotations", {
        id: uid("qt"),
        quote_number: `QT-2026-${Math.floor(500 + Math.random() * 9400)}`,
        rfq_id: rfq.id,
        rfq_number: rfq.rfq_number,
        seller_org_id: orgId,
        submitted_by_user_id: actor.id,
        seller_company: actor.company_name || "Verified Mill",
        offered_price: price,
        moq_qty: Number(body.moq_qty || qty),
        lead_time_days: days,
        shipping_cost: ship,
        gst_pct: 5,
        grand_total_inr: lc.grandTotal,
        payment_terms: String(body.payment_terms || "30% Advance, 70% Prior to Dispatch"),
        quality_specs_note: String(
          body.notes || body.quality_specs_note || "Includes QA compliance guarantee.",
        ),
        sample_available: true,
        certifications: actor.certifications || ["ISO 9001:2015"],
        technical_match_score: 98.5,
        revision_number: 1,
        status: "SUBMITTED",
      });
      await notifyOrg(
        admin,
        String(rfq.buyer_org_id),
        "QUOTATION",
        `New Mill Quotation ${quote.quote_number}`,
        `${quote.seller_company} quoted ₹${price}/${rfq.unit} for ${rfq.rfq_number}.`,
      );
      return json(201, { ok: true, quotation: quote });
    }

    m = route.match(/^\/quotations\/([^/]+)\/accept$/);
    if (method === "POST" && m) {
      if (!["BUYER", "ADMIN"].includes(role)) {
        return json(403, { ok: false, error: "Only Buyers can accept mill quotations." });
      }
      const quote = await getById(admin, "quotations", m[1]);
      if (!quote) return json(404, { ok: false, error: "Quotation not found." });
      const rfq = await getById(admin, "rfqs", String(quote.rfq_id));
      if (role !== "ADMIN" && rfq && rfq.buyer_org_id !== orgId) {
        return json(403, { ok: false, error: "You can only accept quotes for your own RFQs." });
      }
      await updateRow(admin, "quotations", quote.id, { status: "ACCEPTED" });
      const qty = Number(rfq?.required_qty || quote.moq_qty || 1000);
      const lc = calculateLandedCost(Number(quote.offered_price), qty, Number(quote.shipping_cost || 4500), 5);
      const order = await insertRow(admin, "orders", {
        id: uid("ord"),
        order_number: `ORD-2026-${Math.floor(9100 + Math.random() * 8900)}`,
        buyer_org_id: rfq?.buyer_org_id || orgId,
        seller_org_id: quote.seller_org_id,
        seller_company: quote.seller_company,
        rfq_id: quote.rfq_id,
        quotation_id: quote.id,
        product_id: rfq?.product_id || null,
        product_name: rfq?.title || `Mill Quote Order (${quote.quote_number})`,
        quantity: qty,
        unit: rfq?.unit || "kg",
        unit_price: Number(quote.offered_price),
        shipping_cost: lc.freight,
        total_amount: lc.grandTotal,
        order_stage: "Commercial Confirmation",
        payment_terms: quote.payment_terms || "30% Advance, 70% on Dispatch",
        delivery_address: `${actor.city || "Mumbai"}, ${actor.state || "Maharashtra"}`,
        timeline: [
          {
            stage: "Order Created & Quote Accepted",
            timestamp: nowStamp(),
            actor_role: role,
            actor_name: actor.full_name,
            note: `Accepted Quote ${quote.quote_number}`,
          },
        ],
      });
      await notifyOrg(
        admin,
        String(quote.seller_org_id),
        "ORDER",
        `Purchase Order Issued: ${order.order_number}`,
        `Buyer accepted quotation ${quote.quote_number}. Total ₹${order.total_amount}.`,
      );
      await writeAudit(admin, actor, "ORDER_CREATED", "ORDER", String(order.id), `Converted ${quote.quote_number}`);
      return json(201, { ok: true, order });
    }

    m = route.match(/^\/quotations\/([^/]+)\/revise$/);
    if (method === "POST" && m) {
      if (!["BUYER", "ADMIN"].includes(role)) {
        return json(403, { ok: false, error: "Only Buyers can request quote revisions." });
      }
      const quote = await getById(admin, "quotations", m[1]);
      if (!quote) return json(404, { ok: false, error: "Quotation not found." });
      const rfq = await getById(admin, "rfqs", String(quote.rfq_id));
      if (role !== "ADMIN" && rfq && rfq.buyer_org_id !== orgId) {
        return json(403, { ok: false, error: "Forbidden for another organization RFQ." });
      }
      const updated = await updateRow(admin, "quotations", quote.id, {
        status: "REVISION_REQUESTED",
        revision_number: Number(quote.revision_number || 1) + 1,
      });
      if (body.message) {
        await insertRow(admin, "messages", {
          id: uid("msg"),
          thread_context_type: "QUOTATION",
          thread_context_id: quote.quote_number,
          sender_user_id: actor.id,
          sender_org_id: orgId,
          recipient_org_id: quote.seller_org_id,
          subject: `Commercial Rate & SLA Negotiation — ${quote.quote_number}`,
          body: String(body.message),
        });
      }
      return json(200, { ok: true, quotation: updated });
    }

    m = route.match(/^\/quotations\/([^/]+)\/reject$/);
    if (method === "POST" && m) {
      if (!["BUYER", "ADMIN"].includes(role)) {
        return json(403, { ok: false, error: "Only Buyers can reject quotes." });
      }
      const quote = await getById(admin, "quotations", m[1]);
      if (!quote) return json(404, { ok: false, error: "Quotation not found." });
      const rfq = await getById(admin, "rfqs", String(quote.rfq_id));
      if (role !== "ADMIN" && rfq && rfq.buyer_org_id !== orgId) {
        return json(403, { ok: false, error: "Forbidden." });
      }
      const updated = await updateRow(admin, "quotations", quote.id, { status: "REJECTED" });
      return json(200, { ok: true, quotation: updated });
    }

    // --- Samples ---
    if (method === "POST" && route === "/samples") {
      if (!["BUYER", "ADMIN"].includes(role)) {
        return json(403, { ok: false, error: "Only Buyers can request mill samples." });
      }
      const prod = await getById(admin, "products", String(body.product_id || ""));
      if (!prod) return json(404, { ok: false, error: "Product not found." });
      const sample = await insertRow(admin, "samples", {
        id: uid("smp"),
        sample_number: `SMP-2026-${Math.floor(400 + Math.random() * 5900)}`,
        product_id: prod.id,
        product_name: prod.product_name,
        buyer_org_id: orgId,
        seller_org_id: prod.seller_org_id,
        seller_company: prod.supplier_name || "Verified Mill",
        requested_specs: String(body.sample_type || body.requested_specs || "5 Meter Yardage Cut"),
        sample_qty: `5 ${prod.moq_unit}`,
        qty: 5,
        unit: prod.moq_unit,
        fee_inr: 950,
        status: "Sample Requested",
        courier_reference: `BLUEDART-${Math.floor(80000000 + Math.random() * 19999999)}`,
        history: [{ step: 1, label: "Sample Requested", timestamp: nowStamp(), actor: actor.company_name || actor.full_name }],
      });
      await notifyOrg(
        admin,
        String(prod.seller_org_id),
        "SAMPLE",
        `New Sample Order: ${sample.sample_number}`,
        `${actor.company_name || actor.full_name} requested ${sample.requested_specs} for ${prod.product_code}.`,
      );
      return json(201, { ok: true, sample });
    }

    m = route.match(/^\/samples\/([^/]+)$/);
    if (method === "PATCH" && m) {
      const smp = await getById(admin, "samples", m[1]);
      if (!smp) return json(404, { ok: false, error: "Sample not found." });
      if (role !== "ADMIN" && smp.buyer_org_id !== orgId && smp.seller_org_id !== orgId) {
        return json(403, { ok: false, error: "Forbidden." });
      }
      const nextStatus = String(body.status || smp.status);
      if (role === "BUYER" && !["Buyer Approved", "Buyer Rejected"].includes(nextStatus)) {
        return json(403, { ok: false, error: "Buyers can only approve or reject received samples." });
      }
      if (role === "SELLER" && ["Buyer Approved", "Buyer Rejected"].includes(nextStatus)) {
        return json(403, { ok: false, error: "Sellers cannot mark a sample as Buyer Approved/Rejected." });
      }
      const updated = await updateRow(admin, "samples", smp.id, {
        status: nextStatus,
        buyer_evaluation_notes:
          body.buyer_evaluation_notes !== undefined
            ? String(body.buyer_evaluation_notes)
            : smp.buyer_evaluation_notes,
        courier_reference:
          nextStatus.includes("Dispatched") && !smp.courier_reference
            ? `BLUEDART-SRT-${Math.floor(80000 + Math.random() * 19000)}`
            : smp.courier_reference,
      });
      return json(200, { ok: true, sample: updated });
    }

    m = route.match(/^\/samples\/([^/]+)\/convert-order$/);
    if (method === "POST" && m) {
      if (!["BUYER", "ADMIN"].includes(role)) {
        return json(403, { ok: false, error: "Only Buyers can convert approved samples to orders." });
      }
      const smp = await getById(admin, "samples", m[1]);
      if (!smp) return json(404, { ok: false, error: "Sample not found." });
      if (role !== "ADMIN" && smp.buyer_org_id !== orgId) {
        return json(403, { ok: false, error: "Forbidden." });
      }
      const prod = await getById(admin, "products", String(smp.product_id));
      if (!prod) return json(404, { ok: false, error: "Associated product missing." });
      const qty = Number(prod.moq_qty) * 2;
      const lc = calculateLandedCost(Number(prod.price_per_unit), qty);
      const order = await insertRow(admin, "orders", {
        id: uid("ord"),
        order_number: `ORD-2026-${Math.floor(9100 + Math.random() * 8900)}`,
        buyer_org_id: smp.buyer_org_id,
        seller_org_id: smp.seller_org_id,
        seller_company: prod.supplier_name || smp.seller_company,
        approved_sample_id: smp.id,
        product_id: prod.id,
        product_name: prod.product_name,
        quantity: qty,
        unit: prod.moq_unit,
        unit_price: Number(prod.price_per_unit),
        shipping_cost: lc.freight,
        total_amount: lc.grandTotal,
        order_stage: "Production Pending",
        delivery_address: `${actor.city || "Mumbai"}, ${actor.state || "Maharashtra"}`,
        timeline: [
          {
            stage: `Converted from Approved Sample ${smp.sample_number}`,
            timestamp: nowStamp(),
            actor_role: role,
            actor_name: actor.full_name,
          },
        ],
      });
      await updateRow(admin, "samples", smp.id, { linked_order_id: order.id });
      return json(201, { ok: true, order });
    }

    // --- Direct & Repeat Orders + Stage Updates + Disputes ---
    if (method === "POST" && route === "/orders") {
      if (!["BUYER", "ADMIN"].includes(role)) {
        return json(403, { ok: false, error: "Only Buyers can place bulk orders." });
      }
      const prod = await getById(admin, "products", String(body.product_id || ""));
      if (!prod) return json(404, { ok: false, error: "Product not found." });
      const qty = Number(body.quantity || prod.moq_qty);
      if (!Number.isFinite(qty) || qty <= 0) {
        return json(400, { ok: false, error: "Order quantity must be positive." });
      }
      const lc = calculateLandedCost(Number(prod.price_per_unit), qty);
      const order = await insertRow(admin, "orders", {
        id: uid("ord"),
        order_number: `ORD-2026-${Math.floor(9200 + Math.random() * 8800)}`,
        buyer_org_id: orgId,
        seller_org_id: prod.seller_org_id,
        seller_company: prod.supplier_name || "Verified Mill",
        product_id: prod.id,
        product_name: prod.product_name,
        quantity: qty,
        unit: prod.moq_unit,
        unit_price: Number(prod.price_per_unit),
        shipping_cost: lc.freight,
        total_amount: lc.grandTotal,
        payment_terms: String(body.payment_terms || "30% Advance, 70% Prior to Dispatch"),
        delivery_address: String(body.delivery_address || actor.city || "Mumbai"),
        order_stage: "Production Pending",
        timeline: [
          {
            stage: "Direct Bulk Order Placed",
            timestamp: nowStamp(),
            actor_role: role,
            actor_name: actor.full_name,
          },
        ],
      });
      await notifyOrg(
        admin,
        String(prod.seller_org_id),
        "ORDER",
        `New Bulk Order ${order.order_number}`,
        `${actor.company_name || actor.full_name} ordered ${qty} ${prod.moq_unit} of ${prod.product_code}.`,
      );
      return json(201, { ok: true, order });
    }

    m = route.match(/^\/orders\/([^/]+)\/reorder$/);
    if (method === "POST" && m) {
      if (!["BUYER", "ADMIN"].includes(role)) {
        return json(403, { ok: false, error: "Only Buyers can reorder past orders." });
      }
      const old = await getById(admin, "orders", m[1]);
      if (!old) return json(404, { ok: false, error: "Order not found." });
      if (role !== "ADMIN" && old.buyer_org_id !== orgId) {
        return json(403, { ok: false, error: "Forbidden." });
      }
      const prod = old.product_id ? await getById(admin, "products", String(old.product_id)) : null;
      const unitPrice = prod ? Number(prod.price_per_unit) : Number(old.unit_price);
      const lc = calculateLandedCost(unitPrice, Number(old.quantity), Number(old.shipping_cost || 4500));
      const reord = await insertRow(admin, "orders", {
        id: uid("ord"),
        order_number: `ORD-2026-${Math.floor(9200 + Math.random() * 8800)}`,
        buyer_org_id: old.buyer_org_id,
        seller_org_id: old.seller_org_id,
        seller_company: old.seller_company,
        product_id: old.product_id,
        product_name: old.product_name,
        quantity: Number(old.quantity),
        unit: old.unit,
        unit_price: unitPrice,
        shipping_cost: lc.freight,
        total_amount: lc.grandTotal,
        payment_terms: old.payment_terms,
        delivery_address: old.delivery_address,
        order_stage: "Production Pending",
        is_disputed: false,
        timeline: [
          {
            stage: `Repeat Order from ${old.order_number}`,
            timestamp: nowStamp(),
            actor_role: role,
            actor_name: actor.full_name,
          },
        ],
      });
      return json(201, { ok: true, order: reord });
    }

    m = route.match(/^\/orders\/([^/]+)\/stage$/);
    if (method === "PATCH" && m) {
      const nextStage = String(body.order_stage || "");
      const perm = checkOrderStagePermission(role, nextStage);
      if (!perm.ok) {
        return json(perm.status, { ok: false, error: perm.error });
      }
      const ord = await getById(admin, "orders", m[1]);
      if (!ord) return json(404, { ok: false, error: "Order not found." });
      if (role === "BUYER" && ord.buyer_org_id !== orgId) {
        return json(403, { ok: false, error: "Forbidden." });
      }
      if (role === "SELLER" && ord.seller_org_id !== orgId) {
        return json(403, { ok: false, error: "Sellers can only advance their own mill orders." });
      }
      const timeline = Array.isArray(ord.timeline) ? [...ord.timeline] : [];
      timeline.push({
        stage: nextStage,
        timestamp: nowStamp(),
        actor_role: role,
        actor_name: actor.full_name,
        note: body.note ? String(body.note) : "",
      });
      const updated = await updateRow(admin, "orders", ord.id, {
        order_stage: nextStage,
        timeline,
        updated_at: new Date().toISOString(),
      });
      return json(200, { ok: true, order: updated });
    }

    m = route.match(/^\/orders\/([^/]+)\/dispute$/);
    if (method === "POST" && m) {
      const ord = await getById(admin, "orders", m[1]);
      if (!ord) return json(404, { ok: false, error: "Order not found." });
      if (role !== "ADMIN" && ord.buyer_org_id !== orgId && ord.seller_org_id !== orgId) {
        return json(403, { ok: false, error: "Forbidden." });
      }
      const reason = String(body.dispute_reason || body.reason || "Quality / SLA discrepancy");
      const updated = await updateRow(admin, "orders", ord.id, {
        is_disputed: true,
        dispute_reason: reason,
        updated_at: new Date().toISOString(),
      });
      await writeAudit(admin, actor, "ORDER_DISPUTED", "ORDER", String(ord.order_number), reason);
      return json(200, { ok: true, order: updated });
    }

    // --- Seller Products & Inventory ---
    if (method === "POST" && route === "/products") {
      if (!["SELLER", "ADMIN"].includes(role)) {
        return json(403, { ok: false, error: "Only Sellers or Admins can publish mill lots." });
      }
      const moq = Math.max(1, Number(body.moq_qty || 1500));
      const unit = String(body.moq_unit || "Meters").trim() || "Meters";
      const availQty =
        body.available_stock_qty !== undefined && body.available_stock_qty !== ""
          ? Math.max(0, Number(body.available_stock_qty))
          : moq * 6;
      const pid = uid("prod");
      const pcode = `KB-LOT-${Math.floor(900 + Math.random() * 8900)}`;
      const ownerOrg = role === "ADMIN" && body.seller_org_id ? String(body.seller_org_id) : orgId;
      const product = await insertRow(admin, "products", {
        id: pid,
        product_code: pcode,
        image_id: String(body.image_id || pickImageIdForProduct(String(body.parent_group || ""), String(body.subcategory || ""))),
        seller_org_id: ownerOrg,
        seller_id: actor.id,
        supplier_name: actor.company_name || "Verified Textile Mill",
        category_id: String(body.category_id || "cat-51"),
        product_name: String(body.product_name || "Custom Mill Lot"),
        parent_group: String(body.parent_group || "Fabric"),
        subcategory: String(body.subcategory || "Poplin / Shirting Fabric"),
        composition: String(body.composition || "100% Cotton"),
        gsm: body.gsm ? Number(body.gsm) : null,
        yarn_count: body.yarn_count ? String(body.yarn_count) : null,
        finish: String(body.finish || "Mill Standard Finish"),
        colour: body.colour ? String(body.colour) : null,
        price_per_unit: Math.max(1, Number(body.price_per_unit || 190)),
        moq_qty: moq,
        moq_unit: unit,
        manufacturing_location: String(
          body.manufacturing_location || (actor.city ? `${actor.city}, ${actor.state || "India"}` : "Surat, Gujarat"),
        ),
        lead_time_days: Math.max(1, Number(body.lead_time_days || 10)),
        certifications: Array.isArray(body.certifications) && body.certifications.length
          ? body.certifications.map(String)
          : (Array.isArray(actor.certifications) && actor.certifications.length ? actor.certifications : ["ISO 9001:2015"]),
        applications: [String(body.parent_group || "Fabric"), String(body.subcategory || "Mill Lot"), "Commercial & Export Production"],
        description: String(body.description || `${String(body.product_name || "Custom Mill Lot")} manufactured under 4-Point inspection tolerances.`),
        quality_score: Number(actor.quality_score || 4.8),
        stock_status: availQty > 0 ? "IN_STOCK" : "PRODUCTION_ORDER",
        moderation_status: "PUBLISHED",
        listing_status: "ACTIVE",
        is_demo: false,
      });
      const inv = await insertRow(admin, "inventory", {
        id: uid("inv"),
        product_id: pid,
        seller_org_id: ownerOrg,
        available_stock_qty: availQty,
        reserved_stock_qty: 0,
        monthly_production_capacity: Math.max(moq * 4, availQty * 2),
        unit,
        warehouse_location: String(body.warehouse_location || `${actor.city || "Mill"} Warehouse`),
        batch_age_days: 1,
      });
      return json(201, {
        ok: true,
        product: { ...product, available_qty: inv.available_stock_qty },
        inventory: inv,
      });
    }

    m = route.match(/^\/products\/([^/]+)$/);
    if (method === "PATCH" && m) {
      const prod = await getById(admin, "products", m[1]);
      if (!prod) return json(404, { ok: false, error: "Product not found." });
      if (role !== "ADMIN" && (role !== "SELLER" || prod.seller_org_id !== orgId)) {
        return json(403, { ok: false, error: "You can only edit your own mill products." });
      }
      const updated = await updateRow(admin, "products", prod.id, {
        product_name: body.product_name !== undefined ? String(body.product_name) : prod.product_name,
        composition: body.composition !== undefined ? String(body.composition) : prod.composition,
        finish: body.finish !== undefined ? String(body.finish) : prod.finish,
        gsm: body.gsm !== undefined && body.gsm !== "" ? Number(body.gsm) : prod.gsm,
        price_per_unit: body.price_per_unit !== undefined ? Number(body.price_per_unit) : prod.price_per_unit,
        moq_qty: body.moq_qty !== undefined ? Number(body.moq_qty) : prod.moq_qty,
        lead_time_days: body.lead_time_days !== undefined ? Number(body.lead_time_days) : prod.lead_time_days,
        updated_at: new Date().toISOString(),
      });
      return json(200, { ok: true, product: updated });
    }

    m = route.match(/^\/products\/([^/]+)\/toggle-status$/);
    if (method === "POST" && m) {
      const prod = await getById(admin, "products", m[1]);
      if (!prod) return json(404, { ok: false, error: "Product not found." });
      if (role !== "ADMIN" && (role !== "SELLER" || prod.seller_org_id !== orgId)) {
        return json(403, { ok: false, error: "Forbidden." });
      }
      const nextMod = prod.moderation_status === "PUBLISHED" ? "DRAFT" : "PUBLISHED";
      const updated = await updateRow(admin, "products", prod.id, {
        moderation_status: nextMod,
        listing_status: nextMod === "PUBLISHED" ? "ACTIVE" : "DRAFT",
        updated_at: new Date().toISOString(),
      });
      return json(200, { ok: true, product: updated });
    }

    m = route.match(/^\/inventory\/([^/]+)$/);
    if (method === "PATCH" && m) {
      const inv = await getById(admin, "inventory", m[1]);
      if (!inv) return json(404, { ok: false, error: "Inventory record not found." });
      if (role !== "ADMIN" && (role !== "SELLER" || inv.seller_org_id !== orgId)) {
        return json(403, {
          ok: false,
          error: "Confidential inventory is restricted to its owning supplier.",
        });
      }
      const nextQty =
        body.available_stock_qty !== undefined
          ? Number(body.available_stock_qty)
          : Number(inv.available_stock_qty || 0) + Number(body.delta ?? 500);
      const updated = await updateRow(admin, "inventory", inv.id, {
        available_stock_qty: Math.max(0, nextQty),
        updated_at: new Date().toISOString(),
      });
      await updateRow(admin, "products", String(inv.product_id), {
        stock_status: nextQty > 0 ? "IN_STOCK" : "PRODUCTION_ORDER",
      });
      return json(200, { ok: true, inventory: updated });
    }

    // --- Logistics ---
    m = route.match(/^\/shipments\/([^/]+)\/status$/);
    if (method === "PATCH" && m) {
      if (!["LOGISTICS", "ADMIN"].includes(role)) {
        return json(403, { ok: false, error: "LOGISTICS or ADMIN role required." });
      }
      const sh = await getById(admin, "shipments", m[1]);
      if (!sh) return json(404, { ok: false, error: "Shipment not found." });
      if (role === "LOGISTICS" && sh.logistics_org_id !== orgId) {
        return json(403, { ok: false, error: "Logistics provider can only manage assigned shipments." });
      }
      const nextSt = String(body.status || "IN_TRANSIT");
      const events = Array.isArray(sh.events) ? [...sh.events] : [];
      const checkpoint = String(
        body.checkpoint || (nextSt === "DELIVERED" ? sh.destination_city : "NH-48 Logistics Corridor Hub"),
      );
      const note = String(
        body.note ||
          (nextSt === "DELIVERED"
            ? "Signed Proof of Delivery (POD) uploaded & moisture seal verified."
            : `Shipment transitioned to ${nextSt}.`),
      );
      events.push({
        id: uid("ev"),
        status: nextSt,
        checkpoint,
        timestamp: nowStamp(),
        actor: actor.full_name,
        note,
      });
      const updated = await updateRow(admin, "shipments", sh.id, {
        assignment_status: nextSt,
        progress_pct: nextSt === "DELIVERED" ? 100 : 68,
        current_location: `${checkpoint} — ${note}`,
        events,
        updated_at: new Date().toISOString(),
      });
      if (nextSt === "DELIVERED" && sh.order_id) {
        await updateRow(admin, "orders", String(sh.order_id), {
          order_stage: "Delivered",
          updated_at: new Date().toISOString(),
        });
      }
      return json(200, { ok: true, shipment: updated });
    }

    m = route.match(/^\/shipments\/([^/]+)\/toggle-delay$/);
    if (method === "POST" && m) {
      if (!["LOGISTICS", "ADMIN"].includes(role)) {
        return json(403, { ok: false, error: "LOGISTICS or ADMIN role required." });
      }
      const sh = await getById(admin, "shipments", m[1]);
      if (!sh) return json(404, { ok: false, error: "Shipment not found." });
      if (role === "LOGISTICS" && sh.logistics_org_id !== orgId) {
        return json(403, { ok: false, error: "Forbidden." });
      }
      const updated = await updateRow(admin, "shipments", sh.id, {
        is_delayed: !sh.is_delayed,
        updated_at: new Date().toISOString(),
      });
      return json(200, { ok: true, shipment: updated });
    }

    // --- Quality Inspector ---
    m = route.match(/^\/inspections\/([^/]+)\/accept$/);
    if (method === "POST" && m) {
      if (!["INSPECTOR", "ADMIN"].includes(role)) {
        return json(403, { ok: false, error: "INSPECTOR or ADMIN role required." });
      }
      const insp = await getById(admin, "inspections", m[1]);
      if (!insp) return json(404, { ok: false, error: "Inspection not found." });
      if (role === "INSPECTOR" && insp.inspector_org_id !== orgId) {
        return json(403, { ok: false, error: "Inspector can only accept assigned inspections." });
      }
      const updated = await updateRow(admin, "inspections", insp.id, { status: "IN_PROGRESS" });
      return json(200, { ok: true, inspection: updated });
    }

    m = route.match(/^\/inspections\/([^/]+)\/submit$/);
    if (method === "POST" && m) {
      if (!["INSPECTOR", "ADMIN"].includes(role)) {
        return json(403, { ok: false, error: "INSPECTOR or ADMIN role required." });
      }
      const insp = await getById(admin, "inspections", m[1]);
      if (!insp) return json(404, { ok: false, error: "Inspection not found." });
      if (role === "INSPECTOR" && insp.inspector_org_id !== orgId) {
        return json(403, { ok: false, error: "Quality Inspector can only submit assigned inspections." });
      }
      const nextStatus = String(body.status || "APPROVED");
      const remarks = String(body.remarks || body.defect_records || "");
      const updated = await updateRow(admin, "inspections", insp.id, {
        gsm_measured: body.gsm_measured !== undefined ? Number(body.gsm_measured) : insp.gsm_measured,
        width_measured_inches:
          body.width_measured_inches !== undefined
            ? Number(body.width_measured_inches)
            : insp.width_measured_inches,
        shrinkage_pct: body.shrinkage_pct !== undefined ? Number(body.shrinkage_pct) : insp.shrinkage_pct,
        defect_points_per_100sqyd:
          body.defect_points_per_100sqyd !== undefined
            ? Number(body.defect_points_per_100sqyd)
            : insp.defect_points_per_100sqyd,
        colour_consistency_grade: body.colour_consistency_grade || insp.colour_consistency_grade,
        defect_records: remarks,
        status: nextStatus,
        inspected_at: nowStamp(),
      });
      await writeAudit(
        admin,
        actor,
        `QA_${nextStatus.toUpperCase()}`,
        "INSPECTION",
        String(insp.report_number || insp.id),
        remarks,
      );
      return json(200, { ok: true, inspection: updated });
    }

    // --- Admin Governance ---
    m = route.match(/^\/admin\/verifications\/([^/]+)$/);
    if (method === "POST" && m) {
      if (role !== "ADMIN") {
        return json(403, { ok: false, error: "ADMIN_FORBIDDEN: Admin governance privilege required." });
      }
      const targetOrgId = m[1];
      const decision = String(body.decision || "Verified");
      const reason = String(
        body.reason || `Admin decision (${decision}) recorded after GSTIN & Mill document review.`,
      );
      await updateRow(admin, "organizations", targetOrgId, {
        verification_status: decision,
        updated_at: new Date().toISOString(),
      });
      await admin.from("users").update({ verification_status: decision }).eq("organization_id", targetOrgId);
      await admin
        .from("business_verification")
        .update({
          status: decision,
          admin_reviewer_id: actor.id,
          admin_decision_reason: reason,
          updated_at: new Date().toISOString(),
        })
        .eq("organization_id", targetOrgId);
      await writeAudit(
        admin,
        actor,
        `VERIFICATION_${decision.toUpperCase().replace(/\s+/g, "_")}`,
        "ORGANIZATION",
        targetOrgId,
        reason,
      );
      return json(200, { ok: true, organization_id: targetOrgId, status: decision });
    }

    m = route.match(/^\/admin\/users\/([^/]+)\/toggle-status$/);
    if (method === "POST" && m) {
      if (role !== "ADMIN") {
        return json(403, { ok: false, error: "Admin privilege required." });
      }
      const target = await getById(admin, "users", m[1]);
      if (!target) return json(404, { ok: false, error: "User not found." });
      const nextStatus = target.account_status === "SUSPENDED" ? "ACTIVE" : "SUSPENDED";
      const updated = await updateRow(admin, "users", String(target.id), { account_status: nextStatus });
      await writeAudit(
        admin,
        actor,
        `USER_${nextStatus}`,
        "USER",
        String(target.id),
        `Changed account status for ${target.email} to ${nextStatus}`,
      );
      return json(200, { ok: true, user: sanitizeUserForClient(updated) });
    }

    if (method === "POST" && route === "/admin/categories") {
      if (role !== "ADMIN") {
        return json(403, { ok: false, error: "Admin privilege required." });
      }
      const group = String(body.parent_group || "Fabric").trim();
      const cname = String(body.category_name || "").trim();
      if (!cname) return json(400, { ok: false, error: "Category name is required." });
      const baseSlug = cname.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "category";
      const cat = await insertRow(admin, "product_categories", {
        id: uid("cat"),
        parent_group: group,
        category_name: cname,
        slug: `${baseSlug}-${crypto.randomUUID().slice(0, 4)}`,
        applicable_specs: ["composition", "gsm", "yarn_count", "width", "finish", "colour", "moq"],
        description: `Verified B2B ${cname} listings under ${group}.`,
      });
      await writeAudit(admin, actor, "CATEGORY_ADDED", "CATEGORY", String(cat.id), `Added ${cname} under ${group}`);
      return json(201, { ok: true, category: cat });
    }

    m = route.match(/^\/admin\/products\/([^/]+)\/moderate$/);
    if (method === "POST" && m) {
      if (role !== "ADMIN") {
        return json(403, { ok: false, error: "Admin privilege required." });
      }
      const nextSt = String(body.status || "PUBLISHED");
      const updated = await updateRow(admin, "products", m[1], {
        moderation_status: nextSt,
        listing_status: nextSt === "PUBLISHED" ? "ACTIVE" : "REJECTED",
        updated_at: new Date().toISOString(),
      });
      if (!updated) return json(404, { ok: false, error: "Product not found." });
      await writeAudit(
        admin,
        actor,
        `PRODUCT_${nextSt}`,
        "PRODUCT",
        String(updated.id),
        `Product ${updated.product_code} moderated to ${nextSt}`,
      );
      return json(200, { ok: true, product: updated });
    }

    m = route.match(/^\/admin\/orders\/([^/]+)\/resolve-dispute$/);
    if (method === "POST" && m) {
      if (role !== "ADMIN") {
        return json(403, { ok: false, error: "Admin privilege required." });
      }
      const ord = await getById(admin, "orders", m[1]);
      if (!ord) return json(404, { ok: false, error: "Order not found." });
      const updated = await updateRow(admin, "orders", ord.id, {
        is_disputed: false,
        dispute_reason: null,
        order_stage: "Completed",
        updated_at: new Date().toISOString(),
      });
      await writeAudit(
        admin,
        actor,
        "DISPUTE_RESOLVED",
        "ORDER",
        String(ord.order_number),
        "Admin investigated QA & shipment logs and resolved dispute.",
      );
      return json(200, { ok: true, order: updated });
    }

    // --- Messages, Notifications, Profile & Preferences ---
    if (method === "POST" && route === "/messages") {
      const recOrg = String(body.recipient_org_id || "");
      const subj = String(body.subject || "Trade Message");
      const msgBody = String(body.body || "").trim();
      if (!recOrg || !msgBody) {
        return json(400, { ok: false, error: "Recipient organization and message body required." });
      }
      const msg = await insertRow(admin, "messages", {
        id: uid("msg"),
        thread_context_type: String(body.thread_context_type || "RFQ"),
        thread_context_id: String(body.thread_context_id || "GENERAL"),
        sender_user_id: actor.id,
        sender_org_id: orgId,
        recipient_org_id: recOrg,
        subject: subj,
        body: msgBody,
        is_read: false,
      });
      return json(201, { ok: true, message: msg });
    }

    if (method === "POST" && route === "/notifications/read") {
      await admin
        .from("notifications")
        .update({ is_read: true })
        .eq("recipient_org_id", orgId);
      return json(200, { ok: true });
    }

    if (method === "PATCH" && route === "/profile") {
      const nowIso = new Date().toISOString();
      const userPatch: Record<string, unknown> = { updated_at: nowIso };
      const orgPatch: Record<string, unknown> = { updated_at: nowIso };
      const mfgPatch: Record<string, unknown> = {};
      if (body.full_name) userPatch.full_name = String(body.full_name).trim();
      if (body.mobile_number !== undefined) userPatch.mobile_number = String(body.mobile_number).trim() || null;
      if (body.company_name) {
        userPatch.company_name = String(body.company_name).trim();
        orgPatch.org_name = userPatch.company_name;
      }
      if (body.gst_number) {
        userPatch.gst_number = String(body.gst_number).trim().toUpperCase();
        orgPatch.gstin = userPatch.gst_number;
      }
      if (body.pan) orgPatch.pan = String(body.pan).trim().toUpperCase();
      if (body.city) {
        userPatch.city = String(body.city).trim();
        orgPatch.city = userPatch.city;
      }
      if (body.state) {
        userPatch.state = String(body.state).trim();
        orgPatch.state = userPatch.state;
      }
      if (body.website !== undefined) orgPatch.website = String(body.website).trim() || null;
      if (body.monthly_capacity !== undefined) {
        userPatch.monthly_capacity = String(body.monthly_capacity).trim() || null;
        mfgPatch.monthly_capacity_summary = userPatch.monthly_capacity;
      }
      if (body.machinery_summary !== undefined) {
        userPatch.machinery_summary = String(body.machinery_summary).trim() || null;
        mfgPatch.machinery_details = userPatch.machinery_summary;
      }
      const updatedUser = await updateRow(admin, "users", String(actor.id), userPatch);
      await updateRow(admin, "organizations", orgId, orgPatch);
      if (role === "SELLER" && Object.keys(mfgPatch).length > 0) {
        const { data: existingMfg } = await admin
          .from("manufacturing_capabilities")
          .select("id")
          .eq("seller_org_id", orgId)
          .maybeSingle();
        if (existingMfg?.id) {
          await admin.from("manufacturing_capabilities").update(mfgPatch).eq("id", existingMfg.id);
        }
      }
      if (body.doc_title && String(body.doc_title).trim()) {
        await insertRow(admin, "business_documents", {
          id: uid("doc"),
          organization_id: orgId,
          uploaded_by_user_id: actor.id,
          doc_category: "COMPLIANCE_DOC",
          doc_title: String(body.doc_title).trim(),
          file_name: String(body.doc_title).trim(),
          visibility_scope: "ORG_AND_ADMIN",
          linked_entity_id: orgId,
        });
      }
      return json(200, { ok: true, user: sanitizeUserForClient(updatedUser) });
    }

    if (method === "PATCH" && route === "/preferences") {
      const patch: Record<string, unknown> = {
        user_id: actor.id,
        updated_at: new Date().toISOString(),
      };
      if (Array.isArray(body.compare_materials_list)) {
        patch.compare_materials_list = body.compare_materials_list.slice(0, 6).map(String);
      }
      if (Array.isArray(body.sourcing_list)) {
        patch.sourcing_list = body.sourcing_list.slice(0, 50).map(String);
      }
      const { data: prefs, error: pErr } = await admin
        .from("user_preferences")
        .upsert(patch)
        .select()
        .single();
      if (pErr) return json(500, { ok: false, error: pErr.message });
      return json(200, { ok: true, preferences: prefs });
    }

    return json(404, { ok: false, error: `Endpoint not found: ${method} ${route}` });
  } catch (err) {
    return json(500, { ok: false, error: err instanceof Error ? err.message : "Internal server error" });
  }
});
