-- KAPDA BAZAAR — Production PostgreSQL / Supabase Migration
-- Full relational schema with strict Row Level Security (RLS) on every public table

CREATE TABLE IF NOT EXISTS public.organizations (
  id TEXT PRIMARY KEY,
  org_name TEXT NOT NULL,
  org_type TEXT NOT NULL,
  primary_role TEXT NOT NULL CHECK (primary_role IN ('BUYER','SELLER','ADMIN','LOGISTICS','INSPECTOR')),
  gstin TEXT,
  pan TEXT,
  business_address TEXT,
  city TEXT,
  state TEXT,
  pin_code TEXT,
  country TEXT NOT NULL DEFAULT 'India',
  website TEXT,
  verification_status TEXT NOT NULL DEFAULT 'Submitted',
  rating DOUBLE PRECISION NOT NULL DEFAULT 4.5,
  on_time_delivery_pct DOUBLE PRECISION NOT NULL DEFAULT 92.0,
  quality_pass_pct DOUBLE PRECISION NOT NULL DEFAULT 95.0,
  avg_response_hours DOUBLE PRECISION NOT NULL DEFAULT 3.0,
  is_demo BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.users (
  id TEXT PRIMARY KEY,
  auth_user_id UUID UNIQUE REFERENCES auth.users(id) ON DELETE CASCADE,
  email TEXT UNIQUE NOT NULL,
  full_name TEXT NOT NULL,
  mobile_number TEXT,
  role TEXT NOT NULL CHECK (role IN ('BUYER','SELLER','ADMIN','LOGISTICS','INSPECTOR')),
  organization_id TEXT NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  email_verified BOOLEAN NOT NULL DEFAULT true,
  account_status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (account_status IN ('ACTIVE','SUSPENDED')),
  sub_role TEXT,
  company_name TEXT,
  gst_number TEXT,
  city TEXT,
  state TEXT,
  verification_status TEXT NOT NULL DEFAULT 'Submitted',
  quality_score DOUBLE PRECISION NOT NULL DEFAULT 4.5,
  on_time_delivery_pct DOUBLE PRECISION NOT NULL DEFAULT 92.0,
  machinery_summary TEXT,
  monthly_capacity TEXT,
  certifications TEXT[] NOT NULL DEFAULT ARRAY['ISO 9001:2015','OEKO-TEX Standard 100']::TEXT[],
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.business_verification (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  submitted_by_user_id TEXT REFERENCES public.users(id) ON DELETE SET NULL,
  applicant_role TEXT NOT NULL,
  gstin_submitted TEXT,
  pan_submitted TEXT,
  status TEXT NOT NULL DEFAULT 'Submitted',
  pre_review_score INTEGER NOT NULL DEFAULT 90,
  profile_summary TEXT,
  gstin_format_valid BOOLEAN NOT NULL DEFAULT true,
  pan_format_valid BOOLEAN NOT NULL DEFAULT true,
  admin_reviewer_id TEXT,
  admin_decision_reason TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.manufacturing_capabilities (
  id TEXT PRIMARY KEY,
  seller_org_id TEXT NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  business_classification TEXT NOT NULL,
  machinery_details TEXT NOT NULL,
  monthly_capacity_summary TEXT NOT NULL,
  standard_moq TEXT,
  standard_lead_time_days INTEGER NOT NULL DEFAULT 10,
  active_utilization_pct INTEGER NOT NULL DEFAULT 80
);

CREATE TABLE IF NOT EXISTS public.product_categories (
  id TEXT PRIMARY KEY,
  parent_group TEXT NOT NULL,
  category_name TEXT NOT NULL,
  slug TEXT NOT NULL,
  applicable_specs JSONB NOT NULL DEFAULT '[]'::jsonb,
  description TEXT
);

CREATE TABLE IF NOT EXISTS public.products (
  id TEXT PRIMARY KEY,
  product_code TEXT UNIQUE NOT NULL,
  image_id TEXT,
  panel_index INTEGER,
  image_sha256 TEXT,
  image_dhash TEXT,
  seller_org_id TEXT NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  seller_id TEXT REFERENCES public.users(id) ON DELETE SET NULL,
  supplier_name TEXT,
  category_id TEXT REFERENCES public.product_categories(id) ON DELETE SET NULL,
  product_name TEXT NOT NULL,
  parent_group TEXT NOT NULL,
  subcategory TEXT NOT NULL,
  composition TEXT NOT NULL,
  gsm INTEGER,
  width_inches DOUBLE PRECISION,
  yarn_count TEXT,
  spinning_type TEXT,
  ply TEXT,
  fabric_construction TEXT,
  denier TEXT,
  strength_csp TEXT,
  staple_length TEXT,
  micronaire TEXT,
  fibre_grade TEXT,
  origin_region TEXT,
  weight_oz DOUBLE PRECISION,
  weave TEXT,
  stretch_pct TEXT,
  finish TEXT,
  colour TEXT,
  size_range TEXT,
  garment_type TEXT,
  moq_qty DOUBLE PRECISION NOT NULL,
  moq_unit TEXT NOT NULL,
  price_per_unit DOUBLE PRECISION NOT NULL,
  sample_available BOOLEAN NOT NULL DEFAULT true,
  manufacturing_location TEXT,
  lead_time_days INTEGER NOT NULL DEFAULT 10,
  certifications TEXT[] NOT NULL DEFAULT ARRAY['ISO 9001:2015','OEKO-TEX Standard 100']::TEXT[],
  applications TEXT[] NOT NULL DEFAULT '{}'::TEXT[],
  description TEXT,
  quality_score DOUBLE PRECISION NOT NULL DEFAULT 4.8,
  featured BOOLEAN NOT NULL DEFAULT false,
  stock_status TEXT NOT NULL DEFAULT 'IN_STOCK',
  moderation_status TEXT NOT NULL DEFAULT 'PUBLISHED',
  listing_status TEXT NOT NULL DEFAULT 'ACTIVE',
  is_demo BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.product_images (
  id TEXT PRIMARY KEY,
  product_id TEXT NOT NULL REFERENCES public.products(id) ON DELETE CASCADE,
  image_url TEXT NOT NULL,
  alt_text TEXT,
  view_angle TEXT NOT NULL,
  is_primary BOOLEAN NOT NULL DEFAULT false,
  visual_signature_hash TEXT UNIQUE NOT NULL
);

CREATE TABLE IF NOT EXISTS public.inventory (
  id TEXT PRIMARY KEY,
  product_id TEXT UNIQUE NOT NULL REFERENCES public.products(id) ON DELETE CASCADE,
  seller_org_id TEXT NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  available_stock_qty DOUBLE PRECISION NOT NULL DEFAULT 0,
  reserved_stock_qty DOUBLE PRECISION NOT NULL DEFAULT 0,
  monthly_production_capacity DOUBLE PRECISION NOT NULL DEFAULT 0,
  unit TEXT NOT NULL DEFAULT 'kg',
  warehouse_location TEXT,
  batch_age_days INTEGER NOT NULL DEFAULT 15,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.rfqs (
  id TEXT PRIMARY KEY,
  rfq_number TEXT UNIQUE NOT NULL,
  buyer_org_id TEXT NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  created_by_user_id TEXT REFERENCES public.users(id) ON DELETE SET NULL,
  buyer_company TEXT,
  product_id TEXT REFERENCES public.products(id) ON DELETE SET NULL,
  title TEXT NOT NULL,
  material_category TEXT,
  composition TEXT,
  gsm INTEGER,
  finish TEXT,
  colour TEXT,
  required_qty DOUBLE PRECISION NOT NULL,
  unit TEXT NOT NULL DEFAULT 'kg',
  target_price DOUBLE PRECISION NOT NULL,
  delivery_city TEXT,
  required_delivery_days INTEGER NOT NULL DEFAULT 14,
  notes TEXT,
  required_specs TEXT,
  status TEXT NOT NULL DEFAULT 'OPEN',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.quotations (
  id TEXT PRIMARY KEY,
  quote_number TEXT UNIQUE NOT NULL,
  rfq_id TEXT NOT NULL REFERENCES public.rfqs(id) ON DELETE CASCADE,
  rfq_number TEXT,
  seller_org_id TEXT NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  submitted_by_user_id TEXT REFERENCES public.users(id) ON DELETE SET NULL,
  seller_company TEXT,
  offered_price DOUBLE PRECISION NOT NULL,
  moq_qty DOUBLE PRECISION NOT NULL DEFAULT 100,
  lead_time_days INTEGER NOT NULL DEFAULT 10,
  shipping_cost DOUBLE PRECISION NOT NULL DEFAULT 4500,
  gst_pct DOUBLE PRECISION NOT NULL DEFAULT 5,
  grand_total_inr DOUBLE PRECISION NOT NULL DEFAULT 0,
  payment_terms TEXT,
  quality_specs_note TEXT,
  sample_available BOOLEAN NOT NULL DEFAULT true,
  certifications TEXT[] NOT NULL DEFAULT ARRAY['ISO 9001:2015']::TEXT[],
  technical_match_score DOUBLE PRECISION NOT NULL DEFAULT 95.0,
  revision_number INTEGER NOT NULL DEFAULT 1,
  validity_days INTEGER NOT NULL DEFAULT 7,
  status TEXT NOT NULL DEFAULT 'SUBMITTED',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.samples (
  id TEXT PRIMARY KEY,
  sample_number TEXT UNIQUE NOT NULL,
  product_id TEXT REFERENCES public.products(id) ON DELETE SET NULL,
  product_name TEXT,
  rfq_id TEXT REFERENCES public.rfqs(id) ON DELETE SET NULL,
  buyer_org_id TEXT NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  seller_org_id TEXT NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  seller_company TEXT,
  requested_specs TEXT,
  sample_qty TEXT,
  qty DOUBLE PRECISION NOT NULL DEFAULT 3,
  unit TEXT NOT NULL DEFAULT 'kg',
  fee_inr DOUBLE PRECISION NOT NULL DEFAULT 950,
  status TEXT NOT NULL DEFAULT 'Sample Requested',
  courier_reference TEXT,
  buyer_evaluation_notes TEXT,
  linked_order_id TEXT,
  history JSONB NOT NULL DEFAULT '[]'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.orders (
  id TEXT PRIMARY KEY,
  order_number TEXT UNIQUE NOT NULL,
  buyer_org_id TEXT NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  seller_org_id TEXT NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  seller_company TEXT,
  rfq_id TEXT REFERENCES public.rfqs(id) ON DELETE SET NULL,
  quotation_id TEXT REFERENCES public.quotations(id) ON DELETE SET NULL,
  approved_sample_id TEXT REFERENCES public.samples(id) ON DELETE SET NULL,
  product_id TEXT REFERENCES public.products(id) ON DELETE SET NULL,
  product_name TEXT NOT NULL,
  quantity DOUBLE PRECISION NOT NULL,
  unit TEXT NOT NULL DEFAULT 'kg',
  unit_price DOUBLE PRECISION NOT NULL,
  shipping_cost DOUBLE PRECISION NOT NULL DEFAULT 0,
  total_amount DOUBLE PRECISION NOT NULL,
  order_stage TEXT NOT NULL DEFAULT 'Production Pending',
  payment_terms TEXT,
  delivery_address TEXT,
  is_disputed BOOLEAN NOT NULL DEFAULT false,
  dispute_reason TEXT,
  timeline JSONB NOT NULL DEFAULT '[]'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.shipments (
  id TEXT PRIMARY KEY,
  shipment_number TEXT UNIQUE NOT NULL,
  order_id TEXT NOT NULL REFERENCES public.orders(id) ON DELETE CASCADE,
  buyer_org_id TEXT NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  seller_org_id TEXT NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  logistics_org_id TEXT NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  origin_city TEXT,
  destination_city TEXT,
  tracking_reference TEXT,
  carrier TEXT,
  assignment_status TEXT NOT NULL DEFAULT 'PICKUP_PENDING',
  vehicle_number TEXT,
  is_delayed BOOLEAN NOT NULL DEFAULT false,
  progress_pct INTEGER NOT NULL DEFAULT 25,
  current_location TEXT,
  events JSONB NOT NULL DEFAULT '[]'::jsonb,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.batches (
  id TEXT PRIMARY KEY,
  batch_code TEXT UNIQUE NOT NULL,
  order_id TEXT NOT NULL REFERENCES public.orders(id) ON DELETE CASCADE,
  product_id TEXT REFERENCES public.products(id) ON DELETE SET NULL,
  seller_org_id TEXT NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  raw_material_origin TEXT,
  spinning_mill_ref TEXT,
  weaving_knitting_ref TEXT,
  dyeing_processing_ref TEXT
);

CREATE TABLE IF NOT EXISTS public.lots (
  id TEXT PRIMARY KEY,
  lot_code TEXT UNIQUE NOT NULL,
  batch_id TEXT NOT NULL REFERENCES public.batches(id) ON DELETE CASCADE,
  shade_family TEXT,
  delta_e_value DOUBLE PRECISION,
  rolls_count INTEGER,
  net_weight_kg DOUBLE PRECISION
);

CREATE TABLE IF NOT EXISTS public.inspections (
  id TEXT PRIMARY KEY,
  inspection_number TEXT UNIQUE NOT NULL,
  report_number TEXT UNIQUE,
  order_id TEXT NOT NULL REFERENCES public.orders(id) ON DELETE CASCADE,
  batch_id TEXT REFERENCES public.batches(id) ON DELETE SET NULL,
  lot_id TEXT REFERENCES public.lots(id) ON DELETE SET NULL,
  inspector_org_id TEXT NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  method TEXT,
  gsm_measured DOUBLE PRECISION,
  width_measured_inches DOUBLE PRECISION,
  shrinkage_pct DOUBLE PRECISION,
  defect_points_per_100sqyd DOUBLE PRECISION,
  colour_consistency_grade TEXT,
  defect_records TEXT,
  status TEXT NOT NULL DEFAULT 'ASSIGNED',
  inspected_at TEXT
);

CREATE TABLE IF NOT EXISTS public.business_documents (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  uploaded_by_user_id TEXT REFERENCES public.users(id) ON DELETE SET NULL,
  doc_category TEXT NOT NULL,
  doc_title TEXT NOT NULL,
  file_name TEXT,
  visibility_scope TEXT NOT NULL DEFAULT 'ORG_AND_ADMIN',
  linked_entity_id TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.messages (
  id TEXT PRIMARY KEY,
  thread_context_type TEXT NOT NULL,
  thread_context_id TEXT NOT NULL,
  sender_user_id TEXT REFERENCES public.users(id) ON DELETE SET NULL,
  sender_org_id TEXT NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  recipient_org_id TEXT NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  subject TEXT NOT NULL,
  body TEXT NOT NULL,
  is_read BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.notifications (
  id TEXT PRIMARY KEY,
  recipient_org_id TEXT NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  event_category TEXT NOT NULL,
  title TEXT NOT NULL,
  message TEXT NOT NULL,
  is_read BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.audit_logs (
  id TEXT PRIMARY KEY,
  actor_user_id TEXT,
  actor_role TEXT NOT NULL,
  action_type TEXT NOT NULL,
  target_entity_type TEXT NOT NULL,
  target_entity_id TEXT NOT NULL,
  reason TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.user_preferences (
  user_id TEXT PRIMARY KEY REFERENCES public.users(id) ON DELETE CASCADE,
  sourcing_list TEXT[] NOT NULL DEFAULT ARRAY['prod-01','prod-03','prod-05','prod-06']::TEXT[],
  compare_materials_list TEXT[] NOT NULL DEFAULT ARRAY['prod-01','prod-02','prod-05','prod-06']::TEXT[],
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.contact_inquiries (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  email TEXT NOT NULL,
  company TEXT,
  subject TEXT,
  message TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Performance indexes for foreign keys and high-frequency filters
CREATE INDEX IF NOT EXISTS idx_users_org ON public.users(organization_id);
CREATE INDEX IF NOT EXISTS idx_ver_org ON public.business_verification(organization_id);
CREATE INDEX IF NOT EXISTS idx_mfg_seller ON public.manufacturing_capabilities(seller_org_id);
CREATE INDEX IF NOT EXISTS idx_products_seller ON public.products(seller_org_id, moderation_status);
CREATE INDEX IF NOT EXISTS idx_products_category ON public.products(category_id);
CREATE INDEX IF NOT EXISTS idx_products_group ON public.products(parent_group);
CREATE INDEX IF NOT EXISTS idx_prod_imgs_prod ON public.product_images(product_id);
CREATE INDEX IF NOT EXISTS idx_inv_seller ON public.inventory(seller_org_id);
CREATE INDEX IF NOT EXISTS idx_rfqs_buyer ON public.rfqs(buyer_org_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_quotes_rfq ON public.quotations(rfq_id);
CREATE INDEX IF NOT EXISTS idx_quotes_seller ON public.quotations(seller_org_id);
CREATE INDEX IF NOT EXISTS idx_samples_buyer ON public.samples(buyer_org_id);
CREATE INDEX IF NOT EXISTS idx_samples_seller ON public.samples(seller_org_id);
CREATE INDEX IF NOT EXISTS idx_orders_buyer ON public.orders(buyer_org_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_orders_seller ON public.orders(seller_org_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_shipments_order ON public.shipments(order_id);
CREATE INDEX IF NOT EXISTS idx_shipments_logistics ON public.shipments(logistics_org_id);
CREATE INDEX IF NOT EXISTS idx_batches_order ON public.batches(order_id);
CREATE INDEX IF NOT EXISTS idx_lots_batch ON public.lots(batch_id);
CREATE INDEX IF NOT EXISTS idx_inspections_order ON public.inspections(order_id);
CREATE INDEX IF NOT EXISTS idx_inspections_inspector ON public.inspections(inspector_org_id);
CREATE INDEX IF NOT EXISTS idx_docs_org ON public.business_documents(organization_id);
CREATE INDEX IF NOT EXISTS idx_msgs_sender ON public.messages(sender_org_id);
CREATE INDEX IF NOT EXISTS idx_msgs_recipient ON public.messages(recipient_org_id);
CREATE INDEX IF NOT EXISTS idx_notifs_recipient ON public.notifications(recipient_org_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_created ON public.audit_logs(created_at DESC);

-- Enable Row Level Security (RLS) on every exposed public table
ALTER TABLE public.organizations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.users ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.business_verification ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.manufacturing_capabilities ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.product_categories ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.products ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.product_images ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.inventory ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.rfqs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.quotations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.samples ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.shipments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.batches ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.lots ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.inspections ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.business_documents ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.notifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.audit_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.user_preferences ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.contact_inquiries ENABLE ROW LEVEL SECURITY;

-- Public marketplace catalog read policies
CREATE POLICY "Public can read organizations directory"
  ON public.organizations FOR SELECT
  TO anon, authenticated
  USING (true);

CREATE POLICY "Authenticated org owner or admin can update org"
  ON public.organizations FOR UPDATE
  TO authenticated
  USING (
    id = (SELECT auth.jwt() -> 'app_metadata' ->> 'org_id')
    OR (SELECT auth.jwt() -> 'app_metadata' ->> 'role') = 'ADMIN'
  )
  WITH CHECK (
    id = (SELECT auth.jwt() -> 'app_metadata' ->> 'org_id')
    OR (SELECT auth.jwt() -> 'app_metadata' ->> 'role') = 'ADMIN'
  );

CREATE POLICY "Users read self or admin reads all"
  ON public.users FOR SELECT
  TO authenticated
  USING (
    auth_user_id = (SELECT auth.uid())
    OR (SELECT auth.jwt() -> 'app_metadata' ->> 'role') = 'ADMIN'
  );

CREATE POLICY "Users update self or admin updates users"
  ON public.users FOR UPDATE
  TO authenticated
  USING (
    auth_user_id = (SELECT auth.uid())
    OR (SELECT auth.jwt() -> 'app_metadata' ->> 'role') = 'ADMIN'
  )
  WITH CHECK (
    auth_user_id = (SELECT auth.uid())
    OR (SELECT auth.jwt() -> 'app_metadata' ->> 'role') = 'ADMIN'
  );

CREATE POLICY "Verification visible to org or admin"
  ON public.business_verification FOR SELECT
  TO authenticated
  USING (
    organization_id = (SELECT auth.jwt() -> 'app_metadata' ->> 'org_id')
    OR (SELECT auth.jwt() -> 'app_metadata' ->> 'role') = 'ADMIN'
  );

CREATE POLICY "Manufacturing capabilities publicly readable"
  ON public.manufacturing_capabilities FOR SELECT
  TO anon, authenticated
  USING (true);

CREATE POLICY "Product categories publicly readable"
  ON public.product_categories FOR SELECT
  TO anon, authenticated
  USING (true);

CREATE POLICY "Published products readable publicly and drafts to owner or admin"
  ON public.products FOR SELECT
  TO anon, authenticated
  USING (
    moderation_status = 'PUBLISHED'
    OR seller_org_id = (SELECT auth.jwt() -> 'app_metadata' ->> 'org_id')
    OR (SELECT auth.jwt() -> 'app_metadata' ->> 'role') = 'ADMIN'
  );

CREATE POLICY "Product images publicly readable"
  ON public.product_images FOR SELECT
  TO anon, authenticated
  USING (true);

CREATE POLICY "Confidential seller inventory strictly isolated"
  ON public.inventory FOR SELECT
  TO authenticated
  USING (
    seller_org_id = (SELECT auth.jwt() -> 'app_metadata' ->> 'org_id')
    OR (SELECT auth.jwt() -> 'app_metadata' ->> 'role') = 'ADMIN'
  );

CREATE POLICY "RFQs visible to owning buyer, sellers, or admin"
  ON public.rfqs FOR SELECT
  TO authenticated
  USING (
    buyer_org_id = (SELECT auth.jwt() -> 'app_metadata' ->> 'org_id')
    OR (SELECT auth.jwt() -> 'app_metadata' ->> 'role') IN ('SELLER','ADMIN')
  );

CREATE POLICY "Quotations visible to submitting seller, rfq buyer, or admin"
  ON public.quotations FOR SELECT
  TO authenticated
  USING (
    seller_org_id = (SELECT auth.jwt() -> 'app_metadata' ->> 'org_id')
    OR (SELECT auth.jwt() -> 'app_metadata' ->> 'role') = 'ADMIN'
    OR EXISTS (
      SELECT 1 FROM public.rfqs r
      WHERE r.id = rfq_id AND r.buyer_org_id = (SELECT auth.jwt() -> 'app_metadata' ->> 'org_id')
    )
  );

CREATE POLICY "Samples visible to buyer, seller, or admin"
  ON public.samples FOR SELECT
  TO authenticated
  USING (
    buyer_org_id = (SELECT auth.jwt() -> 'app_metadata' ->> 'org_id')
    OR seller_org_id = (SELECT auth.jwt() -> 'app_metadata' ->> 'org_id')
    OR (SELECT auth.jwt() -> 'app_metadata' ->> 'role') = 'ADMIN'
  );

CREATE POLICY "Orders visible to buyer, seller, logistics, inspector, or admin"
  ON public.orders FOR SELECT
  TO authenticated
  USING (
    buyer_org_id = (SELECT auth.jwt() -> 'app_metadata' ->> 'org_id')
    OR seller_org_id = (SELECT auth.jwt() -> 'app_metadata' ->> 'org_id')
    OR (SELECT auth.jwt() -> 'app_metadata' ->> 'role') = 'ADMIN'
    OR EXISTS (
      SELECT 1 FROM public.shipments s
      WHERE s.order_id = id AND s.logistics_org_id = (SELECT auth.jwt() -> 'app_metadata' ->> 'org_id')
    )
    OR EXISTS (
      SELECT 1 FROM public.inspections i
      WHERE i.order_id = id AND i.inspector_org_id = (SELECT auth.jwt() -> 'app_metadata' ->> 'org_id')
    )
  );

CREATE POLICY "Shipments visible to buyer, seller, assigned logistics, or admin"
  ON public.shipments FOR SELECT
  TO authenticated
  USING (
    buyer_org_id = (SELECT auth.jwt() -> 'app_metadata' ->> 'org_id')
    OR seller_org_id = (SELECT auth.jwt() -> 'app_metadata' ->> 'org_id')
    OR logistics_org_id = (SELECT auth.jwt() -> 'app_metadata' ->> 'org_id')
    OR (SELECT auth.jwt() -> 'app_metadata' ->> 'role') = 'ADMIN'
  );

CREATE POLICY "Batches visible to involved parties or admin"
  ON public.batches FOR SELECT
  TO authenticated
  USING (
    seller_org_id = (SELECT auth.jwt() -> 'app_metadata' ->> 'org_id')
    OR (SELECT auth.jwt() -> 'app_metadata' ->> 'role') = 'ADMIN'
    OR EXISTS (
      SELECT 1 FROM public.orders o
      WHERE o.id = order_id AND o.buyer_org_id = (SELECT auth.jwt() -> 'app_metadata' ->> 'org_id')
    )
    OR EXISTS (
      SELECT 1 FROM public.inspections i
      WHERE i.order_id = order_id AND i.inspector_org_id = (SELECT auth.jwt() -> 'app_metadata' ->> 'org_id')
    )
  );

CREATE POLICY "Lots visible via batch parties or admin"
  ON public.lots FOR SELECT
  TO authenticated
  USING (
    (SELECT auth.jwt() -> 'app_metadata' ->> 'role') = 'ADMIN'
    OR EXISTS (
      SELECT 1 FROM public.batches b
      JOIN public.orders o ON o.id = b.order_id
      WHERE b.id = batch_id AND (
        b.seller_org_id = (SELECT auth.jwt() -> 'app_metadata' ->> 'org_id')
        OR o.buyer_org_id = (SELECT auth.jwt() -> 'app_metadata' ->> 'org_id')
        OR EXISTS (
          SELECT 1 FROM public.inspections i
          WHERE i.order_id = o.id AND i.inspector_org_id = (SELECT auth.jwt() -> 'app_metadata' ->> 'org_id')
        )
      )
    )
  );

CREATE POLICY "Inspections visible to inspector, order buyer/seller, or admin"
  ON public.inspections FOR SELECT
  TO authenticated
  USING (
    inspector_org_id = (SELECT auth.jwt() -> 'app_metadata' ->> 'org_id')
    OR (SELECT auth.jwt() -> 'app_metadata' ->> 'role') = 'ADMIN'
    OR EXISTS (
      SELECT 1 FROM public.orders o
      WHERE o.id = order_id AND (
        o.buyer_org_id = (SELECT auth.jwt() -> 'app_metadata' ->> 'org_id')
        OR o.seller_org_id = (SELECT auth.jwt() -> 'app_metadata' ->> 'org_id')
      )
    )
  );

CREATE POLICY "Business documents respect visibility scope"
  ON public.business_documents FOR SELECT
  TO anon, authenticated
  USING (
    visibility_scope = 'PUBLIC_VERIFIED'
    OR organization_id = (SELECT auth.jwt() -> 'app_metadata' ->> 'org_id')
    OR (SELECT auth.jwt() -> 'app_metadata' ->> 'role') = 'ADMIN'
    OR (
      visibility_scope = 'ORDER_PARTIES'
      AND EXISTS (
        SELECT 1 FROM public.orders o
        WHERE o.id = linked_entity_id AND (
          o.buyer_org_id = (SELECT auth.jwt() -> 'app_metadata' ->> 'org_id')
          OR o.seller_org_id = (SELECT auth.jwt() -> 'app_metadata' ->> 'org_id')
        )
      )
    )
  );

CREATE POLICY "Messages visible only to sender, recipient, or admin"
  ON public.messages FOR SELECT
  TO authenticated
  USING (
    sender_org_id = (SELECT auth.jwt() -> 'app_metadata' ->> 'org_id')
    OR recipient_org_id = (SELECT auth.jwt() -> 'app_metadata' ->> 'org_id')
    OR (SELECT auth.jwt() -> 'app_metadata' ->> 'role') = 'ADMIN'
  );

CREATE POLICY "Notifications visible only to recipient org or admin"
  ON public.notifications FOR SELECT
  TO authenticated
  USING (
    recipient_org_id = (SELECT auth.jwt() -> 'app_metadata' ->> 'org_id')
    OR (SELECT auth.jwt() -> 'app_metadata' ->> 'role') = 'ADMIN'
  );

CREATE POLICY "Audit logs visible only to admin"
  ON public.audit_logs FOR SELECT
  TO authenticated
  USING ((SELECT auth.jwt() -> 'app_metadata' ->> 'role') = 'ADMIN');

CREATE POLICY "User preferences restricted to owner"
  ON public.user_preferences FOR ALL
  TO authenticated
  USING (user_id = (SELECT auth.jwt() -> 'app_metadata' ->> 'user_id'))
  WITH CHECK (user_id = (SELECT auth.jwt() -> 'app_metadata' ->> 'user_id'));

CREATE POLICY "Contact inquiries readable only by admin"
  ON public.contact_inquiries FOR SELECT
  TO authenticated
  USING ((SELECT auth.jwt() -> 'app_metadata' ->> 'role') = 'ADMIN');
