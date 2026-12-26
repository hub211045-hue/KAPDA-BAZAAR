/**
 * Kapda Bazaar Shared Domain Rules, RBAC, Inventory Privacy & AI Scoring
 */

import crypto from 'node:crypto';

export const ALLOWED_PUBLIC_ROLES = ['BUYER', 'SELLER'];
export const ALL_ROLES = ['BUYER', 'SELLER', 'ADMIN', 'LOGISTICS', 'INSPECTOR'];
export const PRODUCTION_STAGES = [
  'Production In Progress',
  'Ready for Dispatch',
  'Dispatched',
  'In Transit',
];

/**
 * Generates an irreversible platform trade alias so Buyer and Seller cannot
 * look up each other's legal company name, GSTIN, or website to bypass escrow.
 */
export function tradeHandleForOrg(orgId = '', primaryRole = 'SELLER', city = '') {
  const role = String(primaryRole || 'SELLER').toUpperCase();
  const idStr = String(orgId || '').trim();
  const hub = String(city || '').split(',')[0].trim();
  let tag = '0000';
  if (/^org-(seller|buyer|logistics|insp)-(\d+)$/i.test(idStr)) {
    const m = idStr.match(/^org-(?:seller|buyer|logistics|insp)-(\d+)$/i);
    tag = m ? m[1].padStart(2, '0') : '01';
  } else if (idStr) {
    tag = crypto.createHash('sha256').update(idStr).digest('hex').slice(0, 4).toUpperCase();
  }
  const roleLabel =
    role === 'BUYER'
      ? `Verified Buyer #KB-B${tag}`
      : role === 'LOGISTICS'
        ? `Freight Partner #KB-L${tag}`
        : role === 'INSPECTOR'
          ? `QA Lab #KB-Q${tag}`
          : `Verified Mill #KB-M${tag}`;
  return hub ? `${roleLabel} (${hub})` : roleLabel;
}

/**
 * Detects attempts to share direct contact info (phone, email, URLs, WhatsApp, GSTIN/PAN)
 * inside trade notes, RFQs, quotes, or chat messages to prevent off-platform bypass.
 */
export function containsOffPlatformContact(text = '') {
  const src = String(text || '').trim();
  if (!src) return { blocked: false, reason: null };

  if (/[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/i.test(src)) {
    return { blocked: true, reason: 'Email addresses cannot be shared in buyer-seller communications.' };
  }
  if (/(?:https?:\/\/|www\.|wa\.me\/|t\.me\/|instagram\.com|linkedin\.com|[a-z0-9-]{2,}\.(?:com|in|co\.in|org|net|io|biz|shop|site)(?:\/|\b))/i.test(src)) {
    return { blocked: true, reason: 'Website links and social URLs are blocked by Kapda Bazaar Escrow Policy.' };
  }
  if (/\b(?:whatsapp|watsapp|whatsap|telegram|wechat|call\s*me|call\s*on|ring\s*me|phone\s*no|mobile\s*no|contact\s*no|direct\s*deal|outside\s*platform|gpay|phonepe|paytm|upi\s*id|insta(?:gram)?\s*id)\b/i.test(src)) {
    return { blocked: true, reason: 'Off-platform messaging or direct-contact solicitation is blocked.' };
  }
  if (/\b[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]\b/i.test(src) || /\b[A-Z]{5}[0-9]{4}[A-Z]\b/i.test(src)) {
    return { blocked: true, reason: 'Sharing GSTIN or PAN identifiers inside trade messages is disabled to protect escrow privacy.' };
  }
  // Detect phone numbers (Indian 10-digit starting 6-9, +91/+1 prefixed, or spaced/hyphenated 10-digit numbers)
  const phoneCandidates = src.match(/(?:\+?\d[\d\s\-().]{7,16}\d)/g) || [];
  for (const cand of phoneCandidates) {
    if (/^(?:ORD|RFQ|QT|SMP|SHP|BATCH|LOT|QC|KB)-/i.test(cand.trim())) continue;
    const digits = cand.replace(/\D/g, '');
    if (digits.length >= 10 && digits.length <= 13) {
      if (digits.length === 10 && /^[6-9]/.test(digits)) {
        return { blocked: true, reason: 'Phone and mobile numbers are blocked to protect Kapda Bazaar Trade Escrow.' };
      }
      if (digits.length > 10 || /^\s*(?:\+|00)/.test(cand)) {
        return { blocked: true, reason: 'Phone numbers with country codes are blocked to protect Kapda Bazaar Trade Escrow.' };
      }
    }
  }
  return { blocked: false, reason: null };
}

export function redactOffPlatformContact(text = '') {
  let out = String(text || '');
  out = out.replace(/[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/gi, '[REDACTED-EMAIL]');
  out = out.replace(/(?:https?:\/\/|www\.)\S+/gi, '[REDACTED-URL]');
  out = out.replace(/\b[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]\b/gi, '[REDACTED-GSTIN]');
  out = out.replace(/(?:\+?91[\s-]?)?[6-9]\d{4}[\s-]?\d{5}\b/g, '[REDACTED-PHONE]');
  return out;
}

export function computeTieredUnitPrice(basePrice, moqQty = 1, orderQty = 1) {
  const base = Math.max(1, Number(basePrice) || 1);
  const moq = Math.max(1, Number(moqQty) || 1);
  const qty = Math.max(1, Number(orderQty) || 1);
  if (qty >= moq * 10) {
    return { unitPrice: +(base * 0.92).toFixed(2), tierLabel: 'Contract Tier (-8%)', discountPct: 8 };
  }
  if (qty >= moq * 3) {
    return { unitPrice: +(base * 0.96).toFixed(2), tierLabel: 'Volume Tier (-4%)', discountPct: 4 };
  }
  return { unitPrice: +base.toFixed(2), tierLabel: 'Standard Lot Rate', discountPct: 0 };
}

export function getHsnCodeForCategory(parentGroup = '', subcategory = '') {
  const hay = `${parentGroup} ${subcategory}`.toLowerCase();
  if (hay.includes('cotton') && hay.includes('yarn')) return '5205';
  if (hay.includes('polyester') || hay.includes('filament') || hay.includes('viscose')) return '5402';
  if (hay.includes('raw') || hay.includes('fibre')) return '5201';
  if (hay.includes('denim')) return '5209';
  if (hay.includes('knit') || hay.includes('jersey') || hay.includes('terry') || hay.includes('rib')) return '6006';
  if (hay.includes('linen')) return '5309';
  if (hay.includes('garment')) return '6109';
  return '5208';
}

export function sanitizeUserForClient(u) {
  if (!u || typeof u !== 'object') return null;
  const fullName = u.full_name || u.name || 'Enterprise User';
  return {
    id: u.id,
    email: u.email,
    full_name: fullName,
    name: fullName,
    mobile_number: u.mobile_number || '',
    role: u.role,
    organization_id: u.organization_id,
    email_verified: Boolean(u.email_verified ?? true),
    account_status: u.account_status || 'ACTIVE',
    sub_role: u.sub_role || '',
    company_name: u.company_name || '',
    gst_number: u.gst_number || '',
    city: u.city || '',
    state: u.state || '',
    verification_status: u.verification_status || 'Submitted',
    quality_score: Number(u.quality_score ?? 4.5),
    on_time_delivery_pct: Number(u.on_time_delivery_pct ?? 92),
    machinery_summary: u.machinery_summary || null,
    monthly_capacity: u.monthly_capacity || null,
    certifications: Array.isArray(u.certifications)
      ? u.certifications
      : ['ISO 9001:2015', 'OEKO-TEX Standard 100'],
    avatar: String(fullName)
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((part) => part[0].toUpperCase())
      .join(''),
  };
}

export function sanitizePublicSupplierProfile(u, org, { revealIdentity = false } = {}) {
  const city = org?.city || u.city || 'Surat';
  const state = org?.state || u.state || 'Gujarat';
  if (revealIdentity) {
    const fullName = u.full_name || 'Mill Representative';
    return {
      id: u.id,
      role: u.role,
      organization_id: u.organization_id,
      full_name: fullName,
      name: fullName,
      sub_role: u.sub_role || org?.org_type || 'Textile Manufacturing Unit',
      company_name: u.company_name || org?.org_name || 'Verified Textile Mill',
      gst_number: org?.gstin || u.gst_number || '',
      gst_verified: Boolean(org?.gstin || u.gst_number),
      city,
      state,
      verification_status: org?.verification_status || u.verification_status || 'Verified',
      quality_score: Number(org?.rating ?? u.quality_score ?? 4.8),
      on_time_delivery_pct: Number(org?.on_time_delivery_pct ?? u.on_time_delivery_pct ?? 94),
      machinery_summary: u.machinery_summary || null,
      monthly_capacity: u.monthly_capacity || null,
      certifications: Array.isArray(u.certifications)
        ? u.certifications
        : ['ISO 9001:2015', 'OEKO-TEX Standard 100'],
    };
  }
  const maskedHandle = tradeHandleForOrg(u.organization_id || org?.id, org?.primary_role || u.role || 'SELLER', city);
  return {
    id: u.id,
    role: u.role,
    organization_id: u.organization_id,
    full_name: 'Kapda Bazaar Verified Desk',
    name: maskedHandle,
    sub_role: u.sub_role || org?.org_type || 'Textile Manufacturing Unit',
    company_name: maskedHandle,
    trade_handle: maskedHandle,
    gst_verified: Boolean(org?.gstin || u.gst_number),
    identity_masked: true,
    city,
    state,
    verification_status: org?.verification_status || u.verification_status || 'Verified',
    quality_score: Number(org?.rating ?? u.quality_score ?? 4.8),
    on_time_delivery_pct: Number(org?.on_time_delivery_pct ?? u.on_time_delivery_pct ?? 94),
    machinery_summary: u.machinery_summary || null,
    monthly_capacity: u.monthly_capacity || null,
    certifications: Array.isArray(u.certifications)
      ? u.certifications
      : ['ISO 9001:2015', 'OEKO-TEX Standard 100'],
  };
}

export function sanitizeProductForActor(product, actorRole, actorOrgId, inventoryByProductId) {
  if (!product) return null;
  const copy = { ...product };
  const inv = inventoryByProductId?.get(copy.id) || null;
  const isOwner = Boolean(actorRole === 'SELLER' && actorOrgId && copy.seller_org_id === actorOrgId);
  const canSeeInventory = actorRole === 'ADMIN' || isOwner;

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

  if (actorRole !== 'ADMIN' && !isOwner) {
    copy.supplier_name = tradeHandleForOrg(copy.seller_org_id, 'SELLER', copy.manufacturing_location || '');
  }

  copy.stock_status =
    copy.stock_status ||
    (inv && Number(inv.available_stock_qty ?? 0) > 0 ? 'IN_STOCK' : 'PRODUCTION_ORDER');
  copy.listing_status =
    copy.listing_status || (copy.moderation_status === 'PUBLISHED' ? 'ACTIVE' : copy.moderation_status);
  return copy;
}

export function validateEmail(email) {
  return typeof email === 'string' && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim());
}

export function validateGstin(gstin) {
  return typeof gstin === 'string' && /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/i.test(gstin.trim());
}

export function validatePan(pan) {
  return typeof pan === 'string' && /^[A-Z]{5}[0-9]{4}[A-Z]$/i.test(pan.trim());
}

export function calculateLandedCost(unitPrice, quantity, shippingCost = 4500, gstPct = 5, opts = {}) {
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
  const gstMode = sameState ? 'CGST_SGST_5' : 'IGST_5';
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

export function checkOrderStagePermission(actorRole, newStage) {
  const role = String(actorRole || '').toUpperCase();
  if (!role) return { ok: false, status: 401, error: 'Authentication required.' };
  if (role === 'BUYER') {
    if (newStage === 'Completed') return { ok: true };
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
      error: `BUYER_FORBIDDEN: Buyers can only confirm delivery ('Completed').`,
    };
  }
  if (role === 'SELLER' || role === 'ADMIN') {
    return { ok: true };
  }
  return { ok: false, status: 403, error: `Role ${role} cannot update order production stage.` };
}

export function evaluateSupplierMatching(reqSpec = {}, products = [], organizations = []) {
  const orgById = new Map(organizations.map((o) => [o.id, o]));
  const materialFilter = String(reqSpec.material || reqSpec.category || '').trim().toLowerCase();
  const compTokens = String(reqSpec.composition || '')
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);
  const reqGsm = reqSpec.gsm ? Number(reqSpec.gsm) : null;
  const gsmTol = Number(reqSpec.gsm_tolerance ?? 25);
  const finishFilter = String(reqSpec.finish || '').trim().toLowerCase();
  const reqQty = Number(reqSpec.quantity || 1);
  const maxPrice = Number(reqSpec.max_price || reqSpec.target_price || 0);
  const reqDays = Number(reqSpec.required_delivery_days || 15);
  const requireVerified = Boolean(reqSpec.require_verified ?? true);

  let eligible = [];
  let eliminated = 0;

  for (const prod of products) {
    if (prod.moderation_status !== 'PUBLISHED') continue;
    const org = orgById.get(prod.seller_org_id) || {};
    if (requireVerified && org.verification_status !== 'Verified') {
      eliminated++;
      continue;
    }
    if (materialFilter && materialFilter !== 'all') {
      const hay = `${prod.parent_group || ''} ${prod.subcategory || ''} ${prod.product_name || ''}`.toLowerCase();
      if (!hay.includes(materialFilter)) {
        eliminated++;
        continue;
      }
    }
    if (compTokens.length > 0) {
      const comp = String(prod.composition || '').toLowerCase();
      if (!compTokens.every((t) => comp.includes(t))) {
        eliminated++;
        continue;
      }
    }
    if (reqGsm && prod.gsm && Math.abs(Number(prod.gsm) - reqGsm) > gsmTol) {
      eliminated++;
      continue;
    }
    if (finishFilter && !String(prod.finish || '').toLowerCase().includes(finishFilter)) {
      eliminated++;
      continue;
    }
    if (Number(prod.moq_qty || 0) > reqQty * 2.5) {
      eliminated++;
      continue;
    }
    if (maxPrice > 0 && Number(prod.price_per_unit || 0) > maxPrice * 1.15) {
      eliminated++;
      continue;
    }

    const price = Number(prod.price_per_unit || 0);
    const priceScore = maxPrice > 0 ? Math.max(40, Math.min(100, 100 - ((price - maxPrice) / maxPrice) * 100)) : 85;
    const leadDiff = Math.max(0, Number(prod.lead_time_days || 10) - reqDays);
    const speedScore = Math.max(45, 100 - leadDiff * 6);
    const qaScore = Number(org.quality_pass_pct ?? 95);
    const otdScore = Number(org.on_time_delivery_pct ?? 94);
    const specMatch = reqGsm && prod.gsm ? Math.max(60, 100 - Math.abs(Number(prod.gsm) - reqGsm) * 1.5) : 92;
    const moqFit = Number(prod.moq_qty || 0) <= reqQty ? 100 : 72;

    const combined =
      Math.round(
        (specMatch * 0.25 + priceScore * 0.22 + qaScore * 0.2 + otdScore * 0.15 + speedScore * 0.1 + moqFit * 0.08) *
          10
      ) / 10;

    eligible.push({
      product_id: prod.id,
      product_code: prod.product_code,
      product_name: prod.product_name,
      seller_org_id: prod.seller_org_id,
      supplier_name: tradeHandleForOrg(prod.seller_org_id, 'SELLER', org.city || prod.manufacturing_location || ''),
      price_per_unit: price,
      moq_qty: Number(prod.moq_qty || 1),
      moq_unit: prod.moq_unit,
      lead_time_days: Number(prod.lead_time_days || 10),
      manufacturing_location: prod.manufacturing_location,
      combined_rank_score: combined,
      explanation: {
        technical_spec_fit: Math.round(specMatch),
        commercial_price_competitiveness: Math.round(priceScore),
        quality_assurance_score: Math.round(qaScore),
        on_time_delivery_score: Math.round(otdScore),
        lead_time_responsiveness: Math.round(speedScore),
        moq_compatibility: Math.round(moqFit),
      },
    });
  }

  eligible.sort((a, b) => b.combined_rank_score - a.combined_rank_score);

  return {
    eligible_count: eligible.length,
    eliminated_count: eliminated,
    recommendations: eligible,
  };
}

export function forecastDemand(category = 'Knitted Fabric') {
  const baseMap = {
    'Knitted Fabric': 142000,
    'Woven Fabric': 128000,
    'Combed Cotton Yarn': 165000,
    Denim: 94000,
    'Technical Textiles': 68000,
  };
  const base = baseMap[category] || 110000;
  const months = ['Month +1', 'Month +2', 'Month +3', 'Month +4', 'Month +5', 'Month +6'];
  const factors = [1.0, 1.04, 1.09, 1.13, 1.08, 1.16];
  const series = months.map((m, idx) => ({
    month: m,
    projected_demand_kg: Math.round(base * factors[idx]),
    confidence_pct: 92 - idx * 2,
  }));
  return {
    category,
    trend: 'UPWARD',
    cagr_projected_pct: 12.4,
    series,
  };
}

export function predictDeadstockRisk(availableQty, monthlyCapacity, ageDays) {
  const cap = Math.max(1, Number(monthlyCapacity) || 1000);
  const avail = Math.max(0, Number(availableQty) || 0);
  const age = Math.max(0, Number(ageDays) || 0);
  const ratio = avail / cap;
  const rawScore = Math.min(99, Math.round(age * 0.48 + ratio * 120));
  const band = rawScore >= 70 ? 'HIGH' : rawScore >= 40 ? 'MEDIUM' : 'LOW';
  return {
    deadstock_probability_pct: rawScore,
    risk_band: band,
    batch_age_days: age,
    months_of_supply: Math.round(ratio * 10) / 10,
    recommendation:
      band === 'HIGH'
        ? 'Trigger targeted Buyer discount offer or sample bundle campaign immediately.'
        : band === 'MEDIUM'
          ? 'Include lot in AI Sourcing priority recommendations.'
          : 'Healthy mill turnover velocity.',
  };
}
