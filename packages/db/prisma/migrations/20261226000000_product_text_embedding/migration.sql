-- What a product is, next to what its image looks like. Similar products need both.
CREATE TABLE product_text_embedding (
  product_id INTEGER NOT NULL,
  profile_id INTEGER NOT NULL,
  text_hash CHAR(32) NOT NULL,
  embedding halfvec(768) NOT NULL,
  CONSTRAINT product_text_embedding_pkey PRIMARY KEY (product_id, profile_id),
  CONSTRAINT fk_product_text_embedding_product_id FOREIGN KEY (product_id)
    REFERENCES product(id) ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT fk_product_text_embedding_profile_id FOREIGN KEY (profile_id)
    REFERENCES embedding_profile(id) ON DELETE RESTRICT ON UPDATE CASCADE
);
