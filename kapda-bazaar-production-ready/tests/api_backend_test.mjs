import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  calculateLandedCost,
  checkOrderStagePermission,
  evaluateSupplierMatching,
  forecastDemand,
  predictDeadstockRisk,
  sanitizeProductForActor,
} from '../server/domain.mjs';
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
    assert.equal('address' in org, false);
    assert.equal('street_address' in org, false);
  }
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
});
