BEGIN;

CREATE EXTENSION IF NOT EXISTS unaccent;
CREATE TEXT SEARCH CONFIGURATION product_search (COPY = pg_catalog.simple);
ALTER TEXT SEARCH CONFIGURATION product_search
  ALTER MAPPING FOR word, hword, hword_part
  WITH unaccent, pg_catalog.simple;

ALTER TABLE product ADD COLUMN search_document tsvector;

CREATE OR REPLACE FUNCTION product_search_text() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.search_text := NEW.name || ' ' || COALESCE(NEW.description, '');
  NEW.search_document :=
    setweight(to_tsvector('product_search', NEW.name), 'A') ||
    setweight(to_tsvector('product_search', COALESCE(NEW.description, '')), 'B');
  RETURN NEW;
END;
$$;

DROP TRIGGER tr_product_search_text ON product;
CREATE TRIGGER tr_product_search_text
  BEFORE INSERT OR UPDATE OF name, description, search_text, search_document ON product
  FOR EACH ROW EXECUTE FUNCTION product_search_text();

-- Run existing rows through the same trigger as future writes.
UPDATE product SET search_document = NULL;
CREATE INDEX ix_product_search_document ON product USING GIN (search_document);

COMMIT;
