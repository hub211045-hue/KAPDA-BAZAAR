-- 100% Advance Escrow, GST Breakdown, Live Order/Shipment Tracking, Verified Reviews & Trade Docs Storage
ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS payment_model TEXT NOT NULL DEFAULT '100% Advance Escrow',
  ADD COLUMN IF NOT EXISTS payment_status TEXT NOT NULL DEFAULT 'PENDING_ADVANCE',
  ADD COLUMN IF NOT EXISTS advance_paid_inr DOUBLE PRECISION NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS advance_paid_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS payment_gateway TEXT,
  ADD COLUMN IF NOT EXISTS payment_reference TEXT,
  ADD COLUMN IF NOT EXISTS gst_mode TEXT NOT NULL DEFAULT 'IGST_5',
  ADD COLUMN IF NOT EXISTS cgst_inr DOUBLE PRECISION NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS sgst_inr DOUBLE PRECISION NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS igst_inr DOUBLE PRECISION NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS sample_credit_applied_inr DOUBLE PRECISION NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS escrow_released_at TIMESTAMPTZ;

UPDATE public.orders
SET
  payment_status = 'ESCROW_HELD',
  advance_paid_inr = total_amount,
  advance_paid_at = COALESCE(advance_paid_at, created_at),
  payment_terms = '100% Advance Secured in Kapda Bazaar Escrow',
  igst_inr = ROUND(((COALESCE(quantity, 0) * COALESCE(unit_price, 0)) * 0.05)::numeric, 2)
WHERE payment_status = 'PENDING_ADVANCE'
  AND order_stage NOT IN ('Awaiting 100% Advance Payment');

ALTER TABLE public.shipments
  ADD COLUMN IF NOT EXISTS lr_number TEXT,
  ADD COLUMN IF NOT EXISTS eway_bill_number TEXT,
  ADD COLUMN IF NOT EXISTS rolls_count INTEGER,
  ADD COLUMN IF NOT EXISTS net_weight_kg DOUBLE PRECISION,
  ADD COLUMN IF NOT EXISTS estimated_delivery_at TEXT,
  ADD COLUMN IF NOT EXISTS pod_reference TEXT;

UPDATE public.shipments
SET lr_number = COALESCE(lr_number, tracking_reference, shipment_number)
WHERE lr_number IS NULL;

ALTER TABLE public.quotations
  ADD COLUMN IF NOT EXISTS expires_at TIMESTAMPTZ;

UPDATE public.quotations
SET expires_at = created_at + make_interval(days => COALESCE(validity_days, 7))
WHERE expires_at IS NULL;

ALTER TABLE public.business_documents
  ADD COLUMN IF NOT EXISTS storage_path TEXT,
  ADD COLUMN IF NOT EXISTS mime_type TEXT;

CREATE TABLE IF NOT EXISTS public.order_reviews (
  id TEXT PRIMARY KEY,
  order_id TEXT UNIQUE NOT NULL REFERENCES public.orders(id) ON DELETE CASCADE,
  product_id TEXT REFERENCES public.products(id) ON DELETE SET NULL,
  buyer_org_id TEXT NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  seller_org_id TEXT NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  reviewer_user_id TEXT REFERENCES public.users(id) ON DELETE SET NULL,
  rating DOUBLE PRECISION NOT NULL CHECK (rating >= 1 AND rating <= 5),
  quality_rating DOUBLE PRECISION NOT NULL DEFAULT 5 CHECK (quality_rating >= 1 AND quality_rating <= 5),
  delivery_rating DOUBLE PRECISION NOT NULL DEFAULT 5 CHECK (delivery_rating >= 1 AND delivery_rating <= 5),
  spec_accuracy_rating DOUBLE PRECISION NOT NULL DEFAULT 5 CHECK (spec_accuracy_rating >= 1 AND spec_accuracy_rating <= 5),
  comment TEXT NOT NULL,
  verified_purchase BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_order_reviews_product ON public.order_reviews(product_id);
CREATE INDEX IF NOT EXISTS idx_order_reviews_buyer ON public.order_reviews(buyer_org_id);
CREATE INDEX IF NOT EXISTS idx_order_reviews_seller ON public.order_reviews(seller_org_id);
CREATE INDEX IF NOT EXISTS idx_order_reviews_reviewer ON public.order_reviews(reviewer_user_id);

ALTER TABLE public.order_reviews ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Public and authenticated read verified order reviews" ON public.order_reviews;
CREATE POLICY "Public and authenticated read verified order reviews"
  ON public.order_reviews FOR SELECT
  TO anon, authenticated
  USING (true);

DROP POLICY IF EXISTS "Buyers create reviews for own org orders" ON public.order_reviews;
CREATE POLICY "Buyers create reviews for own org orders"
  ON public.order_reviews FOR INSERT
  TO authenticated
  WITH CHECK (
    buyer_org_id = ((SELECT auth.jwt()) -> 'app_metadata' ->> 'org_id')
    OR ((SELECT auth.jwt()) -> 'app_metadata' ->> 'role') = 'ADMIN'
  );

INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'kapda-trade-docs',
  'kapda-trade-docs',
  false,
  5242880,
  ARRAY['application/pdf', 'image/jpeg', 'image/png', 'image/webp', 'text/csv', 'text/plain']::text[]
)
ON CONFLICT (id) DO NOTHING;
