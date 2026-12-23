-- ===========================================================================
-- 1to1OS Business — clothing stores: one product in sizes and colours.
--
-- MIGRATION IMPLICATIONS — DOCUMENT 27 RULE 31
--   What data exists:   none is changed. Every existing product stays an
--                       ordinary product (is_style false, no style).
--   In-flight records:  none.
--   Reversibility:      drop the new columns and the index (the enum value
--                       stays).
--
--   - A style keeps its sizes and colours in the owner's order (S, M, L).
--
--   - A style is a product that is not sold itself (a "Linen shirt"). Its
--     variants are ordinary products — one per size and colour — each with
--     its own SKU, barcode, price and stock, so the till, buying, counts,
--     returns and receipts work on them unchanged.
--   - A size and colour taken off the grid leaves its variant discontinued (its
--     history stays); putting it back makes it active again.
-- ===========================================================================

ALTER TYPE "audit_action" ADD VALUE IF NOT EXISTS 'supermarket_product.style_changed';

ALTER TABLE "products"
  ADD COLUMN "is_style" BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN "style_id" UUID REFERENCES "products"("id") ON DELETE RESTRICT,
  ADD COLUMN "size" VARCHAR(40),
  ADD COLUMN "colour" VARCHAR(40),
  ADD COLUMN "style_sizes" VARCHAR(40)[] NOT NULL DEFAULT '{}',
  ADD COLUMN "style_colours" VARCHAR(40)[] NOT NULL DEFAULT '{}',
  ADD CONSTRAINT "products_style_variant_check" CHECK (
    ("style_id" IS NULL OR "is_style" = FALSE)
  );

-- One variant per size and colour of a style.
CREATE UNIQUE INDEX "products_style_size_colour_key"
  ON "products" ("style_id", COALESCE("size", ''), COALESCE("colour", ''))
  WHERE "style_id" IS NOT NULL;
CREATE INDEX "products_style_id_idx" ON "products" ("style_id");
