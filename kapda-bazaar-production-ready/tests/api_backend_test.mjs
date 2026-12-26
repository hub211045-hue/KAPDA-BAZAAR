import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  calculateLandedCost,
  checkOrderStagePermission,
  containsOffPlatformContact,
  evaluateSupplierMatching,
  forecastDemand,
  predictDeadstockRisk,
  sanitizeProductForActor,
  tradeHandleForOrg,
} from '../server/domain.mjs';
import { executeAuthenticatedMutation } from '../server/backend-service.mjs';
import { createApiRouter } from '../server/router.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

function extractCookieHeader(response) {
  const setCookies = response.headers.getSetCookie
    ? response.headers.getSetCookie()
    : [];
  const pairs = [];
  for (const raw of setCookies) {
    const first = raw.split(';')[0]?.trim();
    if (first && !first.endsWith('=')) pairs.push(first);
  }
  return pairs.join('; ');
}

async function callApi(handleApi, method, pathStr, body = undefined, cookie = '') {
  const headers = { 'Content-Type': 'application/json' };
  if (cookie) headers.Cookie = cookie;
  const req = new Request(`https://kapda-bazaar-six.vercel.app/api${pathStr}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const res = await handleApi(req);
  const data = await res.json();
  return { status: res.status, headers: res.headers, data, cookie: extractCookieHeader(res) };
}

test('frontend/index.html and index.html are identical and contain no hardcoded credentials or dummy seeds', () => {
  const fHtml = fs.readFileSync(path.join(rootDir, 'frontend', 'index.html'), 'utf8');
  const rHtml = fs.readFileSync(path.join(rootDir, 'index.html'), 'utf8');
  assert.equal(fHtml, rHtml);
  for (const pat of [
    /localStorage\./,
    /Kapda@2026/,
    /Buyer@2026/,
    /Enterprise@2026/,
    /EXPANDED_INVENTORY_DATA/,
    /EXPANDED_PRODUCTS_DATA/,
    /Vikramaditya/,
    /reviewLedger/,
  ]) {
    assert.equal(pat.test(fHtml), false, `Found forbidden pattern ${pat} in frontend/index.html`);
    assert.equal(pat.test(rHtml), false, `Found forbidden pattern ${pat} in index.html`);
  }
});

test('domain RBAC and inventory sanitization rules hold', () => {
  const buyerDispatch = checkOrderStagePermission('BUYER', 'Dispatched');
  assert.equal(buyerDispatch.ok, false);
  assert.equal(buyerDispatch.status, 403);

  const buyerConfirm = checkOrderStagePermission('BUYER', 'Completed');
  assert.equal(buyerConfirm.ok, true);

  const sellerProd = checkOrderStagePermission('SELLER', 'Production In Progress');
  assert.equal(sellerProd.ok, true);

  const invMap = new Map([
    [
      'prod-01',
      {
        product_id: 'prod-01',
        seller_org_id: 'org-seller-1',
        available_stock_qty: 12000,
        reserved_stock_qty: 1500,
        monthly_production_capacity: 50000,
      },
    ],
  ]);
  const baseProd = {
    id: 'prod-01',
    seller_org_id: 'org-seller-1',
    moderation_status: 'PUBLISHED',
    price_per_unit: 240,
  };

  const buyerView = sanitizeProductForActor(baseProd, 'BUYER', 'org-buyer-1', invMap);
  assert.equal('available_qty' in buyerView, false);
  assert.equal('available_stock_qty' in buyerView, false);
  assert.equal('reserved_qty' in buyerView, false);

  const sellerView = sanitizeProductForActor(baseProd, 'SELLER', 'org-seller-1', invMap);
  assert.equal(sellerView.available_qty, 12000);
  assert.equal(sellerView.reserved_qty, 1500);

  const lc = calculateLandedCost(200, 1000, 4500, 5);
  assert.equal(lc.materialCost, 200000);
  assert.equal(lc.gstAmount, 10000);
  assert.equal(lc.grandTotal, 214500);

  const fc = forecastDemand('Knitted Fabric');
  assert.equal(fc.series.length, 6);
  assert.equal(predictDeadstockRisk(4200, 25000, 148).risk_band, 'HIGH');
  const matchEmpty = evaluateSupplierMatching({}, [], []);
  assert.equal(matchEmpty.eligible_count, 0);
});

const handleApi = createApiRouter();

test('live API health and unauthenticated bootstrap enforce database connectivity and privacy', async () => {
  const health = await callApi(handleApi, 'GET', '/health');
  assert.equal(health.status, 200);
  assert.equal(health.data.ok, true);
  assert.ok(health.data.categories_seeded >= 125);
  assert.ok(health.data.products_seeded >= 80);

  const boot = await callApi(handleApi, 'GET', '/bootstrap');
  assert.equal(boot.status, 200);
  assert.equal(boot.data.user, null);
  assert.ok(boot.data.db.products.length >= 80);
  assert.deepEqual(boot.data.db.inventory, []);
  assert.deepEqual(boot.data.db.rfqs, []);
  assert.deepEqual(boot.data.db.orders, []);
  assert.deepEqual(boot.data.db.audit_logs, []);

  for (const prod of boot.data.db.products) {
    assert.equal('available_qty' in prod, false);
    assert.equal('available_stock_qty' in prod, false);
  }
  for (const usr of boot.data.db.users) {
    assert.equal('email' in usr, false);
    assert.equal('mobile_number' in usr, false);
  }
  assert.ok(boot.data.db.organizations.length > 0);
  for (const org of boot.data.db.organizations) {
    assert.equal(org.primary_role, 'SELLER');
    assert.equal('pan' in org, false);
    assert.equal('gstin' in org, false);
    assert.equal('website' in org, false);
    assert.equal('address' in org, false);
    assert.equal('street_address' in org, false);
    assert.equal(org.identity_masked, true);
    assert.ok(org.org_name.startsWith('Verified Mill #KB-M'));
  }
  const maskedProd = boot.data.db.products[0];
  assert.ok(String(maskedProd.supplier_name || '').startsWith('Verified Mill #KB-M'));
});

test('live Auth, RBAC, AI endpoints, and cross-session Postgres persistence work end-to-end', async () => {
  const badLogin = await callApi(handleApi, 'POST', '/auth/login', {
    email: 'buyer@kapdabazaar.com',
    password: 'WrongPassword123!',
  });
  assert.equal(badLogin.status, 401);

  const buyerLogin = await callApi(handleApi, 'POST', '/auth/login', {
    email: 'buyer@kapdabazaar.com',
    password: 'Kapda@2026',
  });
  assert.equal(buyerLogin.status, 200);
  assert.equal(buyerLogin.data.user.role, 'BUYER');
  assert.ok(buyerLogin.cookie.includes('kb_access_token='));

  const buyerBoot = await callApi(handleApi, 'GET', '/bootstrap', undefined, buyerLogin.cookie);
  assert.equal(buyerBoot.status, 200);
  assert.equal(buyerBoot.data.user.role, 'BUYER');
  assert.deepEqual(buyerBoot.data.db.inventory, []);
  assert.deepEqual(buyerBoot.data.db.audit_logs, []);
  for (const sellerOrg of buyerBoot.data.db.organizations.filter((o) => o.primary_role === 'SELLER')) {
    assert.equal('gstin' in sellerOrg, false);
    assert.equal(sellerOrg.identity_masked, true);
  }

  // Live Anti-Circumvention Contact Firewall on /api/messages
  for (const forbiddenBody of [
    'Call me on +91 9876543210 for direct rate',
    'Email me at buyer@example.com for quote',
    'Ping on WhatsApp for offline deal',
    'Check our site https://mytextilemill.com/rates',
    'My GSTIN is 27AAACZ1234F1Z2 look it up',
  ]) {
    const blk = await callApi(
      handleApi,
      'POST',
      '/messages',
      { recipient_org_id: 'org-seller-1', subject: 'Spec Check', body: forbiddenBody },
      buyerLogin.cookie,
    );
    assert.equal(blk.status, 400);
    assert.equal(blk.data.error_code, 'OFF_PLATFORM_CONTACT_BLOCKED');
  }

  // Buyer RBAC checks
  const buyerCreateProd = await callApi(
    handleApi,
    'POST',
    '/products',
    { product_name: 'Illegal Buyer Lot' },
    buyerLogin.cookie,
  );
  assert.equal(buyerCreateProd.status, 403);

  const buyerAdminVerify = await callApi(
    handleApi,
    'POST',
    '/admin/verifications/org-seller-3',
    { decision: 'Verified' },
    buyerLogin.cookie,
  );
  assert.equal(buyerAdminVerify.status, 403);

  const buyerDispatch = await callApi(
    handleApi,
    'PATCH',
    '/orders/ord-01/stage',
    { order_stage: 'Dispatched' },
    buyerLogin.cookie,
  );
  assert.equal(buyerDispatch.status, 403);

  // Security check: ADMIN self-registration blocked
  const adminReg = await callApi(handleApi, 'POST', '/auth/register', {
    role: 'ADMIN',
    email: 'hacker@example.com',
    password: 'Password@123',
    full_name: 'Hacker',
    company_name: 'Fake Corp',
    gstin: '27AAACZ1234F1Z2',
    city: 'Mumbai',
    state: 'Maharashtra',
  });
  assert.equal(adminReg.status, 403);

  // Cross-role login checks (Seller, Admin, Logistics, Inspector)
  const sellerLogin = await callApi(handleApi, 'POST', '/auth/login', {
    email: 'seller@kapdabazaar.com',
    password: 'Kapda@2026',
  });
  assert.equal(sellerLogin.status, 200);
  assert.equal(sellerLogin.data.user.role, 'SELLER');

  const sellerBoot = await callApi(handleApi, 'GET', '/bootstrap', undefined, sellerLogin.cookie);
  assert.equal(sellerBoot.status, 200);
  assert.ok(sellerBoot.data.db.inventory.length > 0);
  const sellerOwnedProd = sellerBoot.data.db.products.find(
    (p) => p.seller_org_id === sellerLogin.data.user.organization_id,
  );
  assert.ok(typeof sellerOwnedProd?.available_qty === 'number');

  for (const [email, expectedRole] of [
    ['admin@kapdabazaar.com', 'ADMIN'],
    ['logistics@kapdabazaar.com', 'LOGISTICS'],
    ['inspector@kapdabazaar.com', 'INSPECTOR'],
  ]) {
    const res = await callApi(handleApi, 'POST', '/auth/login', {
      email,
      password: 'Kapda@2026',
    });
    assert.equal(res.status, 200);
    assert.equal(res.data.user.role, expectedRole);
  }

  // AI & public endpoints
  const aiMatch = await callApi(handleApi, 'POST', '/ai/match', {
    material: 'Knitted Fabric',
    composition: '100% Cotton',
    gsm: 180,
    gsm_tolerance: 20,
    quantity: 1000,
    max_price: 300,
  });
  assert.equal(aiMatch.status, 200);
  assert.ok(aiMatch.data.eligible_count >= 1);
  assert.equal(Object.keys(aiMatch.data.recommendations[0].explanation).length, 6);

  const fcRes = await callApi(handleApi, 'GET', '/forecast?category=Knitted%20Fabric');
  assert.equal(fcRes.status, 200);
  assert.equal(fcRes.data.forecast.series.length, 6);

  const logoutRes = await callApi(handleApi, 'POST', '/auth/logout', {});
  assert.equal(logoutRes.status, 200);
  assert.ok(logoutRes.headers.getSetCookie().some((c) => c.includes('Max-Age=0')));

  // Recovery reset validation
  const badResetNoToken = await callApi(handleApi, 'POST', '/auth/reset-password', {
    new_password: 'NewPassword123!',
  });
  assert.equal(badResetNoToken.status, 400);

  const badResetShort = await callApi(handleApi, 'POST', '/auth/reset-password', {
    access_token: 'dummy.jwt.token',
    new_password: 'short',
  });
  assert.equal(badResetShort.status, 400);

  // Unauthenticated / wrong current password check
  const unauthPw = await callApi(handleApi, 'PATCH', '/auth/password', {
    current_password: 'WrongPassword1!',
    new_password: 'NewPassword123!',
  });
  assert.equal(unauthPw.status, 401);

  const wrongCurrPw = await callApi(
    handleApi,
    'PATCH',
    '/auth/password',
    { current_password: 'WrongCurrentPassword!', new_password: 'NewPassword123!' },
    buyerLogin.cookie,
  );
  assert.equal(wrongCurrPw.status, 401);
});

test('new AI Copilot, NL Parser, Image Analysis, Spec Extractor, and Negotiation endpoints respond cleanly', async () => {
  const statusRes = await callApi(handleApi, 'GET', '/ai/status');
  assert.equal(statusRes.status, 200);
  assert.equal(statusRes.data.ok, true);
  assert.equal(typeof statusRes.data.configured, 'boolean');
  assert.ok(statusRes.data.provider);

  const emptyCopilot = await callApi(handleApi, 'POST', '/ai/copilot', { prompt: '   ' });
  assert.equal(emptyCopilot.status, 400);

  const copilotRes = await callApi(handleApi, 'POST', '/ai/copilot', {
    prompt: 'Compare the top cotton jersey supplier with the other one',
    query_spec: { material: 'Knitted Fabric', composition: '100% Cotton', gsm: 180, quantity: 1000 },
  });
  assert.equal(copilotRes.status, 200);
  assert.equal(copilotRes.data.ok, true);
  assert.ok(['live_llm', 'deterministic_fallback'].includes(copilotRes.data.mode));

  const emptyParse = await callApi(handleApi, 'POST', '/ai/parse-requirement', { text: '' });
  assert.equal(emptyParse.status, 400);

  const parseRes = await callApi(handleApi, 'POST', '/ai/parse-requirement', {
    text: '180 GSM combed cotton single jersey 1500 kg under 250',
    baseline: { category: 'Single Jersey Knit', gsm: 180, quantity: 1500, max_price: 250 },
  });
  assert.equal(parseRes.status, 200);
  assert.equal(parseRes.data.ok, true);
  assert.ok(parseRes.data.parsed);

  const imgRes = await callApi(handleApi, 'POST', '/ai/analyze-image', {
    filename: 'indigo-denim-swatch.jpg',
    preset_hint: '3x1 Rope-Dyed Indigo Twill Denim Swatch',
    pixel_stats: { avgR: 42, avgG: 56, avgB: 96 },
  });
  assert.equal(imgRes.status, 200);
  assert.equal(imgRes.data.ok, true);
  assert.ok(imgRes.data.analysis);
  assert.equal(imgRes.data.analysis.detected_category, 'Denim');
  assert.ok(imgRes.data.analysis.suggested_sourcing_category);
  assert.ok(imgRes.data.analysis.surface_notes);

  const emptyExtract = await callApi(handleApi, 'POST', '/ai/extract-spec', { document_text: '' });
  assert.equal(emptyExtract.status, 400);

  const extractRes = await callApi(handleApi, 'POST', '/ai/extract-spec', {
    filename: 'bom.txt',
    document_text: '180 GSM 100% Combed Cotton Single Jersey Knit, 60 inch width, 2000 kg, budget ₹240/kg',
  });
  assert.equal(extractRes.status, 200);
  assert.equal(extractRes.data.ok, true);
  assert.equal(extractRes.data.extracted.gsm, 180);
  assert.equal(extractRes.data.extracted.width_inches, 60);
  assert.equal(extractRes.data.extracted.quantity, 2000);
  assert.equal(extractRes.data.extracted.target_price, 240);

  const negEn = await callApi(handleApi, 'POST', '/ai/negotiate', {
    tone: 'professional',
    quote: { quote_number: 'QT-101', seller_company: 'Test Mills', offered_price: 250, lead_time_days: 12 },
    rfq: { rfq_number: 'RFQ-202', quantity: 1000, unit: 'kg', target_price: 235, required_days: 10 },
    landed_cost: { effectivePerUnit: 267 },
  });
  assert.equal(negEn.status, 200);
  assert.equal(negEn.data.ok, true);
  assert.ok(negEn.data.draft.includes('QT-101') || negEn.data.draft.includes('235'));

  const negHi = await callApi(handleApi, 'POST', '/ai/negotiate', {
    tone: 'hinglish',
    quote: { quote_number: 'QT-101', seller_company: 'Test Mills', offered_price: 250, lead_time_days: 12 },
    rfq: { rfq_number: 'RFQ-202', quantity: 1000, unit: 'kg', target_price: 235, required_days: 10 },
    landed_cost: { effectivePerUnit: 267 },
  });
  assert.equal(negHi.status, 200);
  assert.equal(negHi.data.ok, true);
  assert.ok(negHi.data.draft.length > 40);

  const payCfg = await callApi(handleApi, 'GET', '/payments/config');
  assert.equal(payCfg.status, 200);
  assert.equal(payCfg.data.payment_model, '100% Advance Escrow');
});

test('100% advance escrow, contact shield, auto-shipment dispatch, tracking & verified review E2E lifecycle', async () => {
  assert.equal(containsOffPlatformContact('Need 180 GSM order ORD-2026-9001 by Friday').blocked, false);
  assert.equal(containsOffPlatformContact('Message me on WhatsApp 9876543210').blocked, true);
  assert.ok(tradeHandleForOrg('org-seller-1', 'SELLER', 'Surat').startsWith('Verified Mill #KB-M01'));

  const tables = {
    organizations: [
      { id: 'org-buyer-1', org_name: 'Buyer Co', primary_role: 'BUYER', city: 'Mumbai', state: 'Maharashtra', rating: 4.7 },
      { id: 'org-seller-1', org_name: 'Secret Mill Ltd', primary_role: 'SELLER', city: 'Surat', state: 'Gujarat', rating: 4.8 },
    ],
    products: [
      {
        id: 'prod-01',
        product_code: 'KB-01',
        product_name: '180 GSM Single Jersey',
        seller_org_id: 'org-seller-1',
        supplier_name: 'Secret Mill Ltd',
        price_per_unit: 240,
        moq_qty: 500,
        moq_unit: 'kg',
      },
    ],
    orders: [],
    batches: [],
    lots: [],
    inspections: [],
    shipments: [],
    order_reviews: [],
    messages: [],
  };

  const repo = {
    async loadRawSnapshot() {
      return tables;
    },
    async getById(table, id) {
      return (tables[table] || []).find((x) => x.id === id) || null;
    },
    async insertRow(table, row) {
      if (!tables[table]) tables[table] = [];
      tables[table].push(row);
      return row;
    },
    async updateRow(table, id, patch) {
      const idx = (tables[table] || []).findIndex((x) => x.id === id);
      if (idx < 0) return null;
      tables[table][idx] = { ...tables[table][idx], ...patch };
      return tables[table][idx];
    },
  };

  const buyer = { id: 'u-b1', role: 'BUYER', organization_id: 'org-buyer-1', city: 'Mumbai', state: 'Maharashtra', full_name: 'Buyer Officer' };
  const seller = { id: 'u-s1', role: 'SELLER', organization_id: 'org-seller-1', city: 'Surat', state: 'Gujarat', full_name: 'Seller Officer' };
  const admin = { id: 'u-a1', role: 'ADMIN', organization_id: 'org-admin-1', full_name: 'Admin Gov' };
  const logistics = { id: 'u-l1', role: 'LOGISTICS', organization_id: 'org-logistics-1', full_name: 'Logistics Desk' };
  const noop = async () => {};

  // 1. Place Order -> 100% Advance Pending + IGST (Maharashtra vs Gujarat)
  const ordRes = await executeAuthenticatedMutation({
    repo, actor: buyer, method: 'POST', path: '/orders',
    body: { product_id: 'prod-01', quantity: 1000, delivery_address: 'MIDC, Mumbai, Maharashtra' },
    writeAudit: noop, notifyOrg: noop,
  });
  assert.equal(ordRes.status, 201);
  const ord = ordRes.body.order;
  assert.equal(ord.payment_status, 'PENDING_ADVANCE');
  assert.equal(ord.order_stage, 'Awaiting 100% Advance Payment');
  assert.equal(ord.gst_mode, 'IGST_5');

  // 2. Seller blocked before Escrow settles
  const lockedProd = await executeAuthenticatedMutation({
    repo, actor: seller, method: 'PATCH', path: `/orders/${ord.id}/stage`,
    body: { order_stage: 'Production Started' }, writeAudit: noop, notifyOrg: noop,
  });
  assert.equal(lockedProd.status, 403);
  assert.equal(lockedProd.body.error_code, 'ESCROW_PAYMENT_REQUIRED');

  // 3. Buyer submits UTR + Admin verifies Escrow
  const utrRes = await executeAuthenticatedMutation({
    repo, actor: buyer, method: 'POST', path: `/orders/${ord.id}/pay-advance`,
    body: { mode: 'utr_transfer', payment_channel: 'RTGS', payment_reference: 'HDFC526198204112' },
    writeAudit: noop, notifyOrg: noop,
  });
  assert.equal(utrRes.status, 200);
  assert.equal(utrRes.body.order.payment_status, 'UTR_SUBMITTED');

  const verRes = await executeAuthenticatedMutation({
    repo, actor: admin, method: 'POST', path: `/admin/orders/${ord.id}/verify-escrow`,
    body: {}, writeAudit: noop, notifyOrg: noop,
  });
  assert.equal(verRes.status, 200);
  assert.equal(verRes.body.order.payment_status, 'ESCROW_HELD');
  assert.equal(verRes.body.order.order_stage, 'Production Pending');

  // 4. Seller starts production -> auto-creates Batch, Lot & 4-Point Inspection
  const prodRes = await executeAuthenticatedMutation({
    repo, actor: seller, method: 'PATCH', path: `/orders/${ord.id}/stage`,
    body: { order_stage: 'Production Started' }, writeAudit: noop, notifyOrg: noop,
  });
  assert.equal(prodRes.status, 200);
  assert.equal(tables.batches.length, 1);
  assert.equal(tables.lots.length, 1);
  assert.equal(tables.inspections.length, 1);

  // 5. Seller dispatch auto-creates Shipment (requires E-Way Bill >= 50k)
  const noEway = await executeAuthenticatedMutation({
    repo, actor: seller, method: 'POST', path: `/orders/${ord.id}/dispatch`,
    body: { lr_number: 'LR-9001', vehicle_number: 'GJ05AB1234' }, writeAudit: noop, notifyOrg: noop,
  });
  assert.equal(noEway.status, 400);

  const dispRes = await executeAuthenticatedMutation({
    repo, actor: seller, method: 'POST', path: `/orders/${ord.id}/dispatch`,
    body: { lr_number: 'LR-9001', vehicle_number: 'GJ05AB1234', eway_bill_number: '141009887766', estimated_days: 3 },
    writeAudit: noop, notifyOrg: noop,
  });
  assert.equal(dispRes.status, 201);
  assert.equal(tables.shipments.length, 1);
  const shpId = dispRes.body.shipment.id;

  // 6. Logistics custom city checkpoint & Buyer Track Order lookup
  const hubRes = await executeAuthenticatedMutation({
    repo, actor: logistics, method: 'PATCH', path: `/shipments/${shpId}/status`,
    body: { status: 'IN_TRANSIT', checkpoint: 'Vapi Checkpost', note: 'Crossed Gujarat corridor on schedule' },
    writeAudit: noop, notifyOrg: noop,
  });
  assert.equal(hubRes.status, 200);
  assert.ok(hubRes.body.shipment.current_location.includes('Vapi Checkpost'));

  const trkRes = await executeAuthenticatedMutation({
    repo, actor: buyer, method: 'GET', path: `/orders/track?q=${ord.order_number}`,
    body: {}, writeAudit: noop, notifyOrg: noop,
  });
  assert.equal(trkRes.status, 200);
  assert.equal(trkRes.body.shipment.lr_number, 'LR-9001');
  assert.ok(trkRes.body.shipment.events.some((e) => e.checkpoint === 'Vapi Checkpost'));

  // 7. Logistics marks DELIVERED, Buyer confirms Completed, submits Verified Review, Admin releases Escrow
  await executeAuthenticatedMutation({
    repo, actor: logistics, method: 'PATCH', path: `/shipments/${shpId}/status`,
    body: { status: 'DELIVERED', checkpoint: 'Mumbai Warehouse', pod_reference: 'POD-MUM-77' },
    writeAudit: noop, notifyOrg: noop,
  });
  await executeAuthenticatedMutation({
    repo, actor: buyer, method: 'PATCH', path: `/orders/${ord.id}/stage`,
    body: { order_stage: 'Completed' }, writeAudit: noop, notifyOrg: noop,
  });

  const revRes = await executeAuthenticatedMutation({
    repo, actor: buyer, method: 'POST', path: `/orders/${ord.id}/review`,
    body: { quality_rating: 5, delivery_rating: 5, spec_accuracy_rating: 4, comment: 'Consistent GSM and zero Delta-E shade variation across rolls.' },
    writeAudit: noop, notifyOrg: noop,
  });
  assert.equal(revRes.status, 201);
  assert.equal(tables.order_reviews.length, 1);

  const relRes = await executeAuthenticatedMutation({
    repo, actor: admin, method: 'POST', path: `/admin/orders/${ord.id}/release-escrow`,
    body: {}, writeAudit: noop, notifyOrg: noop,
  });
  assert.equal(relRes.status, 200);
  assert.equal(relRes.body.order.payment_status, 'ESCROW_RELEASED');
});
