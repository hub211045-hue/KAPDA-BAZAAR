import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization, apikey",
};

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
  const idx = pathname.indexOf("/kapda-auth-public");
  return idx >= 0 ? pathname.slice(idx + "/kapda-auth-public".length) || "/" : pathname;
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

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const GSTIN_RE = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/i;
const PAN_RE = /^[A-Z]{5}[0-9]{4}[A-Z]$/;

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: corsHeaders });
  }

  const route = getRoute(req.url);
  const url = Deno.env.get("SUPABASE_URL") ?? "";
  const serviceKey = getEnvKey("SUPABASE_SECRET_KEYS", "SUPABASE_SERVICE_ROLE_KEY");
  const pubKey = getEnvKey("SUPABASE_PUBLISHABLE_KEYS", "SUPABASE_ANON_KEY");
  const admin = createClient(url, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } });
  const anon = createClient(url, pubKey, { auth: { persistSession: false, autoRefreshToken: false } });

  try {
    if (req.method === "POST" && route === "/register") {
      const body = await req.json();
      const role = String(body?.role || "BUYER").trim().toUpperCase();
      if (role !== "BUYER" && role !== "SELLER") {
        return json(403, {
          ok: false,
          error: "Security Policy: Public registration is strictly restricted to BUYER or SELLER roles.",
        });
      }

      const email = String(body?.email || "").trim().toLowerCase();
      const password = String(body?.password || "");
      const fullName = String(body?.full_name || body?.name || "").trim();
      const mobile = String(body?.mobile_number || body?.phone || "").trim();
      const companyName = String(body?.company_name || "").trim();
      const businessType = String(body?.business_type || "Private Limited").trim();
      const gstin = String(body?.gstin || body?.gst_number || "").trim().toUpperCase();
      const pan = String(body?.pan || gstin.slice(2, 12) || "").trim().toUpperCase();
      const city = String(body?.city || "").trim();
      const state = String(body?.state || "").trim();
      const website = String(body?.website || "").trim() || null;

      if (!EMAIL_RE.test(email)) return json(400, { ok: false, error: "Valid business email is required." });
      if (password.length < 8) return json(400, { ok: false, error: "Password must be at least 8 characters." });
      if (!fullName || !companyName || !city || !state) {
        return json(400, { ok: false, error: "Full name, company name, city, and state are required." });
      }
      if (gstin.length !== 15) return json(400, { ok: false, error: "GSTIN must be 15 characters." });

      const { data: existing } = await admin.from("users").select("id").ilike("email", email).maybeSingle();
      if (existing) {
        return json(409, { ok: false, error: "An enterprise account with this business email already exists." });
      }

      const suffix = `${Date.now().toString(36)}-${crypto.randomUUID().slice(0, 6)}`;
      const orgId = `org-${suffix}`;
      const userId = `usr-${suffix}`;
      const verId = `ver-${suffix}`;

      const { data: createdAuth, error: authErr } = await admin.auth.admin.createUser({
        email,
        password,
        email_confirm: true,
        user_metadata: { full_name: fullName },
        app_metadata: { role, org_id: orgId, user_id: userId },
      });

      if (authErr || !createdAuth?.user) {
        const msg = authErr?.message || "Could not create authentication credentials.";
        const status = msg.toLowerCase().includes("already") ? 409 : 400;
        return json(status, { ok: false, error: msg });
      }

      try {
        const { error: orgErr } = await admin.from("organizations").insert({
          id: orgId,
          org_name: companyName,
          org_type: businessType,
          primary_role: role,
          gstin,
          pan: pan || null,
          city,
          state,
          country: "India",
          website,
          verification_status: "Submitted",
          rating: 4.5,
          on_time_delivery_pct: 92.0,
          quality_pass_pct: 95.0,
          avg_response_hours: 3.0,
          is_demo: false,
        });
        if (orgErr) throw orgErr;

        const { data: userRow, error: userErr } = await admin
          .from("users")
          .insert({
            id: userId,
            auth_user_id: createdAuth.user.id,
            email,
            full_name: fullName,
            mobile_number: mobile || null,
            role,
            organization_id: orgId,
            email_verified: true,
            account_status: "ACTIVE",
            sub_role: role === "BUYER" ? "Apparel Exporter" : String(body?.seller_type || "Integrated Textile Mill"),
            company_name: companyName,
            gst_number: gstin,
            city,
            state,
            verification_status: "Submitted",
            quality_score: 4.5,
            on_time_delivery_pct: 92.0,
            machinery_summary: role === "SELLER" ? String(body?.machinery_summary || "Industrial Spinning & Weaving Machinery") : null,
            monthly_capacity: role === "SELLER" ? String(body?.monthly_capacity || "50,000 kg / month") : String(body?.monthly_volume || "10,000 kg / month"),
          })
          .select("*")
          .single();
        if (userErr) throw userErr;

        await admin.from("user_preferences").insert({ user_id: userId });

        const summary = role === "SELLER"
          ? `${String(body?.seller_type || "Mill")} • ${String(body?.monthly_capacity || "50,000 kg/mo")} • ${String(body?.machinery_summary || "Industrial Looms")}`
          : `${String(body?.buyer_categories || "Apparel Sourcing")} • ${String(body?.monthly_volume || "10,000 kg/mo")}`;

        await admin.from("business_verification").insert({
          id: verId,
          organization_id: orgId,
          submitted_by_user_id: userId,
          applicant_role: role,
          gstin_submitted: gstin,
          pan_submitted: pan || null,
          status: "Submitted",
          pre_review_score: GSTIN_RE.test(gstin) ? 96 : 82,
          profile_summary: summary,
          gstin_format_valid: GSTIN_RE.test(gstin),
          pan_format_valid: PAN_RE.test(pan),
          admin_decision_reason: "Submitted for Admin KYC & Mill Audit review",
        });

        if (role === "SELLER") {
          await admin.from("manufacturing_capabilities").insert({
            id: `mfg-${suffix}`,
            seller_org_id: orgId,
            business_classification: String(body?.seller_type || "Integrated Textile Mill"),
            machinery_details: String(body?.machinery_summary || "Industrial Looms & Knitting Frames"),
            monthly_capacity_summary: String(body?.monthly_capacity || "50,000 kg / month"),
            standard_moq: String(body?.moq_summary || "300 kg"),
            standard_lead_time_days: Number(body?.lead_time_days || 10) || 10,
            active_utilization_pct: 75,
          });
        }

        const docPairs: [string, string, string][] = [
          ["GST_CERTIFICATE", "GST Registration Certificate", String(body?.gst_doc_name || "GST_Certificate.pdf").trim()],
          ["INCORPORATION", "Certificate of Incorporation / Mill License", String(body?.incorp_doc_name || "Incorporation_License.pdf").trim()],
        ];
        const certDoc = String(body?.cert_doc_name || "").trim();
        if (certDoc) {
          docPairs.push(["QUALITY_CERT", "Quality & Compliance Scope Certificate", certDoc]);
        }
        await admin.from("business_documents").insert(
          docPairs.map(([cat, title, fname], i) => ({
            id: `doc-${suffix}-${i + 1}`,
            organization_id: orgId,
            uploaded_by_user_id: userId,
            doc_category: cat,
            doc_title: title,
            file_name: fname,
            visibility_scope: "ORG_AND_ADMIN",
            linked_entity_id: orgId,
          })),
        );

        await admin.from("audit_logs").insert({
          id: `aud-${suffix}`,
          actor_user_id: userId,
          actor_role: role,
          action_type: "REGISTRATION_SUBMITTED",
          target_entity_type: "ORGANIZATION",
          target_entity_id: orgId,
          reason: `Registered ${companyName} (${role}); KYC status set to Submitted.`,
        });

        const clientUser = sanitizeUserForClient(userRow);
        const { data: signInData, error: signErr } = await anon.auth.signInWithPassword({ email, password });
        if (signErr || !signInData?.session) {
          return json(201, { ok: true, user: clientUser, session: null });
        }

        return json(201, {
          ok: true,
          user: clientUser,
          session: {
            access_token: signInData.session.access_token,
            refresh_token: signInData.session.refresh_token,
            expires_in: signInData.session.expires_in,
          },
        });
      } catch (dbErr) {
        await admin.auth.admin.deleteUser(createdAuth.user.id);
        return json(500, { ok: false, error: dbErr instanceof Error ? dbErr.message : "Registration failed." });
      }
    }

    if (req.method === "POST" && route === "/contact") {
      const body = await req.json();
      const name = String(body?.name || "").trim();
      const email = String(body?.email || "").trim().toLowerCase();
      const message = String(body?.message || "").trim();
      if (!name || !EMAIL_RE.test(email) || !message) {
        return json(400, { ok: false, error: "Name, valid email, and message are required." });
      }
      const id = `inq-${Date.now().toString(36)}-${crypto.randomUUID().slice(0, 6)}`;
      const { error } = await admin.from("contact_inquiries").insert({
        id,
        name,
        email,
        company: body?.company ? String(body.company).trim() : null,
        subject: body?.subject ? String(body.subject).trim() : "Trade Desk Inquiry",
        message,
      });
      if (error) return json(500, { ok: false, error: error.message });
      return json(201, { ok: true, id });
    }

    return json(404, { ok: false, error: `Unknown public route: ${route}` });
  } catch (err) {
    return json(500, { ok: false, error: err instanceof Error ? err.message : "Internal server error" });
  }
});
