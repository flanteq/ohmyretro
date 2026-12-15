CREATE TABLE retro_analytics.topic_recurrence_cards (
  series_id uuid NOT NULL,
  topic_id uuid NOT NULL,
  resolution_id uuid NOT NULL,
  board_id uuid NOT NULL REFERENCES public.boards(id) ON DELETE CASCADE,
  card_id uuid NOT NULL REFERENCES public.column_cards(id) ON DELETE CASCADE,
  version_digest text NOT NULL CHECK (version_digest ~ '^[0-9a-f]{64}$'),
  decision text NOT NULL CHECK (decision IN ('pending','include','confirm','exclude','dismiss')),
  PRIMARY KEY (series_id,topic_id,resolution_id,card_id,version_digest),
  FOREIGN KEY (series_id,topic_id) REFERENCES retro_analytics.topics(series_id,id) ON DELETE CASCADE
);

CREATE INDEX analytics_recurrence_cards_source ON retro_analytics.topic_recurrence_cards(series_id,card_id);
CREATE INDEX analytics_recurrence_cards_board ON retro_analytics.topic_recurrence_cards(board_id);
