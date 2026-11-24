-- Existing boards remain ordinary. Authorship is retained for server policy.
ALTER TABLE boards ADD COLUMN anonymous boolean NOT NULL DEFAULT false;

CREATE FUNCTION board_anonymity_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.anonymous IS DISTINCT FROM OLD.anonymous THEN
    RAISE EXCEPTION 'BOARD_ANONYMOUS_IMMUTABLE' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER board_anonymity_immutable BEFORE UPDATE OF anonymous ON boards
FOR EACH ROW EXECUTE FUNCTION board_anonymity_immutable();
