CREATE TABLE retro_analytics.card_embeddings (
  series_id uuid NOT NULL REFERENCES public.retro_series(id) ON DELETE CASCADE,
  board_id uuid NOT NULL REFERENCES public.boards(id) ON DELETE CASCADE,
  card_id uuid NOT NULL REFERENCES public.column_cards(id) ON DELETE CASCADE,
  lifecycle_generation bigint NOT NULL CHECK (lifecycle_generation >= 0),
  space_key text NOT NULL CHECK (space_key ~ '^[0-9a-f]{64}$'),
  reuse_scope_key text NOT NULL CHECK (reuse_scope_key ~ '^[0-9a-f]{64}$'),
  input_digest text NOT NULL CHECK (input_digest ~ '^[0-9a-f]{64}$'),
  embedding public.vector NOT NULL CHECK (public.vector_norm(embedding) > 0),
  PRIMARY KEY (series_id, card_id)
);

CREATE INDEX analytics_card_embeddings_board_idx
  ON retro_analytics.card_embeddings (board_id);
CREATE INDEX analytics_card_embeddings_card_idx
  ON retro_analytics.card_embeddings (card_id);
