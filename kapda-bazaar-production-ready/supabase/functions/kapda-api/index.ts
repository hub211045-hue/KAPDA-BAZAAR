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

async function sha256Hex(input: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input));
  return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function hmacSha256Hex(secret: string, message: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(message));
  return Array.from(new Uint8Array(sig)).map((b) => b.toString(16).padStart(2, "0")).join("");
}

function tradeHandleForOrg(orgId = "", primaryRole = "SELLER", city = ""): string {
  const role = String(primaryRole || "SELLER").toUpperCase();
  const idStr = String(orgId || "").trim();
  const hub = String(city || "").split(",")[0].trim();
  let tag = "0000";
  const m = idStr.match(/^org-(?:seller|buyer|logistics|insp)-(\d+)$/i);
  if (m) {
    tag = m[1].padStart(2, "0");
  } else if (idStr) {
    let h = 2166136261;
    for (let i = 0; i < idStr.length; i++) {
      h ^= idStr.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    tag = (h >>> 0).toString(16).slice(0, 4).toUpperCase().padStart(4, "0");
  }
  const roleLabel =
    role === "BUYER"
      ? `Verified Buyer #KB-B${tag}`
      : role === "LOGISTICS"
        ? `Freight Partner #KB-L${tag}`
        : role === "INSPECTOR"
          ? `QA Lab #KB-Q${tag}`
          : `Verified Mill #KB-M${tag}`;
  return hub ? `${roleLabel} (${hub})` : roleLabel;
}

function containsOffPlatformContact(text = ""): { blocked: boolean; reason: string | null } {
  const src = String(text || "").trim();
  if (!src) return { blocked: false, reason: null };
  if (/[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/i.test(src)) {
    return { blocked: true, reason: "Email addresses cannot be shared in buyer-seller communications." };
  }
  if (/(?:https?:\/\/|www\.|wa\.me\/|t\.me\/|instagram\.com|linkedin\.com|[a-z0-9-]{2,}\.(?:com|in|co\.in|org|net|io|biz|shop|site)(?:\/|\b))/i.test(src)) {
    return { blocked: true, reason: "Website links and social URLs are blocked by Kapda Bazaar Escrow Policy." };
  }
  if (/\b(?:whatsapp|watsapp|whatsap|telegram|wechat|call\s*me|call\s*on|ring\s*me|phone\s*no|mobile\s*no|contact\s*no|direct\s*deal|outside\s*platform|gpay|phonepe|paytm|upi\s*id|insta(?:gram)?\s*id)\b/i.test(src)) {
    return { blocked: true, reason: "Off-platform messaging or direct-contact solicitation is blocked." };
  }
  if (/\b[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]\b/i.test(src) || /\b[A-Z]{5}[0-9]{4}[A-Z]\b/i.test(src)) {
    return { blocked: true, reason: "Sharing GSTIN or PAN identifiers inside trade messages is disabled to protect escrow privacy." };
  }
  const phoneCandidates = src.match(/(?:\+?\d[\d\s\-().]{7,16}\d)/g) || [];
  for (const cand of phoneCandidates) {
    if (/^(?:ORD|RFQ|QT|SMP|SHP|BATCH|LOT|QC|KB)-/i.test(cand.trim())) continue;
    const digits = cand.replace(/\D/g, "");
    if (digits.length >= 10 && digits.length <= 13) {
      if (digits.length === 10 && /^[6-9]/.test(digits)) {
        return { blocked: true, reason: "Phone and mobile numbers are blocked to protect Kapda Bazaar Trade Escrow." };
      }
      if (digits.length > 10 || /^\s*(?:\+|00)/.test(cand)) {
        return { blocked: true, reason: "Phone numbers with country codes are blocked to protect Kapda Bazaar Trade Escrow." };
      }
    }
  }
  return { blocked: false, reason: null };
}

function redactOffPlatformContact(text = ""): string {
  let out = String(text || "");
  out = out.replace(/[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/gi, "[REDACTED-EMAIL]");
  out = out.replace(/(?:https?:\/\/|www\.)\S+/gi, "[REDACTED-URL]");
  out = out.replace(/\b[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]\b/gi, "[REDACTED-GSTIN]");
  out = out.replace(/(?:\+?91[\s-]?)?[6-9]\d{4}[\s-]?\d{5}\b/g, "[REDACTED-PHONE]");
  return out;
}

function checkCleanTextFields(fields: Array<[string, unknown]>) {
  for (const [label, val] of fields) {
    const chk = containsOffPlatformContact(String(val || ""));
    if (chk.blocked) {
      return {
        ok: false,
        res: json(400, {
          ok: false,
          error_code: "OFF_PLATFORM_CONTACT_BLOCKED",
          error: `${label}: ${chk.reason}`,
        }),
      };
    }
  }
  return { ok: true, res: null };
}

function computeTieredUnitPrice(basePrice: number, moqQty = 1, orderQty = 1) {
  const base = Math.max(1, Number(basePrice) || 1);
  const moq = Math.max(1, Number(moqQty) || 1);
  const qty = Math.max(1, Number(orderQty) || 1);
  if (qty >= moq * 10) return { unitPrice: +(base * 0.92).toFixed(2), tierLabel: "Contract Tier (-8%)" };
  if (qty >= moq * 3) return { unitPrice: +(base * 0.96).toFixed(2), tierLabel: "Volume Tier (-4%)" };
  return { unitPrice: +base.toFixed(2), tierLabel: "Standard Lot Rate" };
}

function maskCityOnlyAddress(rawAddr = "") {
  const parts = String(rawAddr || "").split(",").map((s) => s.trim()).filter(Boolean);
  if (parts.length >= 2) return `${parts[parts.length - 2]}, ${parts[parts.length - 1]} (Escrow Protected Hub)`;
  return parts[0] ? `${parts[0]} (Escrow Protected Hub)` : "Buyer Hub (Escrow Protected)";
}

function maskOrgForCounterparty(o: Record<string, unknown>, revealIdentity = false) {
  const copy: Record<string, unknown> = {
    id: o.id,
    org_name: revealIdentity ? o.org_name : tradeHandleForOrg(String(o.id), String(o.primary_role), String(o.city || "")),
    org_type: o.org_type,
    primary_role: o.primary_role,
    city: o.city,
    state: o.state,
    country: o.country,
    verification_status: o.verification_status,
    rating: o.rating,
    on_time_delivery_pct: o.on_time_delivery_pct,
    quality_pass_pct: o.quality_pass_pct,
    avg_response_hours: o.avg_response_hours,
    gst_verified: Boolean(o.gstin),
    identity_masked: !revealIdentity,
  };
  if (revealIdentity) {
    copy.gstin = o.gstin || null;
    copy.pan = o.pan || null;
    copy.business_address = o.business_address || null;
    copy.pin_code = o.pin_code || null;
    copy.website = o.website || null;
  }
  return copy;
}

function nowStamp(): string {
  return new Date().toISOString().slice(0, 16).replace("T", " ");
}

function calculateLandedCost(
  unitPrice: number,
  quantity: number,
  shippingCost = 4500,
  gstPct = 5,
  opts: { buyerState?: unknown; sellerState?: unknown; sampleCreditInr?: number } = {},
) {
  const qty = Math.max(1, Number(quantity) || 1);
  const price = Math.max(0, Number(unitPrice) || 0);
  const freight = Math.max(0, Number(shippingCost) || 0);
  const gstRate = Math.max(0, Number(gstPct) || 5);
  const sampleCreditInr = Math.max(0, Number(opts?.sampleCreditInr || 0));
  const materialCost = Math.round(price * qty);
  const gstAmount = Math.round((materialCost * gstRate) / 100);
  const sameState =
    opts?.buyerState &&
    opts?.sellerState &&
    String(opts.buyerState).trim().toLowerCase() === String(opts.sellerState).trim().toLowerCase();
  const gstMode = sameState ? "CGST_SGST_5" : "IGST_5";
  const cgstInr = sameState ? Math.round((gstAmount / 2) * 100) / 100 : 0;
  const sgstInr = sameState ? Math.round((gstAmount - cgstInr) * 100) / 100 : 0;
  const igstInr = sameState ? 0 : gstAmount;
  const grandTotal = Math.max(0, Math.round(materialCost + gstAmount + freight - sampleCreditInr));
  return {
    materialCost,
    freight,
    gstPct: gstRate,
    gstAmount,
    gstMode,
    cgstInr,
    sgstInr,
    igstInr,
    sampleCreditAppliedInr: sampleCreditInr,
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
  revealIdentity = false,
) {
  const city = String(org?.city || u.city || "Surat");
  const state = String(org?.state || u.state || "Gujarat");
  if (revealIdentity) {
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
      gst_verified: Boolean(org?.gstin || u.gst_number),
      city,
      state,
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
  const maskedHandle = tradeHandleForOrg(
    String(u.organization_id || org?.id || ""),
    String(org?.primary_role || u.role || "SELLER"),
    city,
  );
  return {
    id: u.id,
    role: u.role,
    organization_id: u.organization_id,
    full_name: "Kapda Bazaar Verified Desk",
    name: maskedHandle,
    sub_role: u.sub_role || org?.org_type || "Textile Manufacturing Unit",
    company_name: maskedHandle,
    trade_handle: maskedHandle,
    gst_verified: Boolean(org?.gstin || u.gst_number),
    identity_masked: true,
    city,
    state,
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
  const isOwner = Boolean(actorRole === "SELLER" && actorOrgId && copy.seller_org_id === actorOrgId);
  const canSeeInventory = actorRole === "ADMIN" || isOwner;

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

  if (actorRole !== "ADMIN" && !isOwner) {
    copy.supplier_name = tradeHandleForOrg(
      String(copy.seller_org_id || ""),
      "SELLER",
      String(copy.manufacturing_location || ""),
    );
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
  const isAdmin = actorRole === "ADMIN";

  const products = (raw.products || [])
    .filter((p) => {
      if (isAdmin) return true;
      if (actorRole === "SELLER" && p.seller_org_id === actorOrg) return true;
      return p.moderation_status === "PUBLISHED";
    })
    .map((p) => sanitizeProductForActor(p, actorRole, actorOrg, invByProduct));

  const order_reviews = (raw.order_reviews || []).map((rv) => {
    const bOrg = orgsById.get(String(rv.buyer_org_id || ""));
    return {
      id: rv.id,
      order_id: rv.order_id,
      product_id: rv.product_id,
      buyer_org_id: rv.buyer_org_id,
      seller_org_id: rv.seller_org_id,
      rating: Number(rv.rating || 5),
      quality_rating: Number(rv.quality_rating || rv.rating || 5),
      delivery_rating: Number(rv.delivery_rating || rv.rating || 5),
      spec_accuracy_rating: Number(rv.spec_accuracy_rating || rv.rating || 5),
      comment: isAdmin ? rv.comment : redactOffPlatformContact(String(rv.comment || "")),
      verified_purchase: Boolean(rv.verified_purchase ?? true),
      reviewer_handle: tradeHandleForOrg(String(rv.buyer_org_id || ""), "BUYER", String(bOrg?.city || "")),
      created_at: rv.created_at,
    };
  });

  const inventory = isAdmin
    ? invList
    : actorRole === "SELLER"
      ? invList.filter((i) => i.seller_org_id === actorOrg)
      : [];

  const rfqs = (raw.rfqs || [])
    .filter((r) => isAdmin || actorRole === "SELLER" || r.buyer_org_id === actorOrg)
    .map((r) => {
      if (isAdmin || r.buyer_org_id === actorOrg) return r;
      const bOrg = orgsById.get(String(r.buyer_org_id || ""));
      return {
        ...r,
        buyer_company: tradeHandleForOrg(String(r.buyer_org_id || ""), "BUYER", String(bOrg?.city || r.delivery_city || "")),
        notes: redactOffPlatformContact(String(r.notes || "")),
        required_specs: redactOffPlatformContact(String(r.required_specs || "")),
      };
    });
  const myRfqIds = new Set(rfqs.filter((r) => r.buyer_org_id === actorOrg).map((r) => r.id));

  const quotations = (raw.quotations || [])
    .filter((q) => isAdmin || q.seller_org_id === actorOrg || myRfqIds.has(q.rfq_id))
    .map((q) => {
      if (isAdmin || q.seller_org_id === actorOrg) return q;
      const sOrg = orgsById.get(String(q.seller_org_id || ""));
      return {
        ...q,
        seller_company: tradeHandleForOrg(String(q.seller_org_id || ""), "SELLER", String(sOrg?.city || "")),
        quality_specs_note: redactOffPlatformContact(String(q.quality_specs_note || "")),
      };
    });

  const samples = (raw.samples || [])
    .filter((s) => isAdmin || s.buyer_org_id === actorOrg || s.seller_org_id === actorOrg)
    .map((s) => {
      if (isAdmin || s.seller_org_id === actorOrg) return s;
      const sOrg = orgsById.get(String(s.seller_org_id || ""));
      return {
        ...s,
        seller_company: tradeHandleForOrg(String(s.seller_org_id || ""), "SELLER", String(sOrg?.city || "")),
      };
    });

  const shipments = (raw.shipments || []).filter(
    (s) =>
      isAdmin ||
      s.buyer_org_id === actorOrg ||
      s.seller_org_id === actorOrg ||
      s.logistics_org_id === actorOrg,
  );
  const shipmentOrderIds = new Set(shipments.map((s) => s.order_id));

  const inspections = (raw.inspections || []).filter((ins) => {
    if (isAdmin || ins.inspector_org_id === actorOrg) return true;
    return (raw.orders || []).some(
      (o) => o.id === ins.order_id && (o.buyer_org_id === actorOrg || o.seller_org_id === actorOrg),
    );
  });
  const inspectionOrderIds = new Set(inspections.map((i) => i.order_id));

  const orders = (raw.orders || [])
    .filter(
      (o) =>
        isAdmin ||
        o.buyer_org_id === actorOrg ||
        o.seller_org_id === actorOrg ||
        shipmentOrderIds.has(o.id) ||
        inspectionOrderIds.has(o.id),
    )
    .map((o) => {
      if (isAdmin) return o;
      const sOrg = orgsById.get(String(o.seller_org_id || ""));
      const bOrg = orgsById.get(String(o.buyer_org_id || ""));
      const copy: Record<string, unknown> = { ...o };
      if (o.seller_org_id !== actorOrg) {
        copy.seller_company = tradeHandleForOrg(String(o.seller_org_id || ""), "SELLER", String(sOrg?.city || ""));
      }
      copy.buyer_company =
        o.buyer_org_id === actorOrg
          ? bOrg?.org_name || "Your Organization"
          : tradeHandleForOrg(String(o.buyer_org_id || ""), "BUYER", String(bOrg?.city || ""));
      if (actorRole === "SELLER") {
        copy.delivery_address = maskCityOnlyAddress(String(o.delivery_address || ""));
      }
      return copy;
    });
  const visibleOrderIds = new Set(orders.map((o) => o.id));

  const batches = (raw.batches || []).filter(
    (b) => isAdmin || b.seller_org_id === actorOrg || visibleOrderIds.has(b.order_id),
  );
  const visibleBatchIds = new Set(batches.map((b) => b.id));
  const lots = (raw.lots || []).filter(
    (l) => isAdmin || visibleBatchIds.has(l.batch_id),
  );

  const business_verification = (raw.business_verification || []).filter(
    (v) => isAdmin || v.organization_id === actorOrg,
  );

  const business_documents = (raw.business_documents || []).filter((d) => {
    if (isAdmin) return true;
    if (d.visibility_scope === "PUBLIC_VERIFIED") return true;
    if (d.organization_id === actorOrg) return true;
    if (d.visibility_scope === "ORDER_PARTIES" && visibleOrderIds.has(d.linked_entity_id)) return true;
    return false;
  });

  const messages = (raw.messages || [])
    .filter((m) => isAdmin || m.sender_org_id === actorOrg || m.recipient_org_id === actorOrg)
    .map((m) =>
      isAdmin
        ? m
        : {
            ...m,
            subject: redactOffPlatformContact(String(m.subject || "")),
            body: redactOffPlatformContact(String(m.body || "")),
          },
    );

  const notifications = (raw.notifications || []).filter(
    (n) => isAdmin || n.recipient_org_id === actorOrg,
  );

  const audit_logs = isAdmin ? raw.audit_logs || [] : [];

  const sellerProfiles = (raw.users || [])
    .filter((u) => u && u.id !== actor.id && u.role === "SELLER" && u.account_status !== "SUSPENDED")
    .map((u) => sanitizePublicSupplierProfile(u, orgsById.get(String(u.organization_id)), isAdmin));

  const users = isAdmin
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
  const scopedOrgs = (isAdmin ? orgs : orgs.filter((o) => visibleOrgIds.has(String(o.id)))).map((o) =>
    maskOrgForCounterparty(o, isAdmin || o.id === actorOrg),
  );

  const prefs = (raw.user_preferences || []).find((p) => p.user_id === actor.id);

  return {
    organizations: scopedOrgs,
    users,
    business_verification,
    manufacturing_capabilities: raw.manufacturing_capabilities || [],
    product_categories: raw.product_categories || [],
    products,
    order_reviews,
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
    contact_inquiries: isAdmin ? raw.contact_inquiries || [] : [],
  };
}

async function loadRawSnapshot(admin: SupabaseClient) {
  const tables = [
    "organizations",
    "product_categories",
    "products",
    "manufacturing_capabilities",
    "business_documents",
    "order_reviews",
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
          : ["rfqs", "quotations", "samples", "orders", "messages", "notifications", "audit_logs", "order_reviews"].includes(tbl)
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
    const searchParams = new URL(req.url).searchParams;
    const ESCROW_LOCKED_STAGES = [
      "Seller Accepted",
      "Production Started",
      "Production In Progress",
      "Quality Inspection",
      "Ready for Dispatch",
      "Handed Over to Logistics",
      "Dispatched",
      "In Transit",
    ];

    // --- RFQs ---
    if (method === "POST" && route === "/rfqs") {
      if (!["BUYER", "ADMIN"].includes(role)) {
        return json(403, { ok: false, error: "Only Buyers or Admins can create RFQs." });
      }
      const cleanChk = checkCleanTextFields([
        ["RFQ Title", body.title],
        ["Specifications", body.required_specs],
        ["Notes", body.notes],
      ]);
      if (!cleanChk.ok && cleanChk.res) return cleanChk.res;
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
      const cleanChk = checkCleanTextFields([["Quotation Notes", body.notes || body.quality_specs_note]]);
      if (!cleanChk.ok && cleanChk.res) return cleanChk.res;
      const rfq = await getById(admin, "rfqs", String(body.rfq_id || ""));
      if (!rfq) return json(404, { ok: false, error: "RFQ not found." });
      const price = Number(body.offered_price || rfq.target_price);
      const days = Number(body.lead_time_days || 10);
      const ship = Number(body.shipping_cost ?? 4500);
      const qty = Number(rfq.required_qty || 1000);
      const validityDays = Math.max(1, Number(body.validity_days || 7));
      const buyerOrg = await getById(admin, "organizations", String(rfq.buyer_org_id || ""));
      const sellerOrg = await getById(admin, "organizations", orgId);
      const lc = calculateLandedCost(price, qty, ship, 5, {
        buyerState: buyerOrg?.state,
        sellerState: sellerOrg?.state || actor.state,
      });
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
        payment_terms: "100% Advance Secured in Kapda Bazaar Escrow",
        quality_specs_note: String(
          body.notes || body.quality_specs_note || "Includes QA compliance guarantee.",
        ),
        sample_available: true,
        certifications: actor.certifications || ["ISO 9001:2015"],
        technical_match_score: 98.5,
        revision_number: 1,
        validity_days: validityDays,
        expires_at: new Date(Date.now() + validityDays * 86400000).toISOString(),
        status: "SUBMITTED",
      });
      await notifyOrg(
        admin,
        String(rfq.buyer_org_id),
        "QUOTATION",
        `New Mill Quotation ${quote.quote_number}`,
        `${tradeHandleForOrg(orgId, "SELLER", String(actor.city || ""))} quoted ₹${price}/${rfq.unit} for ${rfq.rfq_number}.`,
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
      if (quote.expires_at && new Date(String(quote.expires_at)).getTime() < Date.now()) {
        return json(400, { ok: false, error: "This quotation has expired. Request a revised quote." });
      }
      await updateRow(admin, "quotations", String(quote.id), { status: "ACCEPTED" });
      const qty = Number(rfq?.required_qty || quote.moq_qty || 1000);
      const buyerOrg = await getById(admin, "organizations", String(rfq?.buyer_org_id || orgId));
      const sellerOrg = await getById(admin, "organizations", String(quote.seller_org_id || ""));
      const lc = calculateLandedCost(Number(quote.offered_price), qty, Number(quote.shipping_cost || 4500), 5, {
        buyerState: buyerOrg?.state || actor.state,
        sellerState: sellerOrg?.state,
      });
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
        order_stage: "Awaiting 100% Advance Payment",
        payment_model: "100% Advance Escrow",
        payment_status: "PENDING_ADVANCE",
        advance_paid_inr: 0,
        gst_mode: lc.gstMode,
        cgst_inr: lc.cgstInr,
        sgst_inr: lc.sgstInr,
        igst_inr: lc.igstInr,
        payment_terms: "100% Advance Secured in Kapda Bazaar Escrow",
        delivery_address: `${actor.city || "Mumbai"}, ${actor.state || "Maharashtra"}`,
        timeline: [
          {
            stage: "Quote Accepted — 100% Advance Escrow Pending",
            timestamp: nowStamp(),
            actor_role: role,
            actor_name: "Kapda Bazaar Escrow Desk",
            note: `Accepted Quote ${quote.quote_number} (100% Advance Required Before Mill Production)`,
          },
        ],
      });
      await notifyOrg(
        admin,
        String(quote.seller_org_id),
        "ORDER",
        `Purchase Order Issued (Escrow Pending): ${order.order_number}`,
        `Buyer accepted quotation ${quote.quote_number}. Total ₹${order.total_amount}. Production unlocks once 100% Advance clears in Escrow.`,
      );
      await writeAudit(admin, actor, "ORDER_CREATED", "ORDER", String(order.id), `Converted ${quote.quote_number} (100% Advance Escrow)`);
      return json(201, { ok: true, order });
    }

    m = route.match(/^\/quotations\/([^/]+)\/revise$/);
    if (method === "POST" && m) {
      if (!["BUYER", "ADMIN"].includes(role)) {
        return json(403, { ok: false, error: "Only Buyers can request quote revisions." });
      }
      const cleanChk = checkCleanTextFields([["Negotiation Message", body.message]]);
      if (!cleanChk.ok && cleanChk.res) return cleanChk.res;
      const quote = await getById(admin, "quotations", m[1]);
      if (!quote) return json(404, { ok: false, error: "Quotation not found." });
      const rfq = await getById(admin, "rfqs", String(quote.rfq_id));
      if (role !== "ADMIN" && rfq && rfq.buyer_org_id !== orgId) {
        return json(403, { ok: false, error: "Forbidden for another organization RFQ." });
      }
      const updated = await updateRow(admin, "quotations", String(quote.id), {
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
      const tiered = computeTieredUnitPrice(Number(prod.price_per_unit), Number(prod.moq_qty), qty);
      const sampleCredit = Number(smp.fee_inr || 0);
      const buyerOrg = await getById(admin, "organizations", String(smp.buyer_org_id));
      const sellerOrg = await getById(admin, "organizations", String(smp.seller_org_id));
      const lc = calculateLandedCost(tiered.unitPrice, qty, 4500, 5, {
        buyerState: buyerOrg?.state || actor.state,
        sellerState: sellerOrg?.state,
        sampleCreditInr: sampleCredit,
      });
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
        unit_price: tiered.unitPrice,
        shipping_cost: lc.freight,
        total_amount: lc.grandTotal,
        order_stage: "Awaiting 100% Advance Payment",
        payment_model: "100% Advance Escrow",
        payment_status: "PENDING_ADVANCE",
        advance_paid_inr: 0,
        gst_mode: lc.gstMode,
        cgst_inr: lc.cgstInr,
        sgst_inr: lc.sgstInr,
        igst_inr: lc.igstInr,
        sample_credit_applied_inr: sampleCredit,
        payment_terms: "100% Advance Secured in Kapda Bazaar Escrow",
        delivery_address: `${actor.city || "Mumbai"}, ${actor.state || "Maharashtra"}`,
        timeline: [
          {
            stage: `Converted from Sample ${smp.sample_number} — 100% Advance Pending`,
            timestamp: nowStamp(),
            actor_role: role,
            actor_name: "Kapda Bazaar Escrow Desk",
            note: `Sample credit ₹${sampleCredit} applied; pay 100% advance into Escrow before mill production.`,
          },
        ],
      });
      await updateRow(admin, "samples", String(smp.id), { linked_order_id: order.id });
      return json(201, { ok: true, order });
    }

    // --- Direct & Repeat Orders + Escrow + Tracking + Stage Updates + Reviews + Disputes ---
    if (method === "POST" && route === "/orders") {
      if (!["BUYER", "ADMIN"].includes(role)) {
        return json(403, { ok: false, error: "Only Buyers can place bulk orders." });
      }
      const cleanChk = checkCleanTextFields([["Delivery Address", body.delivery_address]]);
      if (!cleanChk.ok && cleanChk.res) return cleanChk.res;
      const prod = await getById(admin, "products", String(body.product_id || ""));
      if (!prod) return json(404, { ok: false, error: "Product not found." });
      const qty = Number(body.quantity || prod.moq_qty);
      if (!Number.isFinite(qty) || qty <= 0) {
        return json(400, { ok: false, error: "Order quantity must be positive." });
      }
      const tiered = computeTieredUnitPrice(Number(prod.price_per_unit), Number(prod.moq_qty), qty);
      const buyerOrg = await getById(admin, "organizations", orgId);
      const sellerOrg = await getById(admin, "organizations", String(prod.seller_org_id));
      const lc = calculateLandedCost(tiered.unitPrice, qty, 4500, 5, {
        buyerState: buyerOrg?.state || actor.state,
        sellerState: sellerOrg?.state,
      });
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
        unit_price: tiered.unitPrice,
        shipping_cost: lc.freight,
        total_amount: lc.grandTotal,
        payment_model: "100% Advance Escrow",
        payment_status: "PENDING_ADVANCE",
        advance_paid_inr: 0,
        gst_mode: lc.gstMode,
        cgst_inr: lc.cgstInr,
        sgst_inr: lc.sgstInr,
        igst_inr: lc.igstInr,
        payment_terms: "100% Advance Secured in Kapda Bazaar Escrow",
        delivery_address: String(body.delivery_address || `${actor.city || "Mumbai"}, ${actor.state || "Maharashtra"}`),
        order_stage: "Awaiting 100% Advance Payment",
        timeline: [
          {
            stage: "Direct Order Placed — Awaiting 100% Advance Escrow",
            timestamp: nowStamp(),
            actor_role: role,
            actor_name: "Kapda Bazaar Escrow Desk",
            note: `${tiered.tierLabel} • Advance ₹${lc.grandTotal} required prior to mill production.`,
          },
        ],
      });
      await notifyOrg(
        admin,
        String(prod.seller_org_id),
        "ORDER",
        `New Bulk Order (Advance Pending) ${order.order_number}`,
        `${tradeHandleForOrg(orgId, "BUYER", String(actor.city || ""))} placed ${qty} ${prod.moq_unit} of ${prod.product_code}. Production unlocks once 100% advance settles in Escrow.`,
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
      const basePrice = prod ? Number(prod.price_per_unit) : Number(old.unit_price);
      const tiered = prod ? computeTieredUnitPrice(basePrice, Number(prod.moq_qty), Number(old.quantity)) : { unitPrice: basePrice };
      const buyerOrg = await getById(admin, "organizations", String(old.buyer_org_id));
      const sellerOrg = await getById(admin, "organizations", String(old.seller_org_id));
      const lc = calculateLandedCost(tiered.unitPrice, Number(old.quantity), Number(old.shipping_cost || 4500), 5, {
        buyerState: buyerOrg?.state || actor.state,
        sellerState: sellerOrg?.state,
      });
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
        unit_price: tiered.unitPrice,
        shipping_cost: lc.freight,
        total_amount: lc.grandTotal,
        payment_model: "100% Advance Escrow",
        payment_status: "PENDING_ADVANCE",
        advance_paid_inr: 0,
        gst_mode: lc.gstMode,
        cgst_inr: lc.cgstInr,
        sgst_inr: lc.sgstInr,
        igst_inr: lc.igstInr,
        payment_terms: "100% Advance Secured in Kapda Bazaar Escrow",
        delivery_address: old.delivery_address,
        order_stage: "Awaiting 100% Advance Payment",
        is_disputed: false,
        timeline: [
          {
            stage: `Repeat Order from ${old.order_number} — 100% Advance Pending`,
            timestamp: nowStamp(),
            actor_role: role,
            actor_name: "Kapda Bazaar Escrow Desk",
          },
        ],
      });
      return json(201, { ok: true, order: reord });
    }

    m = route.match(/^\/orders\/([^/]+)\/pay-advance$/);
    if (method === "POST" && m) {
      if (!["BUYER", "ADMIN"].includes(role)) {
        return json(403, { ok: false, error: "Only Buyers or Admins can settle 100% advance escrow." });
      }
      const ord = await getById(admin, "orders", m[1]);
      if (!ord) return json(404, { ok: false, error: "Order not found." });
      if (role !== "ADMIN" && ord.buyer_org_id !== orgId) {
        return json(403, { ok: false, error: "You can only pay advance for your own organization orders." });
      }
      if (ord.payment_status === "ESCROW_HELD" || ord.payment_status === "ESCROW_RELEASED") {
        return json(200, { ok: true, order: ord, message: "100% Advance already secured in Escrow." });
      }
      const mode = String(body.mode || "utr_transfer");
      const channel = String(body.payment_channel || "NEFT / RTGS / Corporate UPI");
      if (mode === "razorpay_verify") {
        const rzSecret = Deno.env.get("RAZORPAY_KEY_SECRET") ?? "";
        const rzOrd = String(body.razorpay_order_id || "");
        const rzPay = String(body.razorpay_payment_id || "");
        const rzSig = String(body.razorpay_signature || "");
        if (!rzSecret || !rzOrd || !rzPay || !rzSig) {
          return json(400, { ok: false, error: "Missing Razorpay verification parameters." });
        }
        const expected = await hmacSha256Hex(rzSecret, `${rzOrd}|${rzPay}`);
        if (expected !== rzSig) {
          return json(400, { ok: false, error: "Invalid Razorpay signature verification." });
        }
        const timeline = Array.isArray(ord.timeline) ? [...ord.timeline] : [];
        timeline.push({
          stage: "100% Advance Secured in Escrow (Razorpay)",
          timestamp: nowStamp(),
          actor_role: role,
          actor_name: "Kapda Bazaar Escrow Desk",
          note: `Verified PG Payment ${rzPay} — Mill production unlocked.`,
        });
        const updated = await updateRow(admin, "orders", String(ord.id), {
          payment_status: "ESCROW_HELD",
          advance_paid_inr: Number(ord.total_amount),
          advance_paid_at: new Date().toISOString(),
          payment_gateway: "RAZORPAY",
          payment_reference: rzPay,
          order_stage: "Production Pending",
          timeline,
          updated_at: new Date().toISOString(),
        });
        await notifyOrg(admin, String(ord.seller_org_id), "ESCROW_PAID", `100% Advance Settled: ${ord.order_number}`, `Escrow ₹${ord.total_amount} secured. You may now start mill production.`);
        await writeAudit(admin, actor, "ESCROW_ADVANCE_HELD", "ORDER", String(ord.order_number), `Razorpay ${rzPay}`);
        return json(200, { ok: true, order: updated });
      }

      const utr = String(body.payment_reference || "").trim().toUpperCase();
      if (utr.length < 8) {
        return json(400, { ok: false, error: "Enter a valid Bank UTR / IMPS / Corporate UPI Transaction Reference (min 8 characters)." });
      }
      const timeline = Array.isArray(ord.timeline) ? [...ord.timeline] : [];
      timeline.push({
        stage: "100% Advance UTR Submitted (Escrow Verification)",
        timestamp: nowStamp(),
        actor_role: role,
        actor_name: "Kapda Bazaar Escrow Desk",
        note: `${channel} Ref: ${utr} • Amount: ₹${ord.total_amount}`,
      });
      const updated = await updateRow(admin, "orders", String(ord.id), {
        payment_status: "UTR_SUBMITTED",
        advance_paid_inr: Number(ord.total_amount),
        advance_paid_at: new Date().toISOString(),
        payment_gateway: channel,
        payment_reference: utr,
        order_stage: "Escrow UTR Verification Pending",
        timeline,
        updated_at: new Date().toISOString(),
      });
      await notifyOrg(admin, "org-admin-1", "ESCROW_UTR", `Verify 100% Advance UTR: ${ord.order_number}`, `Buyer submitted ${channel} Ref ${utr} (₹${ord.total_amount}).`);
      await writeAudit(admin, actor, "ESCROW_UTR_SUBMITTED", "ORDER", String(ord.order_number), `${channel}: ${utr}`);
      return json(200, { ok: true, order: updated });
    }

    m = route.match(/^\/admin\/orders\/([^/]+)\/verify-escrow$/);
    if (method === "POST" && m) {
      if (role !== "ADMIN") return json(403, { ok: false, error: "Admin governance privilege required." });
      const ord = await getById(admin, "orders", m[1]);
      if (!ord) return json(404, { ok: false, error: "Order not found." });
      const timeline = Array.isArray(ord.timeline) ? [...ord.timeline] : [];
      timeline.push({
        stage: "100% Advance Confirmed in Escrow — Production Unlocked",
        timestamp: nowStamp(),
        actor_role: "ADMIN",
        actor_name: "Kapda Bazaar Escrow Treasury",
        note: `Verified ₹${ord.total_amount} (Ref: ${ord.payment_reference || "Escrow Credit"})`,
      });
      const updated = await updateRow(admin, "orders", String(ord.id), {
        payment_status: "ESCROW_HELD",
        advance_paid_inr: Number(ord.total_amount),
        advance_paid_at: ord.advance_paid_at || new Date().toISOString(),
        order_stage: ["Awaiting 100% Advance Payment", "Escrow UTR Verification Pending"].includes(String(ord.order_stage))
          ? "Production Pending"
          : ord.order_stage,
        timeline,
        updated_at: new Date().toISOString(),
      });
      await notifyOrg(admin, String(ord.seller_org_id), "ESCROW_PAID", `100% Advance Verified: ${ord.order_number}`, `Escrow ₹${ord.total_amount} is secured. Mill production & QA can begin now.`);
      await notifyOrg(admin, String(ord.buyer_org_id), "ESCROW_PAID", `Escrow Advance Verified: ${ord.order_number}`, `100% Advance verified in Escrow. Mill production unlocked.`);
      await writeAudit(admin, actor, "ESCROW_VERIFIED_HELD", "ORDER", String(ord.order_number), `Verified ₹${ord.total_amount}`);
      return json(200, { ok: true, order: updated });
    }

    m = route.match(/^\/admin\/orders\/([^/]+)\/release-escrow$/);
    if (method === "POST" && m) {
      if (role !== "ADMIN") return json(403, { ok: false, error: "Admin privilege required." });
      const ord = await getById(admin, "orders", m[1]);
      if (!ord) return json(404, { ok: false, error: "Order not found." });
      if (ord.payment_status !== "ESCROW_HELD") {
        return json(400, { ok: false, error: "Order must be in ESCROW_HELD state before payout release." });
      }
      const timeline = Array.isArray(ord.timeline) ? [...ord.timeline] : [];
      timeline.push({
        stage: "Escrow Payout Released to Mill",
        timestamp: nowStamp(),
        actor_role: "ADMIN",
        actor_name: "Kapda Bazaar Escrow Treasury",
        note: "Settlement released upon completed delivery & QA verification.",
      });
      const updated = await updateRow(admin, "orders", String(ord.id), {
        payment_status: "ESCROW_RELEASED",
        escrow_released_at: new Date().toISOString(),
        timeline,
        updated_at: new Date().toISOString(),
      });
      await notifyOrg(admin, String(ord.seller_org_id), "ESCROW_RELEASED", `Payout Released: ${ord.order_number}`, `Escrow settlement released for ${ord.order_number}.`);
      await writeAudit(admin, actor, "ESCROW_RELEASED", "ORDER", String(ord.order_number), `Released ₹${ord.total_amount}`);
      return json(200, { ok: true, order: updated });
    }

    m = route.match(/^\/orders\/([^/]+)\/dispatch$/);
    if (method === "POST" && m) {
      if (!["SELLER", "ADMIN"].includes(role)) {
        return json(403, { ok: false, error: "Only Mill Sellers or Admins can dispatch shipments." });
      }
      const cleanChk = checkCleanTextFields([["Dispatch Note", body.note], ["Carrier Name", body.carrier]]);
      if (!cleanChk.ok && cleanChk.res) return cleanChk.res;
      const ord = await getById(admin, "orders", m[1]);
      if (!ord) return json(404, { ok: false, error: "Order not found." });
      if (role === "SELLER" && ord.seller_org_id !== orgId) {
        return json(403, { ok: false, error: "Sellers can only dispatch their own mill orders." });
      }
      if (ord.payment_status !== "ESCROW_HELD" && ord.payment_status !== "ESCROW_RELEASED") {
        return json(403, {
          ok: false,
          error_code: "ESCROW_PAYMENT_REQUIRED",
          error: "100% Advance payment must be verified in Kapda Bazaar Escrow before mill dispatch.",
        });
      }
      const lrNum = String(body.lr_number || `LR-KB-${Math.floor(100000 + Math.random() * 899999)}`).trim().toUpperCase();
      const vehicleNo = String(body.vehicle_number || "").trim().toUpperCase();
      const ewayBill = String(body.eway_bill_number || "").trim().toUpperCase();
      if (Number(ord.total_amount || 0) >= 50000 && !ewayBill) {
        return json(400, { ok: false, error: "GST E-Way Bill Number is mandatory for consignments >= ₹50,000." });
      }
      const sellerOrg = await getById(admin, "organizations", String(ord.seller_org_id));
      const buyerOrg = await getById(admin, "organizations", String(ord.buyer_org_id));
      const originCity = `${sellerOrg?.city || actor.city || "Surat"}, ${sellerOrg?.state || actor.state || "Gujarat"}`;
      const destCity = `${buyerOrg?.city || "Mumbai"}, ${buyerOrg?.state || "Maharashtra"}`;
      const estDays = Math.max(1, Number(body.estimated_days || 4));
      const etaStr = new Date(Date.now() + estDays * 86400000).toISOString().slice(0, 10);
      const logisticsOrgId = String(body.logistics_org_id || "org-logistics-1");

      const shp = await insertRow(admin, "shipments", {
        id: uid("shp"),
        shipment_number: `SHP-2026-${Math.floor(500 + Math.random() * 9400)}`,
        order_id: ord.id,
        buyer_org_id: ord.buyer_org_id,
        seller_org_id: ord.seller_org_id,
        logistics_org_id: logisticsOrgId,
        origin_city: originCity,
        destination_city: destCity,
        tracking_reference: lrNum,
        lr_number: lrNum,
        eway_bill_number: ewayBill || null,
        carrier: String(body.carrier || "Kapda Freight Express Partner"),
        assignment_status: "PICKUP_SCHEDULED",
        vehicle_number: vehicleNo || "TBD at Mill Gate",
        rolls_count: body.rolls_count ? Number(body.rolls_count) : Math.max(1, Math.round(Number(ord.quantity || 100) / 50)),
        net_weight_kg: body.net_weight_kg ? Number(body.net_weight_kg) : Number(ord.quantity || 100),
        estimated_delivery_at: etaStr,
        is_delayed: false,
        progress_pct: 30,
        current_location: `${originCity} — Dispatch Manifest Created`,
        events: [
          {
            id: uid("ev"),
            status: "PICKUP_SCHEDULED",
            checkpoint: originCity,
            timestamp: nowStamp(),
            actor: "Mill Dispatch Desk",
            note: `LR ${lrNum}${ewayBill ? ` • E-Way ${ewayBill}` : ""}${vehicleNo ? ` • Truck ${vehicleNo}` : ""}`,
          },
        ],
      });

      const timeline = Array.isArray(ord.timeline) ? [...ord.timeline] : [];
      timeline.push({
        stage: "Handed Over to Logistics",
        timestamp: nowStamp(),
        actor_role: role,
        actor_name: "Mill Dispatch Desk",
        note: `Shipment ${shp.shipment_number} • LR ${lrNum} • ETA ${etaStr}`,
      });
      const updatedOrder = await updateRow(admin, "orders", String(ord.id), {
        order_stage: "Handed Over to Logistics",
        timeline,
        updated_at: new Date().toISOString(),
      });
      await notifyOrg(admin, logisticsOrgId, "SHIPMENT", `New Pickup Assigned: ${shp.shipment_number}`, `Pickup ${ord.order_number} from ${originCity} -> ${destCity}.`);
      await notifyOrg(admin, String(ord.buyer_org_id), "SHIPMENT", `Order Dispatched: ${ord.order_number}`, `Shipment ${shp.shipment_number} (LR: ${lrNum}) scheduled. ETA: ${etaStr}.`);
      return json(201, { ok: true, order: updatedOrder, shipment: shp });
    }

    if (method === "GET" && route === "/orders/track") {
      const q = String(searchParams.get("q") || "").trim().toUpperCase();
      if (!q) return json(400, { ok: false, error: "Order number or Shipment/LR number is required." });
      const { data: allOrders } = await admin.from("orders").select("*");
      const { data: allShips } = await admin.from("shipments").select("*");
      const matchedOrd = (allOrders || []).find(
        (o) => String(o.id).toUpperCase() === q || String(o.order_number || "").toUpperCase() === q,
      ) || (() => {
        const sh = (allShips || []).find(
          (s) =>
            String(s.shipment_number || "").toUpperCase() === q ||
            String(s.tracking_reference || "").toUpperCase() === q ||
            String(s.lr_number || "").toUpperCase() === q,
        );
        return sh ? (allOrders || []).find((o) => o.id === sh.order_id) : null;
      })();
      if (!matchedOrd) return json(404, { ok: false, error: `No order or shipment matched "${q}".` });
      const sh = (allShips || []).find((s) => s.order_id === matchedOrd.id) || null;
      if (
        role !== "ADMIN" &&
        matchedOrd.buyer_org_id !== orgId &&
        matchedOrd.seller_org_id !== orgId &&
        sh?.logistics_org_id !== orgId
      ) {
        return json(403, { ok: false, error: "Access denied: Order belongs to another enterprise organization." });
      }
      const { data: batch } = await admin.from("batches").select("*").eq("order_id", matchedOrd.id).maybeSingle();
      const { data: insp } = await admin.from("inspections").select("*").eq("order_id", matchedOrd.id).maybeSingle();
      return json(200, {
        ok: true,
        order: {
          id: matchedOrd.id,
          order_number: matchedOrd.order_number,
          product_name: matchedOrd.product_name,
          quantity: matchedOrd.quantity,
          unit: matchedOrd.unit,
          order_stage: matchedOrd.order_stage,
          payment_status: matchedOrd.payment_status,
          timeline: matchedOrd.timeline || [],
        },
        shipment: sh,
        batch,
        inspection: insp,
      });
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
      if (
        role === "SELLER" &&
        ESCROW_LOCKED_STAGES.includes(nextStage) &&
        ord.payment_status &&
        !["ESCROW_HELD", "ESCROW_RELEASED"].includes(String(ord.payment_status))
      ) {
        return json(403, {
          ok: false,
          error_code: "ESCROW_PAYMENT_REQUIRED",
          error: "100% Advance payment must be verified in Kapda Bazaar Escrow before starting production or dispatch.",
        });
      }
      if (role === "SELLER" && ["Production Started", "Production In Progress", "Quality Inspection"].includes(nextStage)) {
        const { data: existingBatch } = await admin.from("batches").select("id").eq("order_id", ord.id).maybeSingle();
        if (!existingBatch) {
          const batch = await insertRow(admin, "batches", {
            id: uid("bat"),
            batch_code: `BATCH-KB-${Math.floor(1000 + Math.random() * 8999)}`,
            order_id: ord.id,
            product_id: ord.product_id,
            seller_org_id: ord.seller_org_id,
            raw_material_origin: "Certified Mill Ring/Knitting Line",
            spinning_mill_ref: `SPIN-${Math.floor(100 + Math.random() * 899)}`,
            weaving_knitting_ref: `LOOM-${Math.floor(100 + Math.random() * 899)}`,
            dyeing_processing_ref: "Auto Soft-Flow VAT",
          });
          const lot = await insertRow(admin, "lots", {
            id: uid("lot"),
            lot_code: `LOT-${Math.floor(1000 + Math.random() * 8999)}`,
            batch_id: batch.id,
            shade_family: "Mill Master Shade",
            delta_e_value: 0.42,
            rolls_count: Math.max(1, Math.round(Number(ord.quantity || 100) / 50)),
            net_weight_kg: Number(ord.quantity || 100),
          });
          await insertRow(admin, "inspections", {
            id: uid("ins"),
            inspection_number: `INS-2026-${Math.floor(100 + Math.random() * 899)}`,
            report_number: `QC-KB-${Math.floor(1000 + Math.random() * 8999)}`,
            order_id: ord.id,
            batch_id: batch.id,
            lot_id: lot.id,
            inspector_org_id: "org-insp-1",
            method: "ASTM D5430 4-Point Inspection",
            status: "ASSIGNED",
          });
          await notifyOrg(admin, "org-insp-1", "INSPECTION", `New 4-Point QA Assigned: ${ord.order_number}`, `Batch ${batch.batch_code} ready for inspection.`);
        }
      }
      const timeline = Array.isArray(ord.timeline) ? [...ord.timeline] : [];
      timeline.push({
        stage: nextStage,
        timestamp: nowStamp(),
        actor_role: role,
        actor_name: role === "ADMIN" ? actor.full_name : tradeHandleForOrg(orgId, role),
        note: body.note ? String(body.note) : "",
      });
      const updated = await updateRow(admin, "orders", String(ord.id), {
        order_stage: nextStage,
        timeline,
        updated_at: new Date().toISOString(),
      });
      return json(200, { ok: true, order: updated });
    }

    m = route.match(/^\/orders\/([^/]+)\/review$/);
    if (method === "POST" && m) {
      if (!["BUYER", "ADMIN"].includes(role)) {
        return json(403, { ok: false, error: "Only Buyers can submit verified mill reviews." });
      }
      const cleanChk = checkCleanTextFields([["Review Comment", body.comment]]);
      if (!cleanChk.ok && cleanChk.res) return cleanChk.res;
      const ord = await getById(admin, "orders", m[1]);
      if (!ord) return json(404, { ok: false, error: "Order not found." });
      if (role !== "ADMIN" && ord.buyer_org_id !== orgId) {
        return json(403, { ok: false, error: "You can only review your own completed orders." });
      }
      if (!["Delivered", "Completed"].includes(String(ord.order_stage))) {
        return json(400, { ok: false, error: "Verified reviews can only be submitted after order delivery." });
      }
      const comment = String(body.comment || "").trim();
      if (comment.length < 10) {
        return json(400, { ok: false, error: "Please write at least 10 characters describing quality & SLA." });
      }
      const clamp5 = (n: unknown) => Math.max(1, Math.min(5, Number(n || 5)));
      const qR = clamp5(body.quality_rating || body.rating);
      const dR = clamp5(body.delivery_rating || body.rating);
      const sR = clamp5(body.spec_accuracy_rating || body.rating);
      const overall = Math.round(((qR + dR + sR) / 3) * 10) / 10;

      const review = await insertRow(admin, "order_reviews", {
        id: uid("rev"),
        order_id: ord.id,
        product_id: ord.product_id || null,
        buyer_org_id: ord.buyer_org_id,
        seller_org_id: ord.seller_org_id,
        reviewer_user_id: actor.id,
        rating: overall,
        quality_rating: qR,
        delivery_rating: dR,
        spec_accuracy_rating: sR,
        comment,
        verified_purchase: true,
      });
      const { data: sellerRevs } = await admin.from("order_reviews").select("rating").eq("seller_org_id", ord.seller_org_id);
      if (sellerRevs && sellerRevs.length > 0) {
        const avg = Math.round((sellerRevs.reduce((a, b) => a + Number(b.rating || 5), 0) / sellerRevs.length) * 10) / 10;
        await updateRow(admin, "organizations", String(ord.seller_org_id), { rating: avg });
      }
      return json(201, { ok: true, review });
    }

    m = route.match(/^\/orders\/([^/]+)\/dispute$/);
    if (method === "POST" && m) {
      const cleanChk = checkCleanTextFields([["Dispute Reason", body.dispute_reason || body.reason]]);
      if (!cleanChk.ok && cleanChk.res) return cleanChk.res;
      const ord = await getById(admin, "orders", m[1]);
      if (!ord) return json(404, { ok: false, error: "Order not found." });
      if (role !== "ADMIN" && ord.buyer_org_id !== orgId && ord.seller_org_id !== orgId) {
        return json(403, { ok: false, error: "Forbidden." });
      }
      const reason = String(body.dispute_reason || body.reason || "Quality / SLA discrepancy");
      const updated = await updateRow(admin, "orders", String(ord.id), {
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
      const cleanChk = checkCleanTextFields([["Product Name", body.product_name], ["Description", body.description]]);
      if (!cleanChk.ok && cleanChk.res) return cleanChk.res;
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
      const checkpoint =
        String(body.checkpoint || "").trim() ||
        (nextSt === "DELIVERED" ? String(sh.destination_city || "Buyer Hub") : "Regional Freight Corridor Hub");
      const note =
        String(body.note || "").trim() ||
        (nextSt === "DELIVERED"
          ? "Signed Proof of Delivery (POD) recorded & moisture seal verified."
          : `Shipment transitioned to ${nextSt}.`);
      const podRef = body.pod_reference ? String(body.pod_reference).trim() : sh.pod_reference;
      const progressMap: Record<string, number> = {
        ACCEPTED: 20,
        PICKUP_SCHEDULED: 30,
        PICKED_UP: 50,
        IN_TRANSIT: Math.min(90, Math.max(65, Number(sh.progress_pct || 55) + 15)),
        DELIVERED: 100,
      };
      const nextProgress = body.progress_pct !== undefined ? Number(body.progress_pct) : (progressMap[nextSt] ?? 65);
      events.push({
        id: uid("ev"),
        status: nextSt,
        checkpoint,
        timestamp: nowStamp(),
        actor: "Logistics Operations Desk",
        note: podRef ? `${note} (POD: ${podRef})` : note,
      });
      const updated = await updateRow(admin, "shipments", String(sh.id), {
        assignment_status: nextSt,
        progress_pct: nextProgress,
        pod_reference: podRef || null,
        current_location: `${checkpoint} — ${note}`,
        events,
        updated_at: new Date().toISOString(),
      });
      if (sh.order_id) {
        const ord = await getById(admin, "orders", String(sh.order_id));
        if (ord) {
          const ordTl = Array.isArray(ord.timeline) ? [...ord.timeline] : [];
          ordTl.push({
            stage: nextSt === "DELIVERED" ? "Delivered" : `Logistics: ${nextSt} (${checkpoint})`,
            timestamp: nowStamp(),
            actor_role: role,
            actor_name: "Kapda Freight Network",
            note,
          });
          await updateRow(admin, "orders", String(sh.order_id), {
            order_stage: nextSt === "DELIVERED" ? "Delivered" : (nextSt === "IN_TRANSIT" ? "In Transit" : ord.order_stage),
            timeline: ordTl,
            updated_at: new Date().toISOString(),
          });
        }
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

    // --- Messages, Documents Storage Upload/Signed Download, Notifications, Profile & Preferences ---
    if (method === "POST" && route === "/documents/upload") {
      const title = String(body.doc_title || body.file_name || "").trim();
      const fileName = String(body.file_name || title || "document.pdf").replace(/[^a-zA-Z0-9._-]/g, "_");
      const contentBase64 = String(body.content_base64 || "");
      const mimeType = String(body.mime_type || "application/pdf");
      const category = String(body.doc_category || "COMPLIANCE_DOC");
      const visScope = String(body.visibility_scope || "ORG_AND_ADMIN");
      const linkedEntityId = String(body.linked_entity_id || orgId);
      if (!title) return json(400, { ok: false, error: "Document title is required." });
      const cleanChk = checkCleanTextFields([["Document Title", title]]);
      if (!cleanChk.ok && cleanChk.res) return cleanChk.res;

      const docId = uid("doc");
      let storagePath: string | null = null;
      if (contentBase64) {
        const pure = contentBase64.includes(",") ? contentBase64.split(",").pop() || "" : contentBase64;
        const binStr = atob(pure);
        const bytes = new Uint8Array(binStr.length);
        for (let i = 0; i < binStr.length; i++) bytes[i] = binStr.charCodeAt(i);
        if (bytes.byteLength > 4 * 1024 * 1024) {
          return json(400, { ok: false, error: "File size exceeds 4 MB upload limit." });
        }
        storagePath = `${orgId}/${docId}-${fileName}`;
        const { error: upErr } = await admin.storage
          .from("kapda-trade-docs")
          .upload(storagePath, bytes, { contentType: mimeType, upsert: true });
        if (upErr) {
          return json(500, { ok: false, error: `Storage upload failed: ${upErr.message}` });
        }
      }
      const doc = await insertRow(admin, "business_documents", {
        id: docId,
        organization_id: orgId,
        uploaded_by_user_id: actor.id,
        doc_category: category,
        doc_title: title,
        file_name: fileName,
        visibility_scope: visScope,
        linked_entity_id: linkedEntityId,
        storage_path: storagePath,
        mime_type: mimeType,
      });
      return json(201, { ok: true, document: doc });
    }

    m = route.match(/^\/documents\/([^/]+)\/download$/);
    if (method === "GET" && m) {
      const doc = await getById(admin, "business_documents", m[1]);
      if (!doc) return json(404, { ok: false, error: "Document not found." });
      let orderPartyAllowed = false;
      if (doc.visibility_scope === "ORDER_PARTIES" && doc.linked_entity_id) {
        const ord = await getById(admin, "orders", String(doc.linked_entity_id));
        orderPartyAllowed = Boolean(ord && (ord.buyer_org_id === orgId || ord.seller_org_id === orgId));
      }
      const allowed =
        role === "ADMIN" ||
        doc.visibility_scope === "PUBLIC_VERIFIED" ||
        doc.organization_id === orgId ||
        orderPartyAllowed;
      if (!allowed) return json(403, { ok: false, error: "Forbidden to access this trade document." });
      if (!doc.storage_path) {
        return json(404, { ok: false, error: "No binary file uploaded for this metadata record yet." });
      }
      const { data, error } = await admin.storage
        .from("kapda-trade-docs")
        .createSignedUrl(String(doc.storage_path), 120);
      if (error || !data?.signedUrl) {
        return json(500, { ok: false, error: error?.message || "Failed creating signed URL." });
      }
      return json(200, { ok: true, signed_url: data.signedUrl, file_name: doc.file_name });
    }

    if (method === "POST" && route === "/messages") {
      const recOrg = String(body.recipient_org_id || "");
      const subj = String(body.subject || "Trade Message");
      const msgBody = String(body.body || "").trim();
      if (!recOrg || !msgBody) {
        return json(400, { ok: false, error: "Recipient organization and message body required." });
      }
      const cleanChk = checkCleanTextFields([
        ["Subject", subj],
        ["Message", msgBody],
      ]);
      if (!cleanChk.ok && cleanChk.res) return cleanChk.res;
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
