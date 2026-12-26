import crypto from 'node:crypto';
import {
  ALLOWED_PUBLIC_ROLES,
  calculateLandedCost,
  checkOrderStagePermission,
  computeTieredUnitPrice,
  containsOffPlatformContact,
  evaluateSupplierMatching,
  forecastDemand,
  getHsnCodeForCategory,
  predictDeadstockRisk,
  redactOffPlatformContact,
  sanitizeProductForActor,
  sanitizePublicSupplierProfile,
  sanitizeUserForClient,
  tradeHandleForOrg,
  validateEmail,
  validateGstin,
} from './domain.mjs';
import {
  createPublicSupabaseClient,
  createUserSupabaseClient,
  createAdminSupabaseClient,
  invokeSupabaseEdgeFunction,
} from './supabase-client.mjs';
import {
  getAiStatus,
  generateCopilotReply,
  parseNaturalLanguageRequirementWithAi,
  analyzeTextileImageWithAi,
  extractSpecDocumentWithAi,
  draftNegotiationWithAi,
} from './ai-provider.mjs';

function pickImageIdForProduct(parentGroup = '', subcategory = '') {
  const hay = `${parentGroup} ${subcategory}`.toLowerCase();
  if (hay.includes('denim')) return 'denim-indigo-002';
  if (hay.includes('polyester') && hay.includes('yarn')) return 'polyester-yarn-003';
  if (hay.includes('yarn')) return 'cotton-yarn-003';
  if (hay.includes('raw') || hay.includes('fibre') || hay.includes('cotton bale')) return 'raw-cotton-001';
  if (hay.includes('poplin') || hay.includes('shirting')) return 'woven-poplin-001';
  if (hay.includes('linen')) return 'woven-linen-006';
  if (hay.includes('twill') || hay.includes('chino')) return 'woven-twill-002';
  if (hay.includes('print')) return 'printed-digital-004';
  if (hay.includes('greige') || hay.includes('grey')) return 'greige-cotton-001';
  if (hay.includes('technical') || hay.includes('aramid')) return 'tech-aramid-010';
  if (hay.includes('terry') || hay.includes('fleece')) return 'knitted-terry-004';
  return 'knitted-jersey-001';
}

function uid(prefix) {
  return `${prefix}-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
}

function nowStamp() {
  return new Date().toISOString().slice(0, 16).replace('T', ' ');
}

function buildPublicProfileList(users, orgsById, revealIdentity = false) {
  return users
    .filter((u) => u && u.role === 'SELLER' && u.account_status !== 'SUSPENDED')
    .map((u) => sanitizePublicSupplierProfile(u, orgsById.get(u.organization_id), { revealIdentity }));
}

function maskOrgForCounterparty(o, { revealIdentity = false } = {}) {
  const copy = {
    id: o.id,
    org_name: revealIdentity ? o.org_name : tradeHandleForOrg(o.id, o.primary_role, o.city),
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

function maskCityOnlyAddress(rawAddr = '') {
  const parts = String(rawAddr || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  if (parts.length >= 2) {
    return `${parts[parts.length - 2]}, ${parts[parts.length - 1]} (Escrow Protected Hub)`;
  }
  return parts[0] ? `${parts[0]} (Escrow Protected Hub)` : 'Buyer Hub (Escrow Protected)';
}

function checkCleanTextFields(fields = []) {
  for (const [label, val] of fields) {
    const check = containsOffPlatformContact(val);
    if (check.blocked) {
      return {
        ok: false,
        status: 400,
        body: {
          ok: false,
          error_code: 'OFF_PLATFORM_CONTACT_BLOCKED',
          error: `${label}: ${check.reason}`,
        },
      };
    }
  }
  return { ok: true };
}

function scopeDatasetForActor(raw, actor) {
  const orgs = raw.organizations || [];
  const orgsById = new Map(orgs.map((o) => [o.id, o]));
  const invList = raw.inventory || [];
  const invByProduct = new Map(invList.map((i) => [i.product_id, i]));
  const actorRole = actor?.role || null;
  const actorOrg = actor?.organization_id || null;
  const isAdmin = actorRole === 'ADMIN';

  const products = (raw.products || [])
    .filter((p) => {
      if (!p) return false;
      if (isAdmin) return true;
      if (actorRole === 'SELLER' && actorOrg && p.seller_org_id === actorOrg) return true;
      return p.moderation_status === 'PUBLISHED';
    })
    .map((p) => sanitizeProductForActor(p, actorRole, actorOrg, invByProduct));

  const publicReviews = (raw.order_reviews || []).map((rv) => ({
    id: rv.id,
    order_id: rv.order_id,
    product_id: rv.product_id,
    buyer_org_id: rv.buyer_org_id,
    seller_org_id: rv.seller_org_id,
    rating: Number(rv.rating || 5),
    quality_rating: Number(rv.quality_rating || rv.rating || 5),
    delivery_rating: Number(rv.delivery_rating || rv.rating || 5),
    spec_accuracy_rating: Number(rv.spec_accuracy_rating || rv.rating || 5),
    comment: isAdmin ? rv.comment : redactOffPlatformContact(rv.comment),
    verified_purchase: Boolean(rv.verified_purchase ?? true),
    reviewer_handle: tradeHandleForOrg(rv.buyer_org_id, 'BUYER', orgsById.get(rv.buyer_org_id)?.city || ''),
    created_at: rv.created_at,
  }));

  if (!actor) {
    const publicOrgs = orgs
      .filter((o) => o && o.primary_role === 'SELLER')
      .map((o) => maskOrgForCounterparty(o, { revealIdentity: false }));
    return {
      organizations: publicOrgs,
      users: buildPublicProfileList(raw.users || [], orgsById, false),
      business_verification: [],
      manufacturing_capabilities: raw.manufacturing_capabilities || [],
      product_categories: raw.product_categories || [],
      products,
      order_reviews: publicReviews,
      inventory: [],
      rfqs: [],
      quotations: [],
      samples: [],
      orders: [],
      shipments: [],
      batches: [],
      lots: [],
      inspections: [],
      business_documents: (raw.business_documents || []).filter(
        (d) => d.visibility_scope === 'PUBLIC_VERIFIED'
      ),
      messages: [],
      notifications: [],
      audit_logs: [],
      sourcing_list: [],
      compare_materials_list: [],
      contact_inquiries: [],
    };
  }

  const inventory = isAdmin
    ? invList
    : actorRole === 'SELLER'
      ? invList.filter((i) => i.seller_org_id === actorOrg)
      : [];

  const rfqs = (raw.rfqs || [])
    .filter((r) => isAdmin || actorRole === 'SELLER' || r.buyer_org_id === actorOrg)
    .map((r) => {
      if (isAdmin || r.buyer_org_id === actorOrg) return r;
      const bOrg = orgsById.get(r.buyer_org_id);
      return {
        ...r,
        buyer_company: tradeHandleForOrg(r.buyer_org_id, 'BUYER', bOrg?.city || r.delivery_city || ''),
        notes: redactOffPlatformContact(r.notes || ''),
        required_specs: redactOffPlatformContact(r.required_specs || ''),
      };
    });
  const myRfqIds = new Set(rfqs.filter((r) => r.buyer_org_id === actorOrg).map((r) => r.id));

  const quotations = (raw.quotations || [])
    .filter((q) => isAdmin || q.seller_org_id === actorOrg || myRfqIds.has(q.rfq_id))
    .map((q) => {
      if (isAdmin || q.seller_org_id === actorOrg) return q;
      const sOrg = orgsById.get(q.seller_org_id);
      return {
        ...q,
        seller_company: tradeHandleForOrg(q.seller_org_id, 'SELLER', sOrg?.city || ''),
        quality_specs_note: redactOffPlatformContact(q.quality_specs_note || ''),
      };
    });

  const samples = (raw.samples || [])
    .filter((s) => isAdmin || s.buyer_org_id === actorOrg || s.seller_org_id === actorOrg)
    .map((s) => {
      if (isAdmin || s.seller_org_id === actorOrg) return s;
      const sOrg = orgsById.get(s.seller_org_id);
      return {
        ...s,
        seller_company: tradeHandleForOrg(s.seller_org_id, 'SELLER', sOrg?.city || ''),
      };
    });

  const shipments = (raw.shipments || []).filter(
    (s) =>
      isAdmin ||
      s.buyer_org_id === actorOrg ||
      s.seller_org_id === actorOrg ||
      s.logistics_org_id === actorOrg
  );
  const shipmentOrderIds = new Set(shipments.map((s) => s.order_id));

  const inspections = (raw.inspections || []).filter((ins) => {
    if (isAdmin || ins.inspector_org_id === actorOrg) return true;
    return (raw.orders || []).some(
      (o) => o.id === ins.order_id && (o.buyer_org_id === actorOrg || o.seller_org_id === actorOrg)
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
        inspectionOrderIds.has(o.id)
    )
    .map((o) => {
      if (isAdmin) return o;
      const sOrg = orgsById.get(o.seller_org_id);
      const bOrg = orgsById.get(o.buyer_org_id);
      const copy = { ...o };
      if (o.seller_org_id !== actorOrg) {
        copy.seller_company = tradeHandleForOrg(o.seller_org_id, 'SELLER', sOrg?.city || '');
      }
      copy.buyer_company =
        o.buyer_org_id === actorOrg
          ? bOrg?.org_name || 'Your Organization'
          : tradeHandleForOrg(o.buyer_org_id, 'BUYER', bOrg?.city || '');
      if (actorRole === 'SELLER') {
        copy.delivery_address = maskCityOnlyAddress(o.delivery_address);
      }
      return copy;
    });
  const visibleOrderIds = new Set(orders.map((o) => o.id));

  const batches = (raw.batches || []).filter(
    (b) => isAdmin || b.seller_org_id === actorOrg || visibleOrderIds.has(b.order_id)
  );
  const visibleBatchIds = new Set(batches.map((b) => b.id));
  const lots = (raw.lots || []).filter(
    (l) => isAdmin || visibleBatchIds.has(l.batch_id)
  );

  const business_verification = (raw.business_verification || []).filter(
    (v) => isAdmin || v.organization_id === actorOrg
  );

  const business_documents = (raw.business_documents || []).filter((d) => {
    if (isAdmin) return true;
    if (d.visibility_scope === 'PUBLIC_VERIFIED') return true;
    if (d.organization_id === actorOrg) return true;
    if (d.visibility_scope === 'ORDER_PARTIES' && visibleOrderIds.has(d.linked_entity_id)) return true;
    return false;
  });

  const messages = (raw.messages || [])
    .filter((m) => isAdmin || m.sender_org_id === actorOrg || m.recipient_org_id === actorOrg)
    .map((m) =>
      isAdmin
        ? m
        : {
            ...m,
            subject: redactOffPlatformContact(m.subject),
            body: redactOffPlatformContact(m.body),
          }
    );

  const notifications = (raw.notifications || []).filter((n) => isAdmin || n.recipient_org_id === actorOrg);

  const audit_logs = isAdmin ? raw.audit_logs || [] : [];

  const users = isAdmin
    ? (raw.users || []).map(sanitizeUserForClient)
    : [
        sanitizeUserForClient(actor),
        ...buildPublicProfileList(
          (raw.users || []).filter((u) => u.id !== actor.id),
          orgsById,
          false
        ),
      ];

  const prefs = raw.user_preferences?.find((p) => p.user_id === actor.id);

  const visibleOrgIds = new Set([actorOrg]);
  orgs.forEach((o) => {
    if (o && (o.primary_role === 'SELLER' || o.primary_role === 'LOGISTICS' || o.primary_role === 'INSPECTOR')) {
      visibleOrgIds.add(o.id);
    }
  });
  for (const r of rfqs) visibleOrgIds.add(r.buyer_org_id);
  for (const o of orders) {
    visibleOrgIds.add(o.buyer_org_id);
    visibleOrgIds.add(o.seller_org_id);
  }
  for (const s of shipments) {
    visibleOrgIds.add(s.buyer_org_id);
    visibleOrgIds.add(s.seller_org_id);
    visibleOrgIds.add(s.logistics_org_id);
  }
  for (const m of messages) {
    visibleOrgIds.add(m.sender_org_id);
    visibleOrgIds.add(m.recipient_org_id);
  }
  const scopedOrgs = (isAdmin ? orgs : orgs.filter((o) => visibleOrgIds.has(o.id))).map((o) =>
    maskOrgForCounterparty(o, { revealIdentity: isAdmin || o.id === actorOrg })
  );

  return {
    organizations: scopedOrgs,
    users,
    business_verification,
    manufacturing_capabilities: raw.manufacturing_capabilities || [],
    product_categories: raw.product_categories || [],
    products,
    order_reviews: publicReviews,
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

export function createSupabaseRepo(adminClient) {
  return {
    async loadRawSnapshot(includeAll = true) {
      const tables = [
        'organizations',
        'product_categories',
        'products',
        'manufacturing_capabilities',
        'business_documents',
        'order_reviews',
      ];
      if (includeAll) {
        tables.push(
          'users',
          'business_verification',
          'inventory',
          'rfqs',
          'quotations',
          'samples',
          'orders',
          'shipments',
          'batches',
          'lots',
          'inspections',
          'messages',
          'notifications',
          'audit_logs',
          'user_preferences',
          'contact_inquiries'
        );
      }
      const entries = await Promise.all(
        tables.map(async (tbl) => {
          const orderCol =
            tbl === 'product_categories' || tbl === 'products'
              ? 'id'
              : tbl === 'rfqs' ||
                  tbl === 'quotations' ||
                  tbl === 'samples' ||
                  tbl === 'orders' ||
                  tbl === 'messages' ||
                  tbl === 'notifications' ||
                  tbl === 'audit_logs'
                ? 'created_at'
                : 'id';
          const ascending = tbl === 'product_categories' || tbl === 'products' || tbl === 'organizations';
          const { data, error } = await adminClient
            .from(tbl)
            .select('*')
            .order(orderCol, { ascending });
          if (error) throw new Error(`Failed loading ${tbl}: ${error.message}`);
          return [tbl, data || []];
        })
      );
      return Object.fromEntries(entries);
    },
    async countHealth() {
      const [cats, prods] = await Promise.all([
        adminClient.from('product_categories').select('id', { count: 'exact', head: true }),
        adminClient.from('products').select('id', { count: 'exact', head: true }),
      ]);
      if (cats.error) throw cats.error;
      if (prods.error) throw prods.error;
      return {
        categories_seeded: cats.count ?? 0,
        products_seeded: prods.count ?? 0,
      };
    },
    async findUserByAuthId(authUserId) {
      const { data, error } = await adminClient
        .from('users')
        .select('*')
        .eq('auth_user_id', authUserId)
        .maybeSingle();
      if (error) throw error;
      return data;
    },
    async findUserByEmail(email) {
      const { data, error } = await adminClient
        .from('users')
        .select('*')
        .ilike('email', email)
        .maybeSingle();
      if (error) throw error;
      return data;
    },
    async getById(table, id) {
      const { data, error } = await adminClient.from(table).select('*').eq('id', id).maybeSingle();
      if (error) throw error;
      return data;
    },
    async insertRow(table, row) {
      const { data, error } = await adminClient.from(table).insert(row).select().single();
      if (error) throw new Error(`${table} insert failed: ${error.message}`);
      return data;
    },
    async updateRow(table, id, patch) {
      const { data, error } = await adminClient.from(table).update(patch).eq('id', id).select().maybeSingle();
      if (error) throw new Error(`${table} update failed: ${error.message}`);
      return data;
    },
    async upsertPrefs(userId, patch) {
      const { data, error } = await adminClient
        .from('user_preferences')
        .upsert({ user_id: userId, ...patch, updated_at: new Date().toISOString() })
        .select()
        .single();
      if (error) throw new Error(`Preferences update failed: ${error.message}`);
      return data;
    },
    async updateManyByField(table, field, value, patch) {
      const { error } = await adminClient.from(table).update(patch).eq(field, value);
      if (error) throw new Error(`${table} updateMany failed: ${error.message}`);
    },
  };
}

export function createSupabaseAuthAdapter(publicClient, adminClient) {
  return {
    async signInWithPassword(email, password) {
      const { data, error } = await publicClient.auth.signInWithPassword({ email, password });
      if (error || !data?.session || !data?.user) {
        return { ok: false, error: error?.message || 'Invalid email or password.' };
      }
      return { ok: true, authUser: data.user, session: data.session };
    },
    async refreshSession(refreshToken) {
      const { data, error } = await publicClient.auth.refreshSession({ refresh_token: refreshToken });
      if (error || !data?.session || !data?.user) {
        return { ok: false };
      }
      return { ok: true, authUser: data.user, session: data.session };
    },
    async getUserFromToken(accessToken) {
      const { data, error } = await publicClient.auth.getUser(accessToken);
      if (error || !data?.user) return null;
      return data.user;
    },
    async createConfirmedAuthUser({ email, password, role, orgId, userId }) {
      if (!adminClient) {
        throw new Error('Admin auth client unavailable');
      }
      const { data, error } = await adminClient.auth.admin.createUser({
        email,
        password,
        email_confirm: true,
        app_metadata: { role, org_id: orgId, user_id: userId },
      });
      if (error) throw error;
      return data.user;
    },
    async sendPasswordReset(email, redirectTo) {
      await publicClient.auth.resetPasswordForEmail(email, redirectTo ? { redirectTo } : undefined);
    },
    async updateOwnPassword(accessToken, currentPassword, newPassword, email) {
      const verify = await publicClient.auth.signInWithPassword({ email, password: currentPassword });
      if (verify.error) return { ok: false, status: 401, error: 'Current password is incorrect.' };
      const scoped = createUserSupabaseClient(accessToken);
      if (verify.data?.session) {
        await scoped.auth.setSession({
          access_token: verify.data.session.access_token,
          refresh_token: verify.data.session.refresh_token,
        });
      }
      const { error } = await scoped.auth.updateUser({ password: newPassword });
      if (error) return { ok: false, status: 400, error: error.message };
      return { ok: true };
    },
    async completeRecoveryReset(accessToken, refreshToken, newPassword) {
      const scoped = createPublicSupabaseClient();
      const { error: sessErr } = await scoped.auth.setSession({
        access_token: accessToken,
        refresh_token: refreshToken || accessToken,
      });
      if (sessErr) return { ok: false, status: 401, error: 'Recovery link expired or invalid.' };
      const { error } = await scoped.auth.updateUser({ password: newPassword });
      if (error) return { ok: false, status: 400, error: error.message };
      return { ok: true };
    },
  };
}

export function createKapdaService({ repo, auth, useEdgeFallback = false } = {}) {
  const adminClient = repo ? null : createAdminSupabaseClient();
  const publicClient = repo ? null : createPublicSupabaseClient();
  const activeRepo = repo || (adminClient ? createSupabaseRepo(adminClient) : null);
  const activeAuth = auth || createSupabaseAuthAdapter(publicClient, adminClient);

  async function resolveActor(accessToken, refreshToken) {
    if (!accessToken && !refreshToken) return { actor: null, refreshedSession: null };

    let token = accessToken;
    let refreshedSession = null;
    let authUser = token ? await activeAuth.getUserFromToken(token) : null;

    if (!authUser && refreshToken && activeAuth.refreshSession) {
      const res = await activeAuth.refreshSession(refreshToken);
      if (res.ok) {
        authUser = res.authUser;
        token = res.session.access_token;
        refreshedSession = res.session;
      }
    }

    if (!authUser) return { actor: null, refreshedSession: null };

    let profile = null;
    if (activeRepo) {
      profile = await activeRepo.findUserByAuthId(authUser.id);
      if (!profile && authUser.email) {
        profile = await activeRepo.findUserByEmail(authUser.email);
      }
    } else if (useEdgeFallback) {
      const scoped = createUserSupabaseClient(token);
      const { data } = await scoped
        .from('users')
        .select('*')
        .eq('auth_user_id', authUser.id)
        .maybeSingle();
      profile = data;
    }

    if (!profile || profile.account_status === 'SUSPENDED') {
      return { actor: null, suspended: profile?.account_status === 'SUSPENDED', refreshedSession: null };
    }

    return { actor: profile, token, refreshedSession };
  }

  async function writeAudit(actor, actionType, targetType, targetId, reason) {
    if (!activeRepo) return;
    await activeRepo.insertRow('audit_logs', {
      id: uid('aud'),
      actor_user_id: actor?.id || null,
      actor_role: actor?.role || 'SYSTEM',
      action_type: actionType,
      target_entity_type: targetType,
      target_entity_id: String(targetId),
      reason: String(reason || ''),
    });
  }

  async function notifyOrg(recipientOrgId, category, title, message) {
    if (!activeRepo || !recipientOrgId) return;
    await activeRepo.insertRow('notifications', {
      id: uid('notif'),
      recipient_org_id: recipientOrgId,
      event_category: category,
      title,
      message,
    });
  }

  return {
    async health() {
      if (activeRepo) {
        const counts = await activeRepo.countHealth();
        return {
          status: 200,
          body: {
            ok: true,
            service: 'kapda-bazaar-api',
            persistence: 'supabase-postgresql',
            ...counts,
          },
        };
      }
      const userClient = createPublicSupabaseClient();
      const [cats, prods] = await Promise.all([
        userClient.from('product_categories').select('id', { count: 'exact', head: true }),
        userClient.from('products').select('id', { count: 'exact', head: true }),
      ]);
      if (cats.error || prods.error) {
        return {
          status: 503,
          body: { ok: false, error: cats.error?.message || prods.error?.message },
        };
      }
      return {
        status: 200,
        body: {
          ok: true,
          service: 'kapda-bazaar-api',
          persistence: 'supabase-postgresql',
          categories_seeded: cats.count ?? 0,
          products_seeded: prods.count ?? 0,
        },
      };
    },

    async bootstrap(accessToken, refreshToken) {
      const resolved = await resolveActor(accessToken, refreshToken);
      if (activeRepo) {
        const raw = await activeRepo.loadRawSnapshot(Boolean(resolved.actor));
        return {
          status: 200,
          refreshedSession: resolved.refreshedSession,
          body: {
            ok: true,
            user: sanitizeUserForClient(resolved.actor),
            db: scopeDatasetForActor(raw, resolved.actor),
          },
        };
      }

      if (resolved.actor && useEdgeFallback) {
        const edge = await invokeSupabaseEdgeFunction(
          'kapda-api',
          'GET',
          '/workspace',
          undefined,
          resolved.token
        );
        return {
          status: edge.status,
          refreshedSession: resolved.refreshedSession,
          body: edge.data,
        };
      }

      const client = createPublicSupabaseClient();
      const [orgs, caps, cats, prods, docs, revs] = await Promise.all([
        client.from('organizations').select('*').order('id'),
        client.from('manufacturing_capabilities').select('*').order('id'),
        client.from('product_categories').select('*').order('id'),
        client.from('products').select('*').eq('moderation_status', 'PUBLISHED').order('id'),
        client
          .from('business_documents')
          .select('*')
          .eq('visibility_scope', 'PUBLIC_VERIFIED')
          .order('id'),
        client.from('order_reviews').select('*').order('created_at', { ascending: false }),
      ]);
      if (orgs.error || prods.error) {
        return {
          status: 500,
          body: { ok: false, error: orgs.error?.message || prods.error?.message },
        };
      }
      const sellerDirectoryUsers = (orgs.data || [])
        .filter((o) => o.primary_role === 'SELLER')
        .map((o) =>
          sanitizePublicSupplierProfile(
            {
              id: `dir-${o.id}`,
              role: 'SELLER',
              organization_id: o.id,
              full_name: o.org_name,
              company_name: o.org_name,
            },
            o,
            { revealIdentity: false }
          )
        );
      return {
        status: 200,
        body: {
          ok: true,
          user: null,
          db: scopeDatasetForActor(
            {
              organizations: orgs.data || [],
              users: sellerDirectoryUsers,
              manufacturing_capabilities: caps.data || [],
              product_categories: cats.data || [],
              products: prods.data || [],
              business_documents: docs.data || [],
              order_reviews: revs.data || [],
            },
            null
          ),
        },
      };
    },

    async login(body) {
      const email = String(body?.email || '').trim().toLowerCase();
      const password = String(body?.password || '');
      if (!validateEmail(email) || !password) {
        return { status: 400, body: { ok: false, error: 'Valid email and password are required.' } };
      }

      const res = await activeAuth.signInWithPassword(email, password);
      if (!res.ok) {
        return { status: 401, body: { ok: false, error: 'Invalid business email or password.' } };
      }

      let profile = null;
      if (activeRepo) {
        profile = await activeRepo.findUserByAuthId(res.authUser.id);
        if (!profile) profile = await activeRepo.findUserByEmail(email);
      } else {
        const scoped = createUserSupabaseClient(res.session.access_token);
        const { data } = await scoped
          .from('users')
          .select('*')
          .eq('auth_user_id', res.authUser.id)
          .maybeSingle();
        profile = data;
      }

      if (!profile) {
        return {
          status: 403,
          body: { ok: false, error: 'Enterprise user profile is not provisioned.' },
        };
      }
      if (profile.account_status === 'SUSPENDED') {
        return {
          status: 403,
          body: {
            ok: false,
            error: 'Account suspended by Platform Governance. Contact compliance@kapdabazaar.com.',
          },
        };
      }

      return {
        status: 200,
        session: res.session,
        body: { ok: true, user: sanitizeUserForClient(profile) },
      };
    },

    async register(body) {
      const role = String(body?.role || 'BUYER').toUpperCase();
      if (!ALLOWED_PUBLIC_ROLES.includes(role)) {
        return {
          status: 403,
          body: {
            ok: false,
            error: 'Security Policy: Public registration strictly permits BUYER or SELLER roles only.',
          },
        };
      }

      const fullName = String(body?.full_name || body?.name || '').trim();
      const email = String(body?.email || '').trim().toLowerCase();
      const mobile = String(body?.mobile_number || body?.phone || '').trim();
      const password = String(body?.password || '');
      const companyName = String(body?.company_name || '').trim();
      const businessType = String(body?.business_type || 'Private Limited').trim();
      const gstin = String(body?.gst_number || body?.gstin || '').trim().toUpperCase();
      const pan = String(body?.pan || gstin.slice(2, 12)).trim().toUpperCase();
      const city = String(body?.city || 'Surat').trim();
      const state = String(body?.state || 'Gujarat').trim();
      const website = String(body?.website || '').trim();

      if (!fullName || !validateEmail(email) || password.length < 8 || !companyName || !gstin) {
        return {
          status: 400,
          body: {
            ok: false,
            error: 'Name, valid email, password (min 8 chars), company name, and GSTIN are required.',
          },
        };
      }

      if (!activeRepo && useEdgeFallback) {
        const edge = await invokeSupabaseEdgeFunction('kapda-auth-public', 'POST', '/register', {
          ...body,
          role,
          email,
          full_name: fullName,
          mobile_number: mobile,
          company_name: companyName,
          business_type: businessType,
          gstin,
          pan,
          city,
          state,
          website,
        });
        return {
          status: edge.status,
          session: edge.data?.session || null,
          body: { ok: edge.data?.ok, user: edge.data?.user, error: edge.data?.error },
        };
      }

      const existing = await activeRepo.findUserByEmail(email);
      if (existing) {
        return {
          status: 409,
          body: { ok: false, error: 'An enterprise account with this business email already exists.' },
        };
      }

      const orgId = uid('org');
      const userId = uid('usr');
      const authUser = await activeAuth.createConfirmedAuthUser({
        email,
        password,
        role,
        orgId,
        userId,
      });

      const gstValid = validateGstin(gstin);
      await activeRepo.insertRow('organizations', {
        id: orgId,
        org_name: companyName,
        org_type: businessType,
        primary_role: role,
        gstin,
        pan,
        city,
        state,
        country: 'India',
        website: website || null,
        verification_status: 'Submitted',
        rating: 4.5,
        on_time_delivery_pct: 92.0,
        quality_pass_pct: 95.0,
        avg_response_hours: 3.0,
        is_demo: false,
      });

      const newUser = await activeRepo.insertRow('users', {
        id: userId,
        auth_user_id: authUser.id,
        email,
        full_name: fullName,
        mobile_number: mobile,
        role,
        organization_id: orgId,
        email_verified: true,
        account_status: 'ACTIVE',
        sub_role:
          role === 'BUYER'
            ? 'Apparel Exporter'
            : String(body?.seller_type || 'Integrated Textile Mill'),
        company_name: companyName,
        gst_number: gstin,
        city,
        state,
        verification_status: 'Submitted',
        quality_score: 4.5,
        on_time_delivery_pct: 92.0,
        machinery_summary: body?.machinery_summary || null,
        monthly_capacity:
          role === 'SELLER' ? body?.monthly_capacity || '50,000 kg / month' : body?.monthly_volume || null,
      });

      await activeRepo.insertRow('user_preferences', { user_id: userId });

      const summary =
        role === 'SELLER'
          ? `${body?.seller_type || 'Mill'} • ${body?.monthly_capacity || '50,000 kg/mo'} • ${body?.machinery_summary || 'Industrial Looms'}`
          : `${body?.buyer_categories || 'Apparel Sourcing'} • ${body?.monthly_volume || '10,000 kg/mo'}`;

      await activeRepo.insertRow('business_verification', {
        id: uid('ver'),
        organization_id: orgId,
        submitted_by_user_id: userId,
        applicant_role: role,
        gstin_submitted: gstin,
        pan_submitted: pan,
        status: 'Submitted',
        pre_review_score: gstValid ? 96 : 82,
        profile_summary: summary,
        gstin_format_valid: gstValid,
        pan_format_valid: /^[A-Z]{5}[0-9]{4}[A-Z]$/.test(pan),
        admin_decision_reason: 'Submitted for Admin KYC & Mill Audit review',
      });

      if (role === 'SELLER') {
        await activeRepo.insertRow('manufacturing_capabilities', {
          id: uid('mfg'),
          seller_org_id: orgId,
          business_classification: String(body?.seller_type || 'Integrated Textile Mill'),
          machinery_details: String(body?.machinery_summary || 'Industrial Textile Production Setup'),
          monthly_capacity_summary: String(body?.monthly_capacity || '50,000 kg / month'),
          standard_moq: String(body?.moq_summary || '300 kg'),
          standard_lead_time_days: Number(body?.lead_time_days || 10),
        });
      }

      const docs = [
        ['GST_CERTIFICATE', body?.gst_doc_name || 'GST_Certificate.pdf'],
        ['INCORPORATION', body?.incorp_doc_name || 'Incorporation_License.pdf'],
      ];
      if (body?.cert_doc_name && String(body.cert_doc_name).trim()) {
        docs.push(['QUALITY_CERT', String(body.cert_doc_name).trim()]);
      }
      for (const [cat, docTitle] of docs) {
        if (!docTitle) continue;
        await activeRepo.insertRow('business_documents', {
          id: uid('doc'),
          organization_id: orgId,
          uploaded_by_user_id: userId,
          doc_category: cat,
          doc_title: String(docTitle),
          file_name: String(docTitle),
          visibility_scope: 'ORG_AND_ADMIN',
          linked_entity_id: orgId,
        });
      }

      await writeAudit(newUser, 'REGISTRATION_SUBMITTED', 'ORGANIZATION', orgId, `${role} application submitted with verification_status=Submitted`);

      const signIn = await activeAuth.signInWithPassword(email, password);
      return {
        status: 201,
        session: signIn.ok ? signIn.session : null,
        body: { ok: true, user: sanitizeUserForClient(newUser) },
      };
    },

    async forgotPassword(body, origin) {
      const email = String(body?.email || '').trim().toLowerCase();
      if (!validateEmail(email)) {
        return { status: 400, body: { ok: false, error: 'Please enter a valid business email address.' } };
      }
      await activeAuth.sendPasswordReset(email, origin ? `${origin}/#reset-password` : undefined);
      return {
        status: 200,
        body: {
          ok: true,
          message: 'If this enterprise email is registered, a secure password recovery link has been emailed.',
        },
      };
    },

    async resetPasswordWithToken(body) {
      const accessToken = String(body?.access_token || '').trim();
      const refreshToken = String(body?.refresh_token || '').trim();
      const newPassword = String(body?.new_password || '');
      if (!accessToken || newPassword.length < 8) {
        return {
          status: 400,
          body: { ok: false, error: 'Valid recovery token and password (min 8 characters) are required.' },
        };
      }
      const res = await activeAuth.completeRecoveryReset(accessToken, refreshToken, newPassword);
      return {
        status: res.ok ? 200 : res.status || 400,
        body: res.ok
          ? { ok: true, message: 'Password updated successfully. You can now sign in with your new password.' }
          : { ok: false, error: res.error },
      };
    },

    async changePassword(accessToken, refreshToken, body) {
      const resolved = await resolveActor(accessToken, refreshToken);
      if (!resolved.actor) return { status: 401, body: { ok: false, error: 'Sign in required.' } };
      const currentPassword = String(body?.current_password || '');
      const newPassword = String(body?.new_password || '');
      if (newPassword.length < 8) {
        return { status: 400, body: { ok: false, error: 'New password must be at least 8 characters.' } };
      }
      const res = await activeAuth.updateOwnPassword(
        resolved.token,
        currentPassword,
        newPassword,
        resolved.actor.email
      );
      return {
        status: res.ok ? 200 : res.status || 400,
        body: res.ok ? { ok: true, message: 'Password updated successfully.' } : { ok: false, error: res.error },
      };
    },

    async getProducts(queryParams, accessToken, refreshToken) {
      const resolved = await resolveActor(accessToken, refreshToken);
      const actor = resolved.actor;
      let products = [];
      let inventory = [];
      if (activeRepo) {
        const raw = await activeRepo.loadRawSnapshot(Boolean(actor));
        products = raw.products || [];
        inventory = raw.inventory || [];
      } else {
        const client = actor ? createUserSupabaseClient(resolved.token) : createPublicSupabaseClient();
        const { data, error } = await client.from('products').select('*').order('id');
        if (error) return { status: 500, body: { ok: false, error: error.message } };
        products = data || [];
        if (actor && (actor.role === 'SELLER' || actor.role === 'ADMIN')) {
          const invRes = await client.from('inventory').select('*');
          if (!invRes.error && Array.isArray(invRes.data)) {
            inventory = invRes.data;
          }
        }
      }
      const invByProd = new Map(inventory.map((i) => [i.product_id, i]));
      const parentGroup = queryParams.get('parent_group');
      const composition = (queryParams.get('composition') || '').trim().toLowerCase();
      const maxPrice = queryParams.get('max_price') ? Number(queryParams.get('max_price')) : null;
      const search = (queryParams.get('search') || '').trim().toLowerCase();

      const filtered = products
        .filter((p) => {
          if (actor?.role === 'ADMIN') return true;
          if (actor?.role === 'SELLER' && p.seller_org_id === actor.organization_id) return true;
          return p.moderation_status === 'PUBLISHED';
        })
        .filter((p) => {
          if (parentGroup && parentGroup !== 'ALL' && p.parent_group !== parentGroup) return false;
          if (composition) {
            const tokens = composition.split(/\s+/).filter(Boolean);
            if (!tokens.every((t) => String(p.composition || '').toLowerCase().includes(t))) return false;
          }
          if (maxPrice && Number(p.price_per_unit) > maxPrice) return false;
          if (search) {
            const hay = `${p.product_code} ${p.product_name} ${p.composition} ${p.subcategory} ${p.supplier_name || ''}`.toLowerCase();
            if (!hay.includes(search)) return false;
          }
          return true;
        })
        .map((p) => sanitizeProductForActor(p, actor?.role || null, actor?.organization_id || null, invByProd));

      return { status: 200, body: { ok: true, count: filtered.length, products: filtered } };
    },

    async aiMatch(body) {
      let products = [];
      let orgs = [];
      if (activeRepo) {
        const raw = await activeRepo.loadRawSnapshot(false);
        products = raw.products || [];
        orgs = raw.organizations || [];
      } else {
        const client = createPublicSupabaseClient();
        const [pRes, oRes] = await Promise.all([
          client.from('products').select('*').eq('moderation_status', 'PUBLISHED'),
          client.from('organizations').select('*'),
        ]);
        products = pRes.data || [];
        orgs = oRes.data || [];
      }
      return { status: 200, body: { ok: true, ...evaluateSupplierMatching(body, products, orgs) } };
    },

    async forecast(category) {
      return { status: 200, body: { ok: true, forecast: forecastDemand(category || 'Knitted Fabric') } };
    },

    async aiStatus() {
      return { status: 200, body: { ok: true, ...getAiStatus() } };
    },

    async aiCopilot(body) {
      const prompt = String(body?.prompt || '').trim();
      if (!prompt) {
        return { status: 400, body: { ok: false, error: 'Prompt text is required.' } };
      }
      let products = [];
      let orgs = [];
      if (activeRepo) {
        const raw = await activeRepo.loadRawSnapshot(false);
        products = (raw.products || []).filter((p) => p && p.moderation_status === 'PUBLISHED');
        orgs = raw.organizations || [];
      } else {
        const client = createPublicSupabaseClient();
        const [pRes, oRes] = await Promise.all([
          client.from('products').select('*').eq('moderation_status', 'PUBLISHED'),
          client.from('organizations').select('*'),
        ]);
        products = pRes.data || [];
        orgs = oRes.data || [];
      }
      const querySpec = body?.query_spec && typeof body.query_spec === 'object' ? body.query_spec : {};
      const matchRes = evaluateSupplierMatching(querySpec, products, orgs);
      const activeProduct = products.find((p) => p.id === body?.active_product_id) || products[0] || null;
      const otherProduct =
        products.find((p) => p.id === body?.other_product_id && p.id !== activeProduct?.id) ||
        products.find((p) => p.seller_org_id !== activeProduct?.seller_org_id) ||
        null;
      const reply = await generateCopilotReply({
        prompt,
        querySpec,
        activeProduct,
        otherProduct,
        matches: matchRes.recommendations || [],
        chatHistory: body?.chat_history || [],
      });
      return { status: 200, body: { ok: true, ...reply } };
    },

    async aiParseRequirement(body) {
      const rawText = String(body?.text || body?.prompt || '').trim();
      if (!rawText) {
        return { status: 400, body: { ok: false, error: 'Requirement text is required.' } };
      }
      const parsed = await parseNaturalLanguageRequirementWithAi(rawText, body?.baseline || {});
      return { status: 200, body: { ok: true, ...parsed } };
    },

    async aiAnalyzeImage(body) {
      let categories = [];
      try {
        if (activeRepo) {
          const raw = await activeRepo.loadRawSnapshot(false);
          categories = (raw.product_categories || []).map((c) => c.category_name).filter(Boolean);
        } else {
          const client = createPublicSupabaseClient();
          const { data } = await client.from('product_categories').select('category_name').limit(40);
          categories = (data || []).map((c) => c.category_name).filter(Boolean);
        }
      } catch {
        categories = [];
      }
      const result = await analyzeTextileImageWithAi({
        imageDataUrl: body?.image_data_url || null,
        filename: String(body?.filename || ''),
        presetHint: String(body?.preset_hint || ''),
        pixelStats: body?.pixel_stats || null,
        categories,
      });
      return { status: 200, body: { ok: true, ...result } };
    },

    async aiExtractSpec(body) {
      const result = await extractSpecDocumentWithAi({
        documentText: String(body?.document_text || ''),
        filename: String(body?.filename || ''),
      });
      if (!result.ok) {
        return { status: 400, body: result };
      }
      return { status: 200, body: result };
    },

    async aiNegotiate(body) {
      const result = await draftNegotiationWithAi({
        quote: body?.quote || {},
        rfq: body?.rfq || {},
        landedCost: body?.landed_cost || {},
        tone: String(body?.tone || 'professional'),
        customInstruction: String(body?.instruction || ''),
      });
      return { status: 200, body: result };
    },

    async deadstockRisk(body) {
      return {
        status: 200,
        body: {
          ok: true,
          risk: predictDeadstockRisk(
            body?.available_stock_qty ?? 4200,
            body?.monthly_production_capacity ?? 25000,
            body?.batch_age_days ?? 148
          ),
        },
      };
    },

    async contactInquiry(body) {
      const name = String(body?.name || '').trim();
      const email = String(body?.email || '').trim().toLowerCase();
      const message = String(body?.message || '').trim();
      if (!name || !validateEmail(email) || !message) {
        return { status: 400, body: { ok: false, error: 'Name, valid email, and message are required.' } };
      }
      if (!activeRepo && useEdgeFallback) {
        const edge = await invokeSupabaseEdgeFunction('kapda-auth-public', 'POST', '/contact', body);
        return { status: edge.status, body: edge.data };
      }
      const created = await activeRepo.insertRow('contact_inquiries', {
        id: uid('inq'),
        name,
        email,
        company: body?.company ? String(body.company) : null,
        subject: body?.subject ? String(body.subject) : 'Trade Desk Inquiry',
        message,
      });
      return { status: 201, body: { ok: true, inquiry: created } };
    },

    async paymentConfig() {
      const rzKeyId = process.env.RAZORPAY_KEY_ID || '';
      const rzSecret = process.env.RAZORPAY_KEY_SECRET || '';
      return {
        status: 200,
        body: {
          ok: true,
          payment_model: '100% Advance Escrow',
          razorpay_enabled: Boolean(rzKeyId && rzSecret),
          razorpay_key_id: rzKeyId || null,
          escrow_account_label: 'Kapda Bazaar Escrow Settlement Desk (100% Advance Protected)',
        },
      };
    },

    async mutate(accessToken, refreshToken, method, path, body) {
      const resolved = await resolveActor(accessToken, refreshToken);
      if (resolved.suspended) {
        return { status: 403, body: { ok: false, error: 'Account suspended by Platform Governance.' } };
      }
      if (!resolved.actor) {
        return { status: 401, body: { ok: false, error: 'Authentication required. Please sign in.' } };
      }

      if (!activeRepo && useEdgeFallback) {
        // Optional Razorpay order creation handled cleanly by Node backend when configured
        if (method === 'POST' && /^\/orders\/([^/]+)\/pay-advance$/.test(path) && body?.mode === 'razorpay_order') {
          const rzId = process.env.RAZORPAY_KEY_ID || '';
          const rzSecret = process.env.RAZORPAY_KEY_SECRET || '';
          if (!rzId || !rzSecret) {
            return {
              status: 503,
              refreshedSession: resolved.refreshedSession,
              body: {
                ok: false,
                error: 'Razorpay keys are not configured on server. Submit NEFT/RTGS/UPI Escrow UTR below.',
              },
            };
          }
          const ordId = path.match(/^\/orders\/([^/]+)\/pay-advance$/)[1];
          const userClient = createUserSupabaseClient(resolved.token);
          const { data: ord } = await userClient.from('orders').select('*').eq('id', ordId).maybeSingle();
          if (!ord) {
            return { status: 404, refreshedSession: resolved.refreshedSession, body: { ok: false, error: 'Order not found.' } };
          }
          const amountPaise = Math.max(100, Math.round(Number(ord.total_amount || 0) * 100));
          const authStr = Buffer.from(`${rzId}:${rzSecret}`).toString('base64');
          const rzRes = await fetch('https://api.razorpay.com/v1/orders', {
            method: 'POST',
            headers: {
              Authorization: `Basic ${authStr}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({
              amount: amountPaise,
              currency: 'INR',
              receipt: ord.order_number,
              notes: { order_id: ord.id, payment_model: '100_PCT_ADVANCE_ESCROW' },
            }),
          });
          const rzJson = await rzRes.json().catch(() => ({}));
          if (!rzRes.ok) {
            return {
              status: 502,
              refreshedSession: resolved.refreshedSession,
              body: { ok: false, error: rzJson?.error?.description || 'Razorpay order creation failed.' },
            };
          }
          return {
            status: 200,
            refreshedSession: resolved.refreshedSession,
            body: {
              ok: true,
              key_id: rzId,
              razorpay_order_id: rzJson.id,
              amount_paise: amountPaise,
              order_number: ord.order_number,
            },
          };
        }

        const edge = await invokeSupabaseEdgeFunction('kapda-api', method, path, body, resolved.token);
        return { status: edge.status, refreshedSession: resolved.refreshedSession, body: edge.data };
      }

      const actor = resolved.actor;
      const result = await executeAuthenticatedMutation({
        repo: activeRepo,
        adminClient,
        actor,
        method,
        path,
        body: body || {},
        writeAudit,
        notifyOrg,
      });
      return { ...result, refreshedSession: resolved.refreshedSession };
    },
  };
}

export async function executeAuthenticatedMutation({
  repo,
  adminClient = null,
  actor,
  method,
  path,
  body,
  writeAudit,
  notifyOrg,
}) {
  const role = actor.role;
  const orgId = actor.organization_id;
  const [routePath, rawQs] = String(path || '').split('?');
  const searchParams = new URLSearchParams(rawQs || '');
  path = routePath;

  const ESCROW_LOCKED_STAGES = [
    'Seller Accepted',
    'Production Started',
    'Production In Progress',
    'Quality Inspection',
    'Ready for Dispatch',
    'Handed Over to Logistics',
    'Dispatched',
    'In Transit',
  ];

  // --- RFQs ---
  if (method === 'POST' && path === '/rfqs') {
    if (!['BUYER', 'ADMIN'].includes(role)) {
      return { status: 403, body: { ok: false, error: 'Only Buyers or Admins can create RFQs.' } };
    }
    const cleanChk = checkCleanTextFields([
      ['RFQ Title', body.title],
      ['Specifications', body.required_specs],
      ['Notes', body.notes],
    ]);
    if (!cleanChk.ok) return { status: cleanChk.status, body: cleanChk.body };
    const qty = Number(body.required_qty || body.quantity || 0);
    if (!body.title || qty <= 0) {
      return { status: 400, body: { ok: false, error: 'RFQ title and positive quantity required.' } };
    }
    const prod = body.product_id ? await repo.getById('products', body.product_id) : null;
    const rfq = await repo.insertRow('rfqs', {
      id: uid('rfq'),
      rfq_number: `RFQ-2026-${Math.floor(1100 + Math.random() * 8800)}`,
      buyer_org_id: orgId,
      created_by_user_id: actor.id,
      buyer_company: actor.company_name || 'Verified Buyer',
      product_id: prod ? prod.id : null,
      title: String(body.title),
      material_category: String(body.material_category || prod?.parent_group || 'Knitted Fabric'),
      composition: String(body.composition || prod?.composition || '100% Cotton'),
      gsm: body.gsm ? Number(body.gsm) : prod?.gsm || null,
      finish: body.finish ? String(body.finish) : prod?.finish || null,
      colour: body.colour ? String(body.colour) : prod?.colour || null,
      required_qty: qty,
      unit: String(body.unit || prod?.moq_unit || 'kg'),
      target_price: Number(body.target_price || prod?.price_per_unit || 200),
      delivery_city: String(body.delivery_city || actor.city || 'Mumbai'),
      required_delivery_days: Number(body.required_days || body.required_delivery_days || prod?.lead_time_days || 14),
      notes: body.notes ? String(body.notes) : '',
      required_specs: String(body.required_specs || body.notes || ''),
      status: 'OPEN',
    });
    if (prod?.seller_org_id) {
      await notifyOrg(
        prod.seller_org_id,
        'MATCHING_RFQ',
        `Smart-Matched RFQ: ${rfq.rfq_number}`,
        `${rfq.title} (${qty} ${rfq.unit}) matches your mill catalogue.`
      );
    }
    return { status: 201, body: { ok: true, rfq } };
  }

  let m = path.match(/^\/rfqs\/([^/]+)\/repeat$/);
  if (method === 'POST' && m) {
    if (!['BUYER', 'ADMIN'].includes(role)) {
      return { status: 403, body: { ok: false, error: 'Only Buyers can repeat RFQs.' } };
    }
    const old = await repo.getById('rfqs', m[1]);
    if (!old) return { status: 404, body: { ok: false, error: 'RFQ not found.' } };
    if (role !== 'ADMIN' && old.buyer_org_id !== orgId) {
      return { status: 403, body: { ok: false, error: 'You can only repeat your own organization RFQs.' } };
    }
    const repeated = await repo.insertRow('rfqs', {
      ...old,
      id: uid('rfq'),
      rfq_number: `RFQ-2026-${Math.floor(1100 + Math.random() * 8800)}`,
      status: 'OPEN',
      created_at: new Date().toISOString(),
    });
    return { status: 201, body: { ok: true, rfq: repeated } };
  }

  m = path.match(/^\/rfqs\/([^/]+)\/decision$/);
  if (method === 'PATCH' && m) {
    if (!['SELLER', 'ADMIN'].includes(role)) {
      return { status: 403, body: { ok: false, error: 'Only Sellers or Admins can update RFQ status.' } };
    }
    const decision = String(body.decision || 'DECLINED');
    const updated = await repo.updateRow('rfqs', m[1], { status: decision });
    if (!updated) return { status: 404, body: { ok: false, error: 'RFQ not found.' } };
    return { status: 200, body: { ok: true, rfq: updated } };
  }

  // --- Quotations ---
  if (method === 'POST' && path === '/quotations') {
    if (!['SELLER', 'ADMIN'].includes(role)) {
      return { status: 403, body: { ok: false, error: 'Only Sellers can submit quotations.' } };
    }
    const cleanChk = checkCleanTextFields([['Quotation Notes', body.notes || body.quality_specs_note]]);
    if (!cleanChk.ok) return { status: cleanChk.status, body: cleanChk.body };
    const rfq = await repo.getById('rfqs', body.rfq_id);
    if (!rfq) return { status: 404, body: { ok: false, error: 'RFQ not found.' } };
    const price = Number(body.offered_price || rfq.target_price);
    const days = Number(body.lead_time_days || 10);
    const ship = Number(body.shipping_cost ?? 4500);
    const qty = Number(rfq.required_qty || 1000);
    const validityDays = Math.max(1, Number(body.validity_days || 7));
    const buyerOrg = await repo.getById('organizations', rfq.buyer_org_id);
    const sellerOrg = await repo.getById('organizations', orgId);
    const lc = calculateLandedCost(price, qty, ship, 5, {
      buyerState: buyerOrg?.state,
      sellerState: sellerOrg?.state || actor.state,
    });
    const quote = await repo.insertRow('quotations', {
      id: uid('qt'),
      quote_number: `QT-2026-${Math.floor(500 + Math.random() * 9400)}`,
      rfq_id: rfq.id,
      rfq_number: rfq.rfq_number,
      seller_org_id: orgId,
      submitted_by_user_id: actor.id,
      seller_company: actor.company_name || 'Verified Mill',
      offered_price: price,
      moq_qty: Number(body.moq_qty || qty),
      lead_time_days: days,
      shipping_cost: ship,
      gst_pct: 5,
      grand_total_inr: lc.grandTotal,
      payment_terms: '100% Advance Secured in Kapda Bazaar Escrow',
      quality_specs_note: String(body.notes || body.quality_specs_note || 'Includes QA compliance guarantee.'),
      sample_available: true,
      certifications: actor.certifications || ['ISO 9001:2015'],
      technical_match_score: 98.5,
      revision_number: 1,
      validity_days: validityDays,
      expires_at: new Date(Date.now() + validityDays * 86400000).toISOString(),
      status: 'SUBMITTED',
    });
    await notifyOrg(
      rfq.buyer_org_id,
      'QUOTATION',
      `New Mill Quotation ${quote.quote_number}`,
      `${tradeHandleForOrg(orgId, 'SELLER', actor.city)} quoted ₹${price}/${rfq.unit} for ${rfq.rfq_number}.`
    );
    return { status: 201, body: { ok: true, quotation: quote } };
  }

  m = path.match(/^\/quotations\/([^/]+)\/accept$/);
  if (method === 'POST' && m) {
    if (!['BUYER', 'ADMIN'].includes(role)) {
      return { status: 403, body: { ok: false, error: 'Only Buyers can accept mill quotations.' } };
    }
    const quote = await repo.getById('quotations', m[1]);
    if (!quote) return { status: 404, body: { ok: false, error: 'Quotation not found.' } };
    const rfq = await repo.getById('rfqs', quote.rfq_id);
    if (role !== 'ADMIN' && rfq && rfq.buyer_org_id !== orgId) {
      return { status: 403, body: { ok: false, error: 'You can only accept quotes for your own RFQs.' } };
    }
    if (quote.expires_at && new Date(quote.expires_at).getTime() < Date.now()) {
      return { status: 400, body: { ok: false, error: 'This quotation has expired. Please request a revised mill quote.' } };
    }
    await repo.updateRow('quotations', quote.id, { status: 'ACCEPTED' });
    const qty = Number(rfq?.required_qty || quote.moq_qty || 1000);
    const buyerOrg = await repo.getById('organizations', rfq?.buyer_org_id || orgId);
    const sellerOrg = await repo.getById('organizations', quote.seller_org_id);
    const lc = calculateLandedCost(quote.offered_price, qty, quote.shipping_cost || 4500, 5, {
      buyerState: buyerOrg?.state || actor.state,
      sellerState: sellerOrg?.state,
    });
    const order = await repo.insertRow('orders', {
      id: uid('ord'),
      order_number: `ORD-2026-${Math.floor(9100 + Math.random() * 8900)}`,
      buyer_org_id: rfq?.buyer_org_id || orgId,
      seller_org_id: quote.seller_org_id,
      seller_company: quote.seller_company,
      rfq_id: quote.rfq_id,
      quotation_id: quote.id,
      product_id: rfq?.product_id || null,
      product_name: rfq?.title || `Mill Quote Order (${quote.quote_number})`,
      quantity: qty,
      unit: rfq?.unit || 'kg',
      unit_price: Number(quote.offered_price),
      shipping_cost: lc.freight,
      total_amount: lc.grandTotal,
      order_stage: 'Awaiting 100% Advance Payment',
      payment_model: '100% Advance Escrow',
      payment_status: 'PENDING_ADVANCE',
      advance_paid_inr: 0,
      gst_mode: lc.gstMode,
      cgst_inr: lc.cgstInr,
      sgst_inr: lc.sgstInr,
      igst_inr: lc.igstInr,
      payment_terms: '100% Advance Secured in Kapda Bazaar Escrow',
      delivery_address: `${actor.city || 'Mumbai'}, ${actor.state || 'Maharashtra'}`,
      timeline: [
        {
          stage: 'Quote Accepted — 100% Advance Escrow Pending',
          timestamp: nowStamp(),
          actor_role: role,
          actor_name: 'Kapda Bazaar Escrow Desk',
          note: `Accepted Quote ${quote.quote_number} (100% Advance Required Before Mill Production)`,
        },
      ],
    });
    await notifyOrg(
      quote.seller_org_id,
      'ORDER',
      `Purchase Order Issued (Escrow Pending): ${order.order_number}`,
      `Buyer accepted quotation ${quote.quote_number}. Total ₹${order.total_amount}. Production unlocks once 100% Advance settles in Escrow.`
    );
    await writeAudit(actor, 'ORDER_CREATED', 'ORDER', order.id, `Converted ${quote.quote_number} (100% Advance Escrow)`);
    return { status: 201, body: { ok: true, order } };
  }

  m = path.match(/^\/quotations\/([^/]+)\/revise$/);
  if (method === 'POST' && m) {
    if (!['BUYER', 'ADMIN'].includes(role)) {
      return { status: 403, body: { ok: false, error: 'Only Buyers can request quote revisions.' } };
    }
    const cleanChk = checkCleanTextFields([['Negotiation Message', body.message]]);
    if (!cleanChk.ok) return { status: cleanChk.status, body: cleanChk.body };
    const quote = await repo.getById('quotations', m[1]);
    if (!quote) return { status: 404, body: { ok: false, error: 'Quotation not found.' } };
    const rfq = await repo.getById('rfqs', quote.rfq_id);
    if (role !== 'ADMIN' && rfq && rfq.buyer_org_id !== orgId) {
      return { status: 403, body: { ok: false, error: 'Forbidden for another organization RFQ.' } };
    }
    const updated = await repo.updateRow('quotations', quote.id, {
      status: 'REVISION_REQUESTED',
      revision_number: Number(quote.revision_number || 1) + 1,
    });
    if (body.message) {
      await repo.insertRow('messages', {
        id: uid('msg'),
        thread_context_type: 'QUOTATION',
        thread_context_id: quote.quote_number,
        sender_user_id: actor.id,
        sender_org_id: orgId,
        recipient_org_id: quote.seller_org_id,
        subject: `Commercial Rate & SLA Negotiation — ${quote.quote_number}`,
        body: String(body.message),
      });
    }
    return { status: 200, body: { ok: true, quotation: updated } };
  }

  m = path.match(/^\/quotations\/([^/]+)\/reject$/);
  if (method === 'POST' && m) {
    if (!['BUYER', 'ADMIN'].includes(role)) {
      return { status: 403, body: { ok: false, error: 'Only Buyers can reject quotes.' } };
    }
    const quote = await repo.getById('quotations', m[1]);
    if (!quote) return { status: 404, body: { ok: false, error: 'Quotation not found.' } };
    const rfq = await repo.getById('rfqs', quote.rfq_id);
    if (role !== 'ADMIN' && rfq && rfq.buyer_org_id !== orgId) {
      return { status: 403, body: { ok: false, error: 'Forbidden.' } };
    }
    const updated = await repo.updateRow('quotations', quote.id, { status: 'REJECTED' });
    return { status: 200, body: { ok: true, quotation: updated } };
  }

  // --- Samples ---
  if (method === 'POST' && path === '/samples') {
    if (!['BUYER', 'ADMIN'].includes(role)) {
      return { status: 403, body: { ok: false, error: 'Only Buyers can request mill samples.' } };
    }
    const prod = await repo.getById('products', body.product_id);
    if (!prod) return { status: 404, body: { ok: false, error: 'Product not found.' } };
    const sample = await repo.insertRow('samples', {
      id: uid('smp'),
      sample_number: `SMP-2026-${Math.floor(400 + Math.random() * 5900)}`,
      product_id: prod.id,
      product_name: prod.product_name,
      buyer_org_id: orgId,
      seller_org_id: prod.seller_org_id,
      seller_company: prod.supplier_name || 'Verified Mill',
      requested_specs: String(body.sample_type || body.requested_specs || '5 Meter Yardage Cut'),
      sample_qty: '5 ' + prod.moq_unit,
      qty: 5,
      unit: prod.moq_unit,
      fee_inr: 950,
      status: 'Sample Requested',
      courier_reference: `BLUEDART-${Math.floor(80000000 + Math.random() * 19999999)}`,
      history: [{ step: 1, label: 'Sample Requested', timestamp: nowStamp(), actor: actor.company_name || actor.full_name }],
    });
    await notifyOrg(
      prod.seller_org_id,
      'SAMPLE',
      `New Sample Order: ${sample.sample_number}`,
      `${actor.company_name || actor.full_name} requested ${sample.requested_specs} for ${prod.product_code}.`
    );
    return { status: 201, body: { ok: true, sample } };
  }

  m = path.match(/^\/samples\/([^/]+)$/);
  if (method === 'PATCH' && m) {
    const smp = await repo.getById('samples', m[1]);
    if (!smp) return { status: 404, body: { ok: false, error: 'Sample not found.' } };
    if (role !== 'ADMIN' && smp.buyer_org_id !== orgId && smp.seller_org_id !== orgId) {
      return { status: 403, body: { ok: false, error: 'Forbidden.' } };
    }
    const nextStatus = String(body.status || smp.status);
    if (role === 'BUYER' && !['Buyer Approved', 'Buyer Rejected'].includes(nextStatus)) {
      return { status: 403, body: { ok: false, error: 'Buyers can only approve or reject received samples.' } };
    }
    if (role === 'SELLER' && ['Buyer Approved', 'Buyer Rejected'].includes(nextStatus)) {
      return { status: 403, body: { ok: false, error: 'Sellers cannot mark a sample as Buyer Approved/Rejected.' } };
    }
    const patch = {
      status: nextStatus,
      buyer_evaluation_notes:
        body.buyer_evaluation_notes !== undefined
          ? String(body.buyer_evaluation_notes)
          : smp.buyer_evaluation_notes,
      courier_reference:
        nextStatus.includes('Dispatched') && !smp.courier_reference
          ? `BLUEDART-SRT-${Math.floor(80000 + Math.random() * 19000)}`
          : smp.courier_reference,
    };
    const updated = await repo.updateRow('samples', smp.id, patch);
    return { status: 200, body: { ok: true, sample: updated } };
  }

  m = path.match(/^\/samples\/([^/]+)\/convert-order$/);
  if (method === 'POST' && m) {
    if (!['BUYER', 'ADMIN'].includes(role)) {
      return { status: 403, body: { ok: false, error: 'Only Buyers can convert approved samples to orders.' } };
    }
    const smp = await repo.getById('samples', m[1]);
    if (!smp) return { status: 404, body: { ok: false, error: 'Sample not found.' } };
    if (role !== 'ADMIN' && smp.buyer_org_id !== orgId) {
      return { status: 403, body: { ok: false, error: 'Forbidden.' } };
    }
    const prod = await repo.getById('products', smp.product_id);
    if (!prod) return { status: 404, body: { ok: false, error: 'Associated product missing.' } };
    const qty = Number(prod.moq_qty) * 2;
    const tiered = computeTieredUnitPrice(prod.price_per_unit, prod.moq_qty, qty);
    const sampleCredit = Number(smp.fee_inr || 0);
    const buyerOrg = await repo.getById('organizations', smp.buyer_org_id);
    const sellerOrg = await repo.getById('organizations', smp.seller_org_id);
    const lc = calculateLandedCost(tiered.unitPrice, qty, 4500, 5, {
      buyerState: buyerOrg?.state || actor.state,
      sellerState: sellerOrg?.state,
      sampleCreditInr: sampleCredit,
    });
    const order = await repo.insertRow('orders', {
      id: uid('ord'),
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
      order_stage: 'Awaiting 100% Advance Payment',
      payment_model: '100% Advance Escrow',
      payment_status: 'PENDING_ADVANCE',
      advance_paid_inr: 0,
      gst_mode: lc.gstMode,
      cgst_inr: lc.cgstInr,
      sgst_inr: lc.sgstInr,
      igst_inr: lc.igstInr,
      sample_credit_applied_inr: sampleCredit,
      payment_terms: '100% Advance Secured in Kapda Bazaar Escrow',
      delivery_address: `${actor.city || 'Mumbai'}, ${actor.state || 'Maharashtra'}`,
      timeline: [
        {
          stage: `Converted from Sample ${smp.sample_number} — 100% Advance Pending`,
          timestamp: nowStamp(),
          actor_role: role,
          actor_name: 'Kapda Bazaar Escrow Desk',
          note: `Sample credit ₹${sampleCredit} applied; pay 100% advance into Escrow to start mill production.`,
        },
      ],
    });
    await repo.updateRow('samples', smp.id, { linked_order_id: order.id });
    return { status: 201, body: { ok: true, order } };
  }

  // --- Direct & Repeat Orders + Stage Updates + Disputes ---
  if (method === 'POST' && path === '/orders') {
    if (!['BUYER', 'ADMIN'].includes(role)) {
      return { status: 403, body: { ok: false, error: 'Only Buyers can place bulk orders.' } };
    }
    const cleanChk = checkCleanTextFields([['Delivery Instructions', body.delivery_address]]);
    if (!cleanChk.ok) return { status: cleanChk.status, body: cleanChk.body };
    const prod = await repo.getById('products', body.product_id);
    if (!prod) return { status: 404, body: { ok: false, error: 'Product not found.' } };
    const qty = Number(body.quantity || prod.moq_qty);
    if (!Number.isFinite(qty) || qty <= 0) {
      return { status: 400, body: { ok: false, error: 'Order quantity must be positive.' } };
    }
    const tiered = computeTieredUnitPrice(prod.price_per_unit, prod.moq_qty, qty);
    const buyerOrg = await repo.getById('organizations', orgId);
    const sellerOrg = await repo.getById('organizations', prod.seller_org_id);
    const lc = calculateLandedCost(tiered.unitPrice, qty, 4500, 5, {
      buyerState: buyerOrg?.state || actor.state,
      sellerState: sellerOrg?.state,
    });
    const order = await repo.insertRow('orders', {
      id: uid('ord'),
      order_number: `ORD-2026-${Math.floor(9200 + Math.random() * 8800)}`,
      buyer_org_id: orgId,
      seller_org_id: prod.seller_org_id,
      seller_company: prod.supplier_name || 'Verified Mill',
      product_id: prod.id,
      product_name: prod.product_name,
      quantity: qty,
      unit: prod.moq_unit,
      unit_price: tiered.unitPrice,
      shipping_cost: lc.freight,
      total_amount: lc.grandTotal,
      payment_model: '100% Advance Escrow',
      payment_status: 'PENDING_ADVANCE',
      advance_paid_inr: 0,
      gst_mode: lc.gstMode,
      cgst_inr: lc.cgstInr,
      sgst_inr: lc.sgstInr,
      igst_inr: lc.igstInr,
      payment_terms: '100% Advance Secured in Kapda Bazaar Escrow',
      delivery_address: String(body.delivery_address || `${actor.city || 'Mumbai'}, ${actor.state || 'Maharashtra'}`),
      order_stage: 'Awaiting 100% Advance Payment',
      timeline: [
        {
          stage: 'Direct Order Placed — Awaiting 100% Advance Escrow',
          timestamp: nowStamp(),
          actor_role: role,
          actor_name: 'Kapda Bazaar Escrow Desk',
          note: `${tiered.tierLabel} • Advance ₹${lc.grandTotal} required prior to mill production.`,
        },
      ],
    });
    await notifyOrg(
      prod.seller_org_id,
      'ORDER',
      `New Bulk Order (Advance Pending) ${order.order_number}`,
      `${tradeHandleForOrg(orgId, 'BUYER', actor.city)} placed ${qty} ${prod.moq_unit} of ${prod.product_code}. Production unlocks once 100% advance clears in Escrow.`
    );
    return { status: 201, body: { ok: true, order } };
  }

  m = path.match(/^\/orders\/([^/]+)\/reorder$/);
  if (method === 'POST' && m) {
    if (!['BUYER', 'ADMIN'].includes(role)) {
      return { status: 403, body: { ok: false, error: 'Only Buyers can reorder past orders.' } };
    }
    const old = await repo.getById('orders', m[1]);
    if (!old) return { status: 404, body: { ok: false, error: 'Order not found.' } };
    if (role !== 'ADMIN' && old.buyer_org_id !== orgId) {
      return { status: 403, body: { ok: false, error: 'Forbidden.' } };
    }
    const prod = old.product_id ? await repo.getById('products', old.product_id) : null;
    const basePrice = prod ? Number(prod.price_per_unit) : Number(old.unit_price);
    const tiered = prod ? computeTieredUnitPrice(basePrice, prod.moq_qty, old.quantity) : { unitPrice: basePrice };
    const buyerOrg = await repo.getById('organizations', old.buyer_org_id);
    const sellerOrg = await repo.getById('organizations', old.seller_org_id);
    const lc = calculateLandedCost(tiered.unitPrice, old.quantity, old.shipping_cost || 4500, 5, {
      buyerState: buyerOrg?.state || actor.state,
      sellerState: sellerOrg?.state,
    });
    const reord = await repo.insertRow('orders', {
      id: uid('ord'),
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
      payment_model: '100% Advance Escrow',
      payment_status: 'PENDING_ADVANCE',
      advance_paid_inr: 0,
      gst_mode: lc.gstMode,
      cgst_inr: lc.cgstInr,
      sgst_inr: lc.sgstInr,
      igst_inr: lc.igstInr,
      payment_terms: '100% Advance Secured in Kapda Bazaar Escrow',
      delivery_address: old.delivery_address,
      order_stage: 'Awaiting 100% Advance Payment',
      is_disputed: false,
      timeline: [
        {
          stage: `Repeat Order from ${old.order_number} — 100% Advance Pending`,
          timestamp: nowStamp(),
          actor_role: role,
          actor_name: 'Kapda Bazaar Escrow Desk',
        },
      ],
    });
    return { status: 201, body: { ok: true, order: reord } };
  }

  // --- 100% Advance Payment & Escrow Verification ---
  m = path.match(/^\/orders\/([^/]+)\/pay-advance$/);
  if (method === 'POST' && m) {
    if (!['BUYER', 'ADMIN'].includes(role)) {
      return { status: 403, body: { ok: false, error: 'Only Buyers or Admins can settle 100% advance escrow.' } };
    }
    const ord = await repo.getById('orders', m[1]);
    if (!ord) return { status: 404, body: { ok: false, error: 'Order not found.' } };
    if (role !== 'ADMIN' && ord.buyer_org_id !== orgId) {
      return { status: 403, body: { ok: false, error: 'You can only pay advance for your own organization orders.' } };
    }
    if (ord.payment_status === 'ESCROW_HELD' || ord.payment_status === 'ESCROW_RELEASED') {
      return { status: 200, body: { ok: true, order: ord, message: '100% Advance already secured in Escrow.' } };
    }

    const mode = String(body.mode || 'utr_transfer');
    const channel = String(body.payment_channel || 'NEFT / RTGS / Corporate UPI');

    if (mode === 'razorpay_verify') {
      const rzSecret = process.env.RAZORPAY_KEY_SECRET || '';
      const rzOrd = String(body.razorpay_order_id || '');
      const rzPay = String(body.razorpay_payment_id || '');
      const rzSig = String(body.razorpay_signature || '');
      if (!rzSecret || !rzOrd || !rzPay || !rzSig) {
        return { status: 400, body: { ok: false, error: 'Missing Razorpay verification parameters.' } };
      }
      const expected = crypto.createHmac('sha256', rzSecret).update(`${rzOrd}|${rzPay}`).digest('hex');
      if (expected !== rzSig) {
        return { status: 400, body: { ok: false, error: 'Invalid Razorpay signature verification.' } };
      }
      const timeline = Array.isArray(ord.timeline) ? [...ord.timeline] : [];
      timeline.push({
        stage: '100% Advance Secured in Escrow (Razorpay)',
        timestamp: nowStamp(),
        actor_role: role,
        actor_name: 'Kapda Bazaar Escrow Desk',
        note: `Verified PG Payment ${rzPay} — Mill production unlocked.`,
      });
      const updated = await repo.updateRow('orders', ord.id, {
        payment_status: 'ESCROW_HELD',
        advance_paid_inr: Number(ord.total_amount),
        advance_paid_at: new Date().toISOString(),
        payment_gateway: 'RAZORPAY',
        payment_reference: rzPay,
        order_stage: 'Production Pending',
        timeline,
        updated_at: new Date().toISOString(),
      });
      await notifyOrg(ord.seller_org_id, 'ESCROW_PAID', `100% Advance Settled: ${ord.order_number}`, `Escrow ₹${ord.total_amount} secured. You may now start mill production.`);
      await writeAudit(actor, 'ESCROW_ADVANCE_HELD', 'ORDER', ord.order_number, `Razorpay ${rzPay}`);
      return { status: 200, body: { ok: true, order: updated } };
    }

    const utr = String(body.payment_reference || '').trim().toUpperCase();
    if (utr.length < 8) {
      return { status: 400, body: { ok: false, error: 'Enter a valid Bank UTR / IMPS / Corporate UPI Transaction Reference (min 8 characters).' } };
    }
    const timeline = Array.isArray(ord.timeline) ? [...ord.timeline] : [];
    timeline.push({
      stage: '100% Advance UTR Submitted (Escrow Verification)',
      timestamp: nowStamp(),
      actor_role: role,
      actor_name: 'Kapda Bazaar Escrow Desk',
      note: `${channel} Ref: ${utr} • Amount: ₹${ord.total_amount}`,
    });
    const updated = await repo.updateRow('orders', ord.id, {
      payment_status: 'UTR_SUBMITTED',
      advance_paid_inr: Number(ord.total_amount),
      advance_paid_at: new Date().toISOString(),
      payment_gateway: channel,
      payment_reference: utr,
      order_stage: 'Escrow UTR Verification Pending',
      timeline,
      updated_at: new Date().toISOString(),
    });
    await notifyOrg('org-admin-1', 'ESCROW_UTR', `Verify 100% Advance UTR: ${ord.order_number}`, `Buyer submitted ${channel} Ref ${utr} (₹${ord.total_amount}). Confirm credit in Escrow.`);
    await writeAudit(actor, 'ESCROW_UTR_SUBMITTED', 'ORDER', ord.order_number, `${channel}: ${utr}`);
    return { status: 200, body: { ok: true, order: updated } };
  }

  m = path.match(/^\/admin\/orders\/([^/]+)\/verify-escrow$/);
  if (method === 'POST' && m) {
    if (role !== 'ADMIN') return { status: 403, body: { ok: false, error: 'Admin governance privilege required to verify escrow credit.' } };
    const ord = await repo.getById('orders', m[1]);
    if (!ord) return { status: 404, body: { ok: false, error: 'Order not found.' } };
    const timeline = Array.isArray(ord.timeline) ? [...ord.timeline] : [];
    timeline.push({
      stage: '100% Advance Confirmed in Escrow — Production Unlocked',
      timestamp: nowStamp(),
      actor_role: 'ADMIN',
      actor_name: 'Kapda Bazaar Escrow Treasury',
      note: `Verified ₹${ord.total_amount} (Ref: ${ord.payment_reference || 'Escrow Credit'})`,
    });
    const updated = await repo.updateRow('orders', ord.id, {
      payment_status: 'ESCROW_HELD',
      advance_paid_inr: Number(ord.total_amount),
      advance_paid_at: ord.advance_paid_at || new Date().toISOString(),
      order_stage: ['Awaiting 100% Advance Payment', 'Escrow UTR Verification Pending'].includes(ord.order_stage)
        ? 'Production Pending'
        : ord.order_stage,
      timeline,
      updated_at: new Date().toISOString(),
    });
    await notifyOrg(ord.seller_org_id, 'ESCROW_PAID', `100% Advance Verified: ${ord.order_number}`, `Escrow ₹${ord.total_amount} is secured. Mill production & QA can begin now.`);
    await notifyOrg(ord.buyer_org_id, 'ESCROW_PAID', `Escrow Advance Verified: ${ord.order_number}`, `100% Advance payment verified in Escrow. Mill production unlocked.`);
    await writeAudit(actor, 'ESCROW_VERIFIED_HELD', 'ORDER', ord.order_number, `Verified ₹${ord.total_amount}`);
    return { status: 200, body: { ok: true, order: updated } };
  }

  m = path.match(/^\/admin\/orders\/([^/]+)\/release-escrow$/);
  if (method === 'POST' && m) {
    if (role !== 'ADMIN') return { status: 403, body: { ok: false, error: 'Admin privilege required.' } };
    const ord = await repo.getById('orders', m[1]);
    if (!ord) return { status: 404, body: { ok: false, error: 'Order not found.' } };
    if (ord.payment_status !== 'ESCROW_HELD') {
      return { status: 400, body: { ok: false, error: 'Order must be in ESCROW_HELD state before releasing mill payout.' } };
    }
    const timeline = Array.isArray(ord.timeline) ? [...ord.timeline] : [];
    timeline.push({
      stage: 'Escrow Payout Released to Mill',
      timestamp: nowStamp(),
      actor_role: 'ADMIN',
      actor_name: 'Kapda Bazaar Escrow Treasury',
      note: 'Settlement released upon completed delivery & QA verification.',
    });
    const updated = await repo.updateRow('orders', ord.id, {
      payment_status: 'ESCROW_RELEASED',
      escrow_released_at: new Date().toISOString(),
      timeline,
      updated_at: new Date().toISOString(),
    });
    await notifyOrg(ord.seller_org_id, 'ESCROW_RELEASED', `Payout Released: ${ord.order_number}`, `Escrow settlement released for ${ord.order_number}.`);
    await writeAudit(actor, 'ESCROW_RELEASED', 'ORDER', ord.order_number, `Released ₹${ord.total_amount}`);
    return { status: 200, body: { ok: true, order: updated } };
  }

  // --- Dispatch & Auto-Create Shipment ---
  m = path.match(/^\/orders\/([^/]+)\/dispatch$/);
  if (method === 'POST' && m) {
    if (!['SELLER', 'ADMIN'].includes(role)) {
      return { status: 403, body: { ok: false, error: 'Only Mill Sellers or Admins can dispatch shipments.' } };
    }
    const cleanChk = checkCleanTextFields([['Dispatch Note', body.note], ['Carrier Name', body.carrier]]);
    if (!cleanChk.ok) return { status: cleanChk.status, body: cleanChk.body };
    const ord = await repo.getById('orders', m[1]);
    if (!ord) return { status: 404, body: { ok: false, error: 'Order not found.' } };
    if (role === 'SELLER' && ord.seller_org_id !== orgId) {
      return { status: 403, body: { ok: false, error: 'Sellers can only dispatch their own mill orders.' } };
    }
    if (ord.payment_status !== 'ESCROW_HELD' && ord.payment_status !== 'ESCROW_RELEASED') {
      return {
        status: 403,
        body: {
          ok: false,
          error_code: 'ESCROW_PAYMENT_REQUIRED',
          error: '100% Advance payment must be verified in Kapda Bazaar Escrow before mill dispatch.',
        },
      };
    }
    const lrNum = String(body.lr_number || `LR-KB-${Math.floor(100000 + Math.random() * 899999)}`).trim().toUpperCase();
    const vehicleNo = String(body.vehicle_number || '').trim().toUpperCase();
    const ewayBill = String(body.eway_bill_number || '').trim().toUpperCase();
    if (Number(ord.total_amount || 0) >= 50000 && !ewayBill) {
      return { status: 400, body: { ok: false, error: 'GST E-Way Bill Number is mandatory for consignments >= ₹50,000.' } };
    }
    const sellerOrg = await repo.getById('organizations', ord.seller_org_id);
    const buyerOrg = await repo.getById('organizations', ord.buyer_org_id);
    const originCity = `${sellerOrg?.city || actor.city || 'Surat'}, ${sellerOrg?.state || actor.state || 'Gujarat'}`;
    const destCity = `${buyerOrg?.city || 'Mumbai'}, ${buyerOrg?.state || 'Maharashtra'}`;
    const estDays = Math.max(1, Number(body.estimated_days || 4));
    const etaStr = new Date(Date.now() + estDays * 86400000).toISOString().slice(0, 10);
    const logisticsOrgId = String(body.logistics_org_id || 'org-logistics-1');

    const shp = await repo.insertRow('shipments', {
      id: uid('shp'),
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
      carrier: String(body.carrier || 'Kapda Freight Express Partner'),
      assignment_status: 'PICKUP_SCHEDULED',
      vehicle_number: vehicleNo || 'TBD at Mill Gate',
      rolls_count: body.rolls_count ? Number(body.rolls_count) : Math.max(1, Math.round(Number(ord.quantity || 100) / 50)),
      net_weight_kg: body.net_weight_kg ? Number(body.net_weight_kg) : Number(ord.quantity || 100),
      estimated_delivery_at: etaStr,
      is_delayed: false,
      progress_pct: 30,
      current_location: `${originCity} — Dispatch Manifest Created`,
      events: [
        {
          id: uid('ev'),
          status: 'PICKUP_SCHEDULED',
          checkpoint: originCity,
          timestamp: nowStamp(),
          actor: 'Mill Dispatch Desk',
          note: `LR ${lrNum}${ewayBill ? ` • E-Way ${ewayBill}` : ''}${vehicleNo ? ` • Truck ${vehicleNo}` : ''}`,
        },
      ],
    });

    const timeline = Array.isArray(ord.timeline) ? [...ord.timeline] : [];
    timeline.push({
      stage: 'Handed Over to Logistics',
      timestamp: nowStamp(),
      actor_role: role,
      actor_name: 'Mill Dispatch Desk',
      note: `Shipment ${shp.shipment_number} • LR ${lrNum} • ETA ${etaStr}`,
    });
    const updatedOrder = await repo.updateRow('orders', ord.id, {
      order_stage: 'Handed Over to Logistics',
      timeline,
      updated_at: new Date().toISOString(),
    });
    await notifyOrg(logisticsOrgId, 'SHIPMENT', `New Pickup Assigned: ${shp.shipment_number}`, `Pickup ${ord.order_number} from ${originCity} -> ${destCity}.`);
    await notifyOrg(ord.buyer_org_id, 'SHIPMENT', `Order Dispatched: ${ord.order_number}`, `Shipment ${shp.shipment_number} (LR: ${lrNum}) scheduled. ETA: ${etaStr}.`);
    return { status: 201, body: { ok: true, order: updatedOrder, shipment: shp } };
  }

  // --- Authenticated Order & Shipment Live Tracker ---
  if (method === 'GET' && path === '/orders/track') {
    const q = String(searchParams.get('q') || body?.q || '').trim().toUpperCase();
    if (!q) return { status: 400, body: { ok: false, error: 'Order number or Shipment/LR number is required.' } };
    const snap = await repo.loadRawSnapshot(true);
    const matchedOrd = (snap.orders || []).find(
      (o) =>
        o.id.toUpperCase() === q ||
        String(o.order_number || '').toUpperCase() === q
    ) || (() => {
      const sh = (snap.shipments || []).find(
        (s) =>
          String(s.shipment_number || '').toUpperCase() === q ||
          String(s.tracking_reference || '').toUpperCase() === q ||
          String(s.lr_number || '').toUpperCase() === q
      );
      return sh ? (snap.orders || []).find((o) => o.id === sh.order_id) : null;
    })();
    if (!matchedOrd) return { status: 404, body: { ok: false, error: `No order or shipment matched "${q}".` } };
    const sh = (snap.shipments || []).find((s) => s.order_id === matchedOrd.id) || null;
    if (
      role !== 'ADMIN' &&
      matchedOrd.buyer_org_id !== orgId &&
      matchedOrd.seller_org_id !== orgId &&
      sh?.logistics_org_id !== orgId
    ) {
      return { status: 403, body: { ok: false, error: 'Access denied: Order belongs to another enterprise organization.' } };
    }
    const batch = (snap.batches || []).find((b) => b.order_id === matchedOrd.id) || null;
    const insp = (snap.inspections || []).find((i) => i.order_id === matchedOrd.id) || null;
    return {
      status: 200,
      body: {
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
      },
    };
  }

  m = path.match(/^\/orders\/([^/]+)\/stage$/);
  if (method === 'PATCH' && m) {
    const nextStage = String(body.order_stage || '');
    const perm = checkOrderStagePermission(role, nextStage);
    if (!perm.ok) {
      return { status: perm.status, body: { ok: false, error: perm.error } };
    }
    const ord = await repo.getById('orders', m[1]);
    if (!ord) return { status: 404, body: { ok: false, error: 'Order not found.' } };
    if (role === 'BUYER' && ord.buyer_org_id !== orgId) {
      return { status: 403, body: { ok: false, error: 'Forbidden.' } };
    }
    if (role === 'SELLER' && ord.seller_org_id !== orgId) {
      return { status: 403, body: { ok: false, error: 'Sellers can only advance their own mill orders.' } };
    }
    if (
      role === 'SELLER' &&
      ESCROW_LOCKED_STAGES.includes(nextStage) &&
      ord.payment_status &&
      !['ESCROW_HELD', 'ESCROW_RELEASED'].includes(ord.payment_status)
    ) {
      return {
        status: 403,
        body: {
          ok: false,
          error_code: 'ESCROW_PAYMENT_REQUIRED',
          error: '100% Advance payment must be verified in Kapda Bazaar Escrow before starting production or dispatch.',
        },
      };
    }

    // Auto-provision Batch, Lot & 4-Point Inspection when production starts so traceability stays 100% connected
    if (role === 'SELLER' && ['Production Started', 'Production In Progress', 'Quality Inspection'].includes(nextStage)) {
      const snap = await repo.loadRawSnapshot(true);
      let batch = (snap.batches || []).find((b) => b.order_id === ord.id);
      if (!batch) {
        batch = await repo.insertRow('batches', {
          id: uid('bat'),
          batch_code: `BATCH-KB-${Math.floor(1000 + Math.random() * 8999)}`,
          order_id: ord.id,
          product_id: ord.product_id,
          seller_org_id: ord.seller_org_id,
          raw_material_origin: 'Certified Mill Ring/Knitting Line',
          spinning_mill_ref: `SPIN-${Math.floor(100 + Math.random() * 899)}`,
          weaving_knitting_ref: `LOOM-${Math.floor(100 + Math.random() * 899)}`,
          dyeing_processing_ref: 'Auto Soft-Flow VAT',
        });
        const lot = await repo.insertRow('lots', {
          id: uid('lot'),
          lot_code: `LOT-${Math.floor(1000 + Math.random() * 8999)}`,
          batch_id: batch.id,
          shade_family: 'Mill Master Shade',
          delta_e_value: 0.42,
          rolls_count: Math.max(1, Math.round(Number(ord.quantity || 100) / 50)),
          net_weight_kg: Number(ord.quantity || 100),
        });
        await repo.insertRow('inspections', {
          id: uid('ins'),
          inspection_number: `INS-2026-${Math.floor(100 + Math.random() * 899)}`,
          report_number: `QC-KB-${Math.floor(1000 + Math.random() * 8999)}`,
          order_id: ord.id,
          batch_id: batch.id,
          lot_id: lot.id,
          inspector_org_id: 'org-insp-1',
          method: 'ASTM D5430 4-Point Inspection',
          status: 'ASSIGNED',
        });
        await notifyOrg('org-insp-1', 'INSPECTION', `New 4-Point QA Assigned: ${ord.order_number}`, `Batch ${batch.batch_code} ready for inspection scheduling.`);
      }
    }

    const timeline = Array.isArray(ord.timeline) ? [...ord.timeline] : [];
    timeline.push({
      stage: nextStage,
      timestamp: nowStamp(),
      actor_role: role,
      actor_name: role === 'ADMIN' ? actor.full_name : tradeHandleForOrg(orgId, role),
      note: body.note ? String(body.note) : '',
    });
    const updated = await repo.updateRow('orders', ord.id, {
      order_stage: nextStage,
      timeline,
      updated_at: new Date().toISOString(),
    });
    return { status: 200, body: { ok: true, order: updated } };
  }

  // --- Verified Post-Order Review ---
  m = path.match(/^\/orders\/([^/]+)\/review$/);
  if (method === 'POST' && m) {
    if (!['BUYER', 'ADMIN'].includes(role)) {
      return { status: 403, body: { ok: false, error: 'Only Buyers can submit verified mill reviews.' } };
    }
    const cleanChk = checkCleanTextFields([['Review Comment', body.comment]]);
    if (!cleanChk.ok) return { status: cleanChk.status, body: cleanChk.body };
    const ord = await repo.getById('orders', m[1]);
    if (!ord) return { status: 404, body: { ok: false, error: 'Order not found.' } };
    if (role !== 'ADMIN' && ord.buyer_org_id !== orgId) {
      return { status: 403, body: { ok: false, error: 'You can only review your own completed orders.' } };
    }
    if (!['Delivered', 'Completed'].includes(ord.order_stage)) {
      return { status: 400, body: { ok: false, error: 'Verified reviews can only be submitted after order delivery.' } };
    }
    const comment = String(body.comment || '').trim();
    if (comment.length < 10) {
      return { status: 400, body: { ok: false, error: 'Please write at least 10 characters describing quality & SLA.' } };
    }
    const clamp5 = (n) => Math.max(1, Math.min(5, Number(n || 5)));
    const qR = clamp5(body.quality_rating || body.rating);
    const dR = clamp5(body.delivery_rating || body.rating);
    const sR = clamp5(body.spec_accuracy_rating || body.rating);
    const overall = Math.round(((qR + dR + sR) / 3) * 10) / 10;

    const review = await repo.insertRow('order_reviews', {
      id: uid('rev'),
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
    const snap = await repo.loadRawSnapshot(true);
    const sellerRevs = (snap.order_reviews || []).filter((r) => r.seller_org_id === ord.seller_org_id);
    if (sellerRevs.length > 0) {
      const avg = Math.round((sellerRevs.reduce((a, b) => a + Number(b.rating || 5), 0) / sellerRevs.length) * 10) / 10;
      await repo.updateRow('organizations', ord.seller_org_id, { rating: avg });
    }
    return { status: 201, body: { ok: true, review } };
  }

  m = path.match(/^\/orders\/([^/]+)\/dispute$/);
  if (method === 'POST' && m) {
    const cleanChk = checkCleanTextFields([['Dispute Reason', body.dispute_reason || body.reason]]);
    if (!cleanChk.ok) return { status: cleanChk.status, body: cleanChk.body };
    const ord = await repo.getById('orders', m[1]);
    if (!ord) return { status: 404, body: { ok: false, error: 'Order not found.' } };
    if (role !== 'ADMIN' && ord.buyer_org_id !== orgId && ord.seller_org_id !== orgId) {
      return { status: 403, body: { ok: false, error: 'Forbidden.' } };
    }
    const reason = String(body.dispute_reason || body.reason || 'Quality / SLA discrepancy');
    const updated = await repo.updateRow('orders', ord.id, {
      is_disputed: true,
      dispute_reason: reason,
      updated_at: new Date().toISOString(),
    });
    await writeAudit(actor, 'ORDER_DISPUTED', 'ORDER', ord.order_number, reason);
    return { status: 200, body: { ok: true, order: updated } };
  }

  // --- Seller Products & Inventory ---
  if (method === 'POST' && path === '/products') {
    if (!['SELLER', 'ADMIN'].includes(role)) {
      return { status: 403, body: { ok: false, error: 'Only Sellers or Admins can publish mill lots.' } };
    }
    const cleanChk = checkCleanTextFields([
      ['Product Name', body.product_name],
      ['Description', body.description],
    ]);
    if (!cleanChk.ok) return { status: cleanChk.status, body: cleanChk.body };
    const moq = Math.max(1, Number(body.moq_qty || 1500));
    const unit = String(body.moq_unit || 'Meters').trim() || 'Meters';
    const availQty =
      body.available_stock_qty !== undefined && body.available_stock_qty !== ''
        ? Math.max(0, Number(body.available_stock_qty))
        : moq * 6;
    const pid = uid('prod');
    const pcode = `KB-LOT-${Math.floor(900 + Math.random() * 8900)}`;
    const product = await repo.insertRow('products', {
      id: pid,
      product_code: pcode,
      image_id: String(body.image_id || pickImageIdForProduct(body.parent_group, body.subcategory)),
      seller_org_id: orgId,
      seller_id: actor.id,
      supplier_name: actor.company_name || 'Verified Textile Mill',
      category_id: body.category_id || 'cat-51',
      product_name: String(body.product_name || 'Custom Mill Lot'),
      parent_group: String(body.parent_group || 'Fabric'),
      subcategory: String(body.subcategory || 'Poplin / Shirting Fabric'),
      composition: String(body.composition || '100% Cotton'),
      gsm: body.gsm ? Number(body.gsm) : null,
      yarn_count: body.yarn_count ? String(body.yarn_count) : null,
      finish: String(body.finish || 'Mill Standard Finish'),
      colour: body.colour ? String(body.colour) : null,
      price_per_unit: Math.max(1, Number(body.price_per_unit || 190)),
      moq_qty: moq,
      moq_unit: unit,
      manufacturing_location: String(body.manufacturing_location || (actor.city ? `${actor.city}, ${actor.state || 'India'}` : 'Surat, Gujarat')),
      lead_time_days: Math.max(1, Number(body.lead_time_days || 10)),
      certifications: Array.isArray(body.certifications) && body.certifications.length ? body.certifications : (actor.certifications || ['ISO 9001:2015']),
      applications: [String(body.parent_group || 'Fabric'), String(body.subcategory || 'Mill Lot'), 'Commercial & Export Production'],
      description: String(body.description || `${String(body.product_name || 'Custom Mill Lot')} manufactured under 4-Point inspection tolerances.`),
      quality_score: Number(actor.quality_score || 4.8),
      stock_status: availQty > 0 ? 'IN_STOCK' : 'PRODUCTION_ORDER',
      moderation_status: 'PUBLISHED',
      listing_status: 'ACTIVE',
      is_demo: false,
    });
    const inv = await repo.insertRow('inventory', {
      id: uid('inv'),
      product_id: pid,
      seller_org_id: orgId,
      available_stock_qty: availQty,
      reserved_stock_qty: 0,
      monthly_production_capacity: Math.max(moq * 4, availQty * 2),
      unit,
      warehouse_location: String(body.warehouse_location || `${actor.city || 'Mill'} Warehouse`),
      batch_age_days: 1,
    });
    return { status: 201, body: { ok: true, product: { ...product, available_qty: inv.available_stock_qty }, inventory: inv } };
  }

  m = path.match(/^\/products\/([^/]+)$/);
  if (method === 'PATCH' && m) {
    const prod = await repo.getById('products', m[1]);
    if (!prod) return { status: 404, body: { ok: false, error: 'Product not found.' } };
    if (role !== 'ADMIN' && (role !== 'SELLER' || prod.seller_org_id !== orgId)) {
      return { status: 403, body: { ok: false, error: 'You can only edit your own mill products.' } };
    }
    const patch = {
      product_name: body.product_name !== undefined ? String(body.product_name) : prod.product_name,
      composition: body.composition !== undefined ? String(body.composition) : prod.composition,
      finish: body.finish !== undefined ? String(body.finish) : prod.finish,
      gsm: body.gsm !== undefined && body.gsm !== '' ? Number(body.gsm) : prod.gsm,
      price_per_unit: body.price_per_unit !== undefined ? Number(body.price_per_unit) : prod.price_per_unit,
      moq_qty: body.moq_qty !== undefined ? Number(body.moq_qty) : prod.moq_qty,
      lead_time_days: body.lead_time_days !== undefined ? Number(body.lead_time_days) : prod.lead_time_days,
      updated_at: new Date().toISOString(),
    };
    const updated = await repo.updateRow('products', prod.id, patch);
    return { status: 200, body: { ok: true, product: updated } };
  }

  m = path.match(/^\/products\/([^/]+)\/toggle-status$/);
  if (method === 'POST' && m) {
    const prod = await repo.getById('products', m[1]);
    if (!prod) return { status: 404, body: { ok: false, error: 'Product not found.' } };
    if (role !== 'ADMIN' && (role !== 'SELLER' || prod.seller_org_id !== orgId)) {
      return { status: 403, body: { ok: false, error: 'Forbidden.' } };
    }
    const nextMod = prod.moderation_status === 'PUBLISHED' ? 'DRAFT' : 'PUBLISHED';
    const updated = await repo.updateRow('products', prod.id, {
      moderation_status: nextMod,
      listing_status: nextMod === 'PUBLISHED' ? 'ACTIVE' : 'DRAFT',
      updated_at: new Date().toISOString(),
    });
    return { status: 200, body: { ok: true, product: updated } };
  }

  m = path.match(/^\/inventory\/([^/]+)$/);
  if (method === 'PATCH' && m) {
    const inv = await repo.getById('inventory', m[1]);
    if (!inv) return { status: 404, body: { ok: false, error: 'Inventory record not found.' } };
    if (role !== 'ADMIN' && (role !== 'SELLER' || inv.seller_org_id !== orgId)) {
      return { status: 403, body: { ok: false, error: 'Confidential inventory is restricted to its owning supplier.' } };
    }
    const nextQty =
      body.available_stock_qty !== undefined
        ? Number(body.available_stock_qty)
        : Number(inv.available_stock_qty || 0) + Number(body.delta ?? 500);
    const updated = await repo.updateRow('inventory', inv.id, {
      available_stock_qty: Math.max(0, nextQty),
      updated_at: new Date().toISOString(),
    });
    await repo.updateRow('products', inv.product_id, {
      stock_status: nextQty > 0 ? 'IN_STOCK' : 'PRODUCTION_ORDER',
    });
    return { status: 200, body: { ok: true, inventory: updated } };
  }

  // --- Logistics ---
  m = path.match(/^\/shipments\/([^/]+)\/status$/);
  if (method === 'PATCH' && m) {
    if (!['LOGISTICS', 'ADMIN'].includes(role)) {
      return { status: 403, body: { ok: false, error: 'LOGISTICS or ADMIN role required.' } };
    }
    const sh = await repo.getById('shipments', m[1]);
    if (!sh) return { status: 404, body: { ok: false, error: 'Shipment not found.' } };
    if (role === 'LOGISTICS' && sh.logistics_org_id !== orgId) {
      return { status: 403, body: { ok: false, error: 'Logistics provider can only manage assigned shipments.' } };
    }
    const nextSt = String(body.status || 'IN_TRANSIT');
    const events = Array.isArray(sh.events) ? [...sh.events] : [];
    const checkpoint =
      String(body.checkpoint || '').trim() ||
      (nextSt === 'DELIVERED' ? sh.destination_city : 'Regional Freight Corridor Hub');
    const note =
      String(body.note || '').trim() ||
      (nextSt === 'DELIVERED'
        ? 'Signed Proof of Delivery (POD) recorded & moisture seal verified.'
        : `Shipment transitioned to ${nextSt}.`);
    const podRef = body.pod_reference ? String(body.pod_reference).trim() : sh.pod_reference;
    const progressMap = {
      ACCEPTED: 20,
      PICKUP_SCHEDULED: 30,
      PICKED_UP: 50,
      IN_TRANSIT: Math.min(90, Math.max(65, Number(sh.progress_pct || 55) + 15)),
      DELIVERED: 100,
    };
    const nextProgress = body.progress_pct !== undefined ? Number(body.progress_pct) : (progressMap[nextSt] ?? 65);
    events.push({
      id: uid('ev'),
      status: nextSt,
      checkpoint,
      timestamp: nowStamp(),
      actor: 'Logistics Operations Desk',
      note: podRef ? `${note} (POD: ${podRef})` : note,
    });
    const updated = await repo.updateRow('shipments', sh.id, {
      assignment_status: nextSt,
      progress_pct: nextProgress,
      pod_reference: podRef || null,
      current_location: `${checkpoint} — ${note}`,
      events,
      updated_at: new Date().toISOString(),
    });
    const ord = await repo.getById('orders', sh.order_id);
    if (ord) {
      const ordTl = Array.isArray(ord.timeline) ? [...ord.timeline] : [];
      ordTl.push({
        stage: nextSt === 'DELIVERED' ? 'Delivered' : `Logistics: ${nextSt} (${checkpoint})`,
        timestamp: nowStamp(),
        actor_role: role,
        actor_name: 'Kapda Freight Network',
        note,
      });
      await repo.updateRow('orders', sh.order_id, {
        order_stage: nextSt === 'DELIVERED' ? 'Delivered' : (nextSt === 'IN_TRANSIT' ? 'In Transit' : ord.order_stage),
        timeline: ordTl,
        updated_at: new Date().toISOString(),
      });
    }
    return { status: 200, body: { ok: true, shipment: updated } };
  }

  m = path.match(/^\/shipments\/([^/]+)\/toggle-delay$/);
  if (method === 'POST' && m) {
    if (!['LOGISTICS', 'ADMIN'].includes(role)) {
      return { status: 403, body: { ok: false, error: 'LOGISTICS or ADMIN role required.' } };
    }
    const sh = await repo.getById('shipments', m[1]);
    if (!sh) return { status: 404, body: { ok: false, error: 'Shipment not found.' } };
    if (role === 'LOGISTICS' && sh.logistics_org_id !== orgId) {
      return { status: 403, body: { ok: false, error: 'Forbidden.' } };
    }
    const updated = await repo.updateRow('shipments', sh.id, { is_delayed: !sh.is_delayed });
    return { status: 200, body: { ok: true, shipment: updated } };
  }

  // --- Quality Inspector ---
  m = path.match(/^\/inspections\/([^/]+)\/accept$/);
  if (method === 'POST' && m) {
    if (!['INSPECTOR', 'ADMIN'].includes(role)) {
      return { status: 403, body: { ok: false, error: 'INSPECTOR or ADMIN role required.' } };
    }
    const insp = await repo.getById('inspections', m[1]);
    if (!insp) return { status: 404, body: { ok: false, error: 'Inspection not found.' } };
    if (role === 'INSPECTOR' && insp.inspector_org_id !== orgId) {
      return { status: 403, body: { ok: false, error: 'Inspector can only accept assigned inspections.' } };
    }
    const updated = await repo.updateRow('inspections', insp.id, { status: 'IN_PROGRESS' });
    return { status: 200, body: { ok: true, inspection: updated } };
  }

  m = path.match(/^\/inspections\/([^/]+)\/submit$/);
  if (method === 'POST' && m) {
    if (!['INSPECTOR', 'ADMIN'].includes(role)) {
      return { status: 403, body: { ok: false, error: 'INSPECTOR or ADMIN role required.' } };
    }
    const insp = await repo.getById('inspections', m[1]);
    if (!insp) return { status: 404, body: { ok: false, error: 'Inspection not found.' } };
    if (role === 'INSPECTOR' && insp.inspector_org_id !== orgId) {
      return { status: 403, body: { ok: false, error: 'Quality Inspector can only submit assigned inspections.' } };
    }
    const nextStatus = String(body.status || 'APPROVED');
    const remarks = String(body.remarks || body.defect_records || '');
    const updated = await repo.updateRow('inspections', insp.id, {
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
      colour_consistency_grade:
        body.colour_consistency_grade || insp.colour_consistency_grade,
      defect_records: remarks,
      status: nextStatus,
      inspected_at: nowStamp(),
    });
    await writeAudit(actor, `QA_${nextStatus.toUpperCase()}`, 'INSPECTION', insp.report_number || insp.id, remarks);
    return { status: 200, body: { ok: true, inspection: updated } };
  }

  // --- Admin Governance ---
  m = path.match(/^\/admin\/verifications\/([^/]+)$/);
  if (method === 'POST' && m) {
    if (role !== 'ADMIN') {
      return { status: 403, body: { ok: false, error: 'ADMIN_FORBIDDEN: Admin governance privilege required.' } };
    }
    const targetOrgId = m[1];
    const decision = String(body.decision || 'Verified');
    const reason = String(
      body.reason || `Admin decision (${decision}) recorded after GSTIN & Mill document review.`
    );
    await repo.updateRow('organizations', targetOrgId, {
      verification_status: decision,
      updated_at: new Date().toISOString(),
    });
    await repo.updateManyByField('users', 'organization_id', targetOrgId, {
      verification_status: decision,
    });
    await repo.updateManyByField('business_verification', 'organization_id', targetOrgId, {
      status: decision,
      admin_reviewer_id: actor.id,
      admin_decision_reason: reason,
      updated_at: new Date().toISOString(),
    });
    await writeAudit(
      actor,
      `VERIFICATION_${decision.toUpperCase().replace(/\s+/g, '_')}`,
      'ORGANIZATION',
      targetOrgId,
      reason
    );
    return { status: 200, body: { ok: true, organization_id: targetOrgId, status: decision } };
  }

  m = path.match(/^\/admin\/users\/([^/]+)\/toggle-status$/);
  if (method === 'POST' && m) {
    if (role !== 'ADMIN') {
      return { status: 403, body: { ok: false, error: 'Admin privilege required.' } };
    }
    const target = await repo.getById('users', m[1]);
    if (!target) return { status: 404, body: { ok: false, error: 'User not found.' } };
    const nextStatus = target.account_status === 'SUSPENDED' ? 'ACTIVE' : 'SUSPENDED';
    const updated = await repo.updateRow('users', target.id, { account_status: nextStatus });
    await writeAudit(
      actor,
      `USER_${nextStatus}`,
      'USER',
      target.id,
      `Changed account status for ${target.email} to ${nextStatus}`
    );
    return { status: 200, body: { ok: true, user: sanitizeUserForClient(updated) } };
  }

  if (method === 'POST' && path === '/admin/categories') {
    if (role !== 'ADMIN') {
      return { status: 403, body: { ok: false, error: 'Admin privilege required.' } };
    }
    const group = String(body.parent_group || 'Fabric').trim();
    const cname = String(body.category_name || '').trim();
    if (!cname) return { status: 400, body: { ok: false, error: 'Category name is required.' } };
    const baseSlug = cname.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'category';
    const cat = await repo.insertRow('product_categories', {
      id: uid('cat'),
      parent_group: group,
      category_name: cname,
      slug: `${baseSlug}-${crypto.randomBytes(2).toString('hex')}`,
      applicable_specs: ['composition', 'gsm', 'yarn_count', 'width', 'finish', 'colour', 'moq'],
      description: `Verified B2B ${cname} listings under ${group}.`,
    });
    await writeAudit(actor, 'CATEGORY_ADDED', 'CATEGORY', cat.id, `Added ${cname} under ${group}`);
    return { status: 201, body: { ok: true, category: cat } };
  }

  m = path.match(/^\/admin\/products\/([^/]+)\/moderate$/);
  if (method === 'POST' && m) {
    if (role !== 'ADMIN') {
      return { status: 403, body: { ok: false, error: 'Admin privilege required.' } };
    }
    const nextSt = String(body.status || 'PUBLISHED');
    const updated = await repo.updateRow('products', m[1], {
      moderation_status: nextSt,
      listing_status: nextSt === 'PUBLISHED' ? 'ACTIVE' : 'REJECTED',
      updated_at: new Date().toISOString(),
    });
    if (!updated) return { status: 404, body: { ok: false, error: 'Product not found.' } };
    await writeAudit(actor, `PRODUCT_${nextSt}`, 'PRODUCT', updated.id, `Product ${updated.product_code} moderated to ${nextSt}`);
    return { status: 200, body: { ok: true, product: updated } };
  }

  m = path.match(/^\/admin\/orders\/([^/]+)\/resolve-dispute$/);
  if (method === 'POST' && m) {
    if (role !== 'ADMIN') {
      return { status: 403, body: { ok: false, error: 'Admin privilege required.' } };
    }
    const ord = await repo.getById('orders', m[1]);
    if (!ord) return { status: 404, body: { ok: false, error: 'Order not found.' } };
    const updated = await repo.updateRow('orders', ord.id, {
      is_disputed: false,
      dispute_reason: null,
      order_stage: 'Completed',
      updated_at: new Date().toISOString(),
    });
    await writeAudit(actor, 'DISPUTE_RESOLVED', 'ORDER', ord.order_number, 'Admin investigated QA & shipment logs and resolved dispute.');
    return { status: 200, body: { ok: true, order: updated } };
  }

  // --- Messages, Documents Upload/Signed Download, Notifications, Profile & Preferences ---
  if (method === 'POST' && path === '/documents/upload') {
    const title = String(body.doc_title || body.file_name || '').trim();
    const fileName = String(body.file_name || title || 'document.pdf').replace(/[^a-zA-Z0-9._-]/g, '_');
    const contentBase64 = String(body.content_base64 || '');
    const mimeType = String(body.mime_type || 'application/pdf');
    const category = String(body.doc_category || 'COMPLIANCE_DOC');
    const visScope = String(body.visibility_scope || 'ORG_AND_ADMIN');
    const linkedEntityId = String(body.linked_entity_id || orgId);
    if (!title) return { status: 400, body: { ok: false, error: 'Document title is required.' } };
    const cleanChk = checkCleanTextFields([['Document Title', title]]);
    if (!cleanChk.ok) return { status: cleanChk.status, body: cleanChk.body };

    const docId = uid('doc');
    let storagePath = null;
    if (contentBase64 && adminClient) {
      const pure = contentBase64.includes(',') ? contentBase64.split(',').pop() : contentBase64;
      const buf = Buffer.from(pure, 'base64');
      if (buf.byteLength > 4 * 1024 * 1024) {
        return { status: 400, body: { ok: false, error: 'File size exceeds 4 MB upload limit.' } };
      }
      storagePath = `${orgId}/${docId}-${fileName}`;
      const { error: upErr } = await adminClient.storage
        .from('kapda-trade-docs')
        .upload(storagePath, buf, { contentType: mimeType, upsert: true });
      if (upErr) {
        return { status: 500, body: { ok: false, error: `Storage upload failed: ${upErr.message}` } };
      }
    }
    const doc = await repo.insertRow('business_documents', {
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
    return { status: 201, body: { ok: true, document: doc } };
  }

  m = path.match(/^\/documents\/([^/]+)\/download$/);
  if (method === 'GET' && m) {
    const doc = await repo.getById('business_documents', m[1]);
    if (!doc) return { status: 404, body: { ok: false, error: 'Document not found.' } };
    let orderPartyAllowed = false;
    if (doc.visibility_scope === 'ORDER_PARTIES' && doc.linked_entity_id) {
      const ord = await repo.getById('orders', doc.linked_entity_id);
      orderPartyAllowed = Boolean(ord && (ord.buyer_org_id === orgId || ord.seller_org_id === orgId));
    }
    const allowed =
      role === 'ADMIN' ||
      doc.visibility_scope === 'PUBLIC_VERIFIED' ||
      doc.organization_id === orgId ||
      orderPartyAllowed;
    if (!allowed) return { status: 403, body: { ok: false, error: 'Forbidden to access this trade document.' } };
    if (!doc.storage_path || !adminClient) {
      return { status: 404, body: { ok: false, error: 'No binary file uploaded for this metadata record yet.' } };
    }
    const { data, error } = await adminClient.storage
      .from('kapda-trade-docs')
      .createSignedUrl(doc.storage_path, 120);
    if (error || !data?.signedUrl) {
      return { status: 500, body: { ok: false, error: error?.message || 'Failed creating signed URL.' } };
    }
    return { status: 200, body: { ok: true, signed_url: data.signedUrl, file_name: doc.file_name } };
  }

  if (method === 'POST' && path === '/notifications/read') {
    await repo.updateManyByField('notifications', 'recipient_org_id', orgId, { is_read: true });
    return { status: 200, body: { ok: true } };
  }

  if (method === 'POST' && path === '/messages') {
    const recOrg = String(body.recipient_org_id || '');
    const subj = String(body.subject || 'Trade Message');
    const msgBody = String(body.body || '').trim();
    if (!recOrg || !msgBody) {
      return { status: 400, body: { ok: false, error: 'Recipient organization and message body required.' } };
    }
    const cleanChk = checkCleanTextFields([
      ['Subject', subj],
      ['Message', msgBody],
    ]);
    if (!cleanChk.ok) return { status: cleanChk.status, body: cleanChk.body };
    const msg = await repo.insertRow('messages', {
      id: uid('msg'),
      thread_context_type: String(body.thread_context_type || 'RFQ'),
      thread_context_id: String(body.thread_context_id || 'GENERAL'),
      sender_user_id: actor.id,
      sender_org_id: orgId,
      recipient_org_id: recOrg,
      subject: subj,
      body: msgBody,
      is_read: false,
    });
    return { status: 201, body: { ok: true, message: msg } };
  }

  if (method === 'PATCH' && path === '/profile') {
    const nowIso = new Date().toISOString();
    const userPatch = { updated_at: nowIso };
    const orgPatch = { updated_at: nowIso };
    const mfgPatch = {};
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
    const updatedUser = await repo.updateRow('users', actor.id, userPatch);
    await repo.updateRow('organizations', orgId, orgPatch);
    if (role === 'SELLER' && Object.keys(mfgPatch).length > 0) {
      await repo.updateManyByField('manufacturing_capabilities', 'seller_org_id', orgId, mfgPatch);
    }
    if (body.doc_title && String(body.doc_title).trim()) {
      await repo.insertRow('business_documents', {
        id: uid('doc'),
        organization_id: orgId,
        uploaded_by_user_id: actor.id,
        doc_category: 'COMPLIANCE_DOC',
        doc_title: String(body.doc_title).trim(),
        file_name: String(body.doc_title).trim(),
        visibility_scope: 'ORG_AND_ADMIN',
        linked_entity_id: orgId,
      });
    }
    return { status: 200, body: { ok: true, user: sanitizeUserForClient(updatedUser) } };
  }

  if (method === 'PATCH' && path === '/preferences') {
    const patch = {};
    if (Array.isArray(body.compare_materials_list)) {
      patch.compare_materials_list = body.compare_materials_list.slice(0, 6).map(String);
    }
    if (Array.isArray(body.sourcing_list)) {
      patch.sourcing_list = body.sourcing_list.slice(0, 50).map(String);
    }
    const prefs = await repo.upsertPrefs(actor.id, patch);
    return { status: 200, body: { ok: true, preferences: prefs } };
  }

  return { status: 404, body: { ok: false, error: `Endpoint not found: ${method} ${path}` } };
}
