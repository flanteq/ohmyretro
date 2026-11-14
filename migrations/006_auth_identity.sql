DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM users WHERE type IN ('google','github','ldap') AND (external_id IS NULL OR btrim(external_id)=''))
    OR EXISTS (SELECT 1 FROM users WHERE type IN ('google','github','ldap') GROUP BY type,external_id HAVING count(*)>1)
  THEN RAISE EXCEPTION 'AUTH_IDENTITY_PREFLIGHT_FAILED'; END IF;
END $$;
ALTER TABLE users ADD CONSTRAINT users_external_identity_required CHECK(type NOT IN ('google','github','ldap') OR (external_id IS NOT NULL AND btrim(external_id)<>''));
CREATE UNIQUE INDEX users_external_identity_unique ON users(type,external_id) WHERE type IN ('google','github','ldap');
