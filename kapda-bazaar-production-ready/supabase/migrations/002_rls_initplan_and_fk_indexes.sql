-- Optimize RLS initPlan (wrap auth.jwt() directly in SELECT) & add missing FK covering indexes

CREATE INDEX IF NOT EXISTS idx_batches_product_id ON public.batches(product_id);
CREATE INDEX IF NOT EXISTS idx_batches_seller_org ON public.batches(seller_org_id);
CREATE INDEX IF NOT EXISTS idx_docs_uploaded_by ON public.business_documents(uploaded_by_user_id);
CREATE INDEX IF NOT EXISTS idx_ver_submitted_by ON public.business_verification(submitted_by_user_id);
CREATE INDEX IF NOT EXISTS idx_inspections_batch ON public.inspections(batch_id);
CREATE INDEX IF NOT EXISTS idx_inspections_lot ON public.inspections(lot_id);
CREATE INDEX IF NOT EXISTS idx_messages_sender_user ON public.messages(sender_user_id);
CREATE INDEX IF NOT EXISTS idx_orders_approved_sample ON public.orders(approved_sample_id);
CREATE INDEX IF NOT EXISTS idx_orders_product ON public.orders(product_id);
CREATE INDEX IF NOT EXISTS idx_orders_quotation ON public.orders(quotation_id);
CREATE INDEX IF NOT EXISTS idx_orders_rfq ON public.orders(rfq_id);
CREATE INDEX IF NOT EXISTS idx_products_seller_id ON public.products(seller_id);
CREATE INDEX IF NOT EXISTS idx_quotations_submitted_by ON public.quotations(submitted_by_user_id);
CREATE INDEX IF NOT EXISTS idx_rfqs_created_by ON public.rfqs(created_by_user_id);
CREATE INDEX IF NOT EXISTS idx_rfqs_product ON public.rfqs(product_id);
CREATE INDEX IF NOT EXISTS idx_samples_product ON public.samples(product_id);
CREATE INDEX IF NOT EXISTS idx_samples_rfq ON public.samples(rfq_id);
CREATE INDEX IF NOT EXISTS idx_shipments_buyer ON public.shipments(buyer_org_id);
CREATE INDEX IF NOT EXISTS idx_shipments_seller ON public.shipments(seller_org_id);

DROP POLICY IF EXISTS "Authenticated org owner or admin can update org" ON public.organizations;
CREATE POLICY "Authenticated org owner or admin can update org"
  ON public.organizations FOR UPDATE
  TO authenticated
  USING (
    id = ((SELECT auth.jwt()) -> 'app_metadata' ->> 'org_id')
    OR ((SELECT auth.jwt()) -> 'app_metadata' ->> 'role') = 'ADMIN'
  )
  WITH CHECK (
    id = ((SELECT auth.jwt()) -> 'app_metadata' ->> 'org_id')
    OR ((SELECT auth.jwt()) -> 'app_metadata' ->> 'role') = 'ADMIN'
  );

DROP POLICY IF EXISTS "Users read self or admin reads all" ON public.users;
CREATE POLICY "Users read self or admin reads all"
  ON public.users FOR SELECT
  TO authenticated
  USING (
    auth_user_id = (SELECT auth.uid())
    OR ((SELECT auth.jwt()) -> 'app_metadata' ->> 'role') = 'ADMIN'
  );

DROP POLICY IF EXISTS "Users update self or admin updates users" ON public.users;
CREATE POLICY "Users update self or admin updates users"
  ON public.users FOR UPDATE
  TO authenticated
  USING (
    auth_user_id = (SELECT auth.uid())
    OR ((SELECT auth.jwt()) -> 'app_metadata' ->> 'role') = 'ADMIN'
  )
  WITH CHECK (
    auth_user_id = (SELECT auth.uid())
    OR ((SELECT auth.jwt()) -> 'app_metadata' ->> 'role') = 'ADMIN'
  );

DROP POLICY IF EXISTS "Verification visible to org or admin" ON public.business_verification;
CREATE POLICY "Verification visible to org or admin"
  ON public.business_verification FOR SELECT
  TO authenticated
  USING (
    organization_id = ((SELECT auth.jwt()) -> 'app_metadata' ->> 'org_id')
    OR ((SELECT auth.jwt()) -> 'app_metadata' ->> 'role') = 'ADMIN'
  );

DROP POLICY IF EXISTS "Published products readable publicly and drafts to owner or admin" ON public.products;
CREATE POLICY "Published products readable publicly and drafts to owner or admin"
  ON public.products FOR SELECT
  TO anon, authenticated
  USING (
    moderation_status = 'PUBLISHED'
    OR seller_org_id = ((SELECT auth.jwt()) -> 'app_metadata' ->> 'org_id')
    OR ((SELECT auth.jwt()) -> 'app_metadata' ->> 'role') = 'ADMIN'
  );

DROP POLICY IF EXISTS "Confidential seller inventory strictly isolated" ON public.inventory;
CREATE POLICY "Confidential seller inventory strictly isolated"
  ON public.inventory FOR SELECT
  TO authenticated
  USING (
    seller_org_id = ((SELECT auth.jwt()) -> 'app_metadata' ->> 'org_id')
    OR ((SELECT auth.jwt()) -> 'app_metadata' ->> 'role') = 'ADMIN'
  );

DROP POLICY IF EXISTS "RFQs visible to owning buyer, sellers, or admin" ON public.rfqs;
CREATE POLICY "RFQs visible to owning buyer, sellers, or admin"
  ON public.rfqs FOR SELECT
  TO authenticated
  USING (
    buyer_org_id = ((SELECT auth.jwt()) -> 'app_metadata' ->> 'org_id')
    OR ((SELECT auth.jwt()) -> 'app_metadata' ->> 'role') IN ('SELLER','ADMIN')
  );

DROP POLICY IF EXISTS "Quotations visible to submitting seller, rfq buyer, or admin" ON public.quotations;
CREATE POLICY "Quotations visible to submitting seller, rfq buyer, or admin"
  ON public.quotations FOR SELECT
  TO authenticated
  USING (
    seller_org_id = ((SELECT auth.jwt()) -> 'app_metadata' ->> 'org_id')
    OR ((SELECT auth.jwt()) -> 'app_metadata' ->> 'role') = 'ADMIN'
    OR EXISTS (
      SELECT 1 FROM public.rfqs r
      WHERE r.id = rfq_id AND r.buyer_org_id = ((SELECT auth.jwt()) -> 'app_metadata' ->> 'org_id')
    )
  );

DROP POLICY IF EXISTS "Samples visible to buyer, seller, or admin" ON public.samples;
CREATE POLICY "Samples visible to buyer, seller, or admin"
  ON public.samples FOR SELECT
  TO authenticated
  USING (
    buyer_org_id = ((SELECT auth.jwt()) -> 'app_metadata' ->> 'org_id')
    OR seller_org_id = ((SELECT auth.jwt()) -> 'app_metadata' ->> 'org_id')
    OR ((SELECT auth.jwt()) -> 'app_metadata' ->> 'role') = 'ADMIN'
  );

DROP POLICY IF EXISTS "Orders visible to buyer, seller, logistics, inspector, or admin" ON public.orders;
CREATE POLICY "Orders visible to buyer, seller, logistics, inspector, or admin"
  ON public.orders FOR SELECT
  TO authenticated
  USING (
    buyer_org_id = ((SELECT auth.jwt()) -> 'app_metadata' ->> 'org_id')
    OR seller_org_id = ((SELECT auth.jwt()) -> 'app_metadata' ->> 'org_id')
    OR ((SELECT auth.jwt()) -> 'app_metadata' ->> 'role') = 'ADMIN'
    OR EXISTS (
      SELECT 1 FROM public.shipments s
      WHERE s.order_id = id AND s.logistics_org_id = ((SELECT auth.jwt()) -> 'app_metadata' ->> 'org_id')
    )
    OR EXISTS (
      SELECT 1 FROM public.inspections i
      WHERE i.order_id = id AND i.inspector_org_id = ((SELECT auth.jwt()) -> 'app_metadata' ->> 'org_id')
    )
  );

DROP POLICY IF EXISTS "Shipments visible to buyer, seller, assigned logistics, or admin" ON public.shipments;
CREATE POLICY "Shipments visible to buyer, seller, assigned logistics, or admin"
  ON public.shipments FOR SELECT
  TO authenticated
  USING (
    buyer_org_id = ((SELECT auth.jwt()) -> 'app_metadata' ->> 'org_id')
    OR seller_org_id = ((SELECT auth.jwt()) -> 'app_metadata' ->> 'org_id')
    OR logistics_org_id = ((SELECT auth.jwt()) -> 'app_metadata' ->> 'org_id')
    OR ((SELECT auth.jwt()) -> 'app_metadata' ->> 'role') = 'ADMIN'
  );

DROP POLICY IF EXISTS "Batches visible to involved parties or admin" ON public.batches;
CREATE POLICY "Batches visible to involved parties or admin"
  ON public.batches FOR SELECT
  TO authenticated
  USING (
    seller_org_id = ((SELECT auth.jwt()) -> 'app_metadata' ->> 'org_id')
    OR ((SELECT auth.jwt()) -> 'app_metadata' ->> 'role') = 'ADMIN'
    OR EXISTS (
      SELECT 1 FROM public.orders o
      WHERE o.id = order_id AND o.buyer_org_id = ((SELECT auth.jwt()) -> 'app_metadata' ->> 'org_id')
    )
    OR EXISTS (
      SELECT 1 FROM public.inspections i
      WHERE i.order_id = order_id AND i.inspector_org_id = ((SELECT auth.jwt()) -> 'app_metadata' ->> 'org_id')
    )
  );

DROP POLICY IF EXISTS "Lots visible via batch parties or admin" ON public.lots;
CREATE POLICY "Lots visible via batch parties or admin"
  ON public.lots FOR SELECT
  TO authenticated
  USING (
    ((SELECT auth.jwt()) -> 'app_metadata' ->> 'role') = 'ADMIN'
    OR EXISTS (
      SELECT 1 FROM public.batches b
      JOIN public.orders o ON o.id = b.order_id
      WHERE b.id = batch_id AND (
        b.seller_org_id = ((SELECT auth.jwt()) -> 'app_metadata' ->> 'org_id')
        OR o.buyer_org_id = ((SELECT auth.jwt()) -> 'app_metadata' ->> 'org_id')
        OR EXISTS (
          SELECT 1 FROM public.inspections i
          WHERE i.order_id = o.id AND i.inspector_org_id = ((SELECT auth.jwt()) -> 'app_metadata' ->> 'org_id')
        )
      )
    )
  );

DROP POLICY IF EXISTS "Inspections visible to inspector, order buyer/seller, or admin" ON public.inspections;
CREATE POLICY "Inspections visible to inspector, order buyer/seller, or admin"
  ON public.inspections FOR SELECT
  TO authenticated
  USING (
    inspector_org_id = ((SELECT auth.jwt()) -> 'app_metadata' ->> 'org_id')
    OR ((SELECT auth.jwt()) -> 'app_metadata' ->> 'role') = 'ADMIN'
    OR EXISTS (
      SELECT 1 FROM public.orders o
      WHERE o.id = order_id AND (
        o.buyer_org_id = ((SELECT auth.jwt()) -> 'app_metadata' ->> 'org_id')
        OR o.seller_org_id = ((SELECT auth.jwt()) -> 'app_metadata' ->> 'org_id')
      )
    )
  );

DROP POLICY IF EXISTS "Business documents respect visibility scope" ON public.business_documents;
CREATE POLICY "Business documents respect visibility scope"
  ON public.business_documents FOR SELECT
  TO anon, authenticated
  USING (
    visibility_scope = 'PUBLIC_VERIFIED'
    OR organization_id = ((SELECT auth.jwt()) -> 'app_metadata' ->> 'org_id')
    OR ((SELECT auth.jwt()) -> 'app_metadata' ->> 'role') = 'ADMIN'
    OR (
      visibility_scope = 'ORDER_PARTIES'
      AND EXISTS (
        SELECT 1 FROM public.orders o
        WHERE o.id = linked_entity_id AND (
          o.buyer_org_id = ((SELECT auth.jwt()) -> 'app_metadata' ->> 'org_id')
          OR o.seller_org_id = ((SELECT auth.jwt()) -> 'app_metadata' ->> 'org_id')
        )
      )
    )
  );

DROP POLICY IF EXISTS "Messages visible only to sender, recipient, or admin" ON public.messages;
CREATE POLICY "Messages visible only to sender, recipient, or admin"
  ON public.messages FOR SELECT
  TO authenticated
  USING (
    sender_org_id = ((SELECT auth.jwt()) -> 'app_metadata' ->> 'org_id')
    OR recipient_org_id = ((SELECT auth.jwt()) -> 'app_metadata' ->> 'org_id')
    OR ((SELECT auth.jwt()) -> 'app_metadata' ->> 'role') = 'ADMIN'
  );

DROP POLICY IF EXISTS "Notifications visible only to recipient org or admin" ON public.notifications;
CREATE POLICY "Notifications visible only to recipient org or admin"
  ON public.notifications FOR SELECT
  TO authenticated
  USING (
    recipient_org_id = ((SELECT auth.jwt()) -> 'app_metadata' ->> 'org_id')
    OR ((SELECT auth.jwt()) -> 'app_metadata' ->> 'role') = 'ADMIN'
  );

DROP POLICY IF EXISTS "Audit logs visible only to admin" ON public.audit_logs;
CREATE POLICY "Audit logs visible only to admin"
  ON public.audit_logs FOR SELECT
  TO authenticated
  USING (((SELECT auth.jwt()) -> 'app_metadata' ->> 'role') = 'ADMIN');

DROP POLICY IF EXISTS "User preferences restricted to owner" ON public.user_preferences;
CREATE POLICY "User preferences restricted to owner"
  ON public.user_preferences FOR ALL
  TO authenticated
  USING (user_id = ((SELECT auth.jwt()) -> 'app_metadata' ->> 'user_id'))
  WITH CHECK (user_id = ((SELECT auth.jwt()) -> 'app_metadata' ->> 'user_id'));

DROP POLICY IF EXISTS "Contact inquiries readable only by admin" ON public.contact_inquiries;
CREATE POLICY "Contact inquiries readable only by admin"
  ON public.contact_inquiries FOR SELECT
  TO authenticated
  USING (((SELECT auth.jwt()) -> 'app_metadata' ->> 'role') = 'ADMIN');
