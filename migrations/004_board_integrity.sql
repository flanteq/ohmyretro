-- The entrypoint runs each file in one transaction. Dirty installations stop here;
-- no users, cards, votes, comments or timers are repaired/deleted by this migration.
LOCK TABLE users, boards, board_columns, column_cards, card_likes, card_comments, board_timer
  IN SHARE ROW EXCLUSIVE MODE;

DO $$
DECLARE violations jsonb;
BEGIN
  SELECT jsonb_build_object(
    'card_authors', (SELECT count(*) FROM column_cards c LEFT JOIN users u ON u.id=c.author_id WHERE u.id IS NULL),
    'like_authors', (SELECT count(*) FROM card_likes l LEFT JOIN users u ON u.id=l.author_id WHERE u.id IS NULL),
    'comment_authors', (SELECT count(*) FROM card_comments c LEFT JOIN users u ON u.id=c.author_id WHERE u.id IS NULL),
    'missing_parents', (SELECT count(*) FROM column_cards c LEFT JOIN column_cards p ON p.id=c.parent_id WHERE c.parent_id IS NOT NULL AND p.id IS NULL),
    'self_parents', (SELECT count(*) FROM column_cards WHERE parent_id=id),
    'cross_column_parents', (SELECT count(*) FROM column_cards c JOIN column_cards p ON p.id=c.parent_id WHERE c.column_id<>p.column_id),
    'nested_parents', (SELECT count(*) FROM column_cards c JOIN column_cards p ON p.id=c.parent_id WHERE p.parent_id IS NOT NULL),
    'nonpositive_timers', (SELECT count(*) FROM board_timer WHERE duration_minutes<=0)
  ) INTO violations;
  IF EXISTS (SELECT 1 FROM jsonb_each_text(violations) WHERE value::bigint<>0) THEN
    RAISE EXCEPTION 'R1 integrity preflight failed; violation counts: %', violations;
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='column_cards'::regclass AND conname='r1_cards_author_fk') THEN
    ALTER TABLE column_cards ADD CONSTRAINT r1_cards_author_fk FOREIGN KEY(author_id) REFERENCES users(id) ON DELETE RESTRICT;
    ALTER TABLE column_cards ADD CONSTRAINT r1_cards_parent_fk FOREIGN KEY(parent_id) REFERENCES column_cards(id) ON DELETE NO ACTION DEFERRABLE INITIALLY DEFERRED;
    ALTER TABLE column_cards ADD CONSTRAINT r1_cards_not_self CHECK(parent_id IS NULL OR parent_id<>id);
    ALTER TABLE card_likes ADD CONSTRAINT r1_likes_author_fk FOREIGN KEY(author_id) REFERENCES users(id) ON DELETE RESTRICT;
    ALTER TABLE card_comments ADD CONSTRAINT r1_comments_author_fk FOREIGN KEY(author_id) REFERENCES users(id) ON DELETE RESTRICT;
    ALTER TABLE board_timer ADD CONSTRAINT r1_timer_duration_positive CHECK(duration_minutes>0);
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS r1_cards_parent_idx ON column_cards(parent_id) WHERE parent_id IS NOT NULL;

CREATE OR REPLACE FUNCTION r1_check_card_family() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE current_board uuid;
BEGIN
  SELECT col.board_id INTO current_board FROM column_cards c JOIN board_columns col ON col.id=c.column_id WHERE c.id=NEW.id;
  IF current_board IS NULL THEN RETURN NULL; END IF;
  -- Also serialize direct SQL checks. Validation is a separate statement after
  -- waiting for the lock, so READ COMMITTED sees the preceding writer's commit.
  PERFORM id FROM boards WHERE id=current_board FOR UPDATE;
  IF EXISTS (
    SELECT 1 FROM column_cards c LEFT JOIN column_cards p ON p.id=c.parent_id
    WHERE c.id=NEW.id AND (
      (c.parent_id IS NOT NULL AND (p.id IS NULL OR p.column_id<>c.column_id OR p.parent_id IS NOT NULL))
      OR EXISTS (SELECT 1 FROM column_cards child WHERE child.parent_id=c.id
        AND (child.column_id<>c.column_id OR c.parent_id IS NOT NULL))
    )
  ) THEN RAISE EXCEPTION 'CARD_FAMILY_INVALID'; END IF;
  RETURN NULL;
END $$;

DROP TRIGGER IF EXISTS r1_card_family_integrity ON column_cards;
CREATE CONSTRAINT TRIGGER r1_card_family_integrity AFTER INSERT OR UPDATE ON column_cards
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION r1_check_card_family();
