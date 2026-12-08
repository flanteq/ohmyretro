CREATE TABLE public.ai_profile_sharing (
  id uuid PRIMARY KEY DEFAULT public.uuid_generate_v4(),
  requester_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  profile_owner_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  operation text NOT NULL CHECK (operation ~ '^[a-z][a-z0-9_]{0,62}$'),
  scope text NOT NULL CHECK (scope ~ '^[a-z][a-z0-9_]{0,62}$'),
  profile_type text NOT NULL CHECK (profile_type IN ('generative', 'embedding')),
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'accepted', 'declined', 'revoked', 'invalidated')),
  -- Keep the approved identity and name in the consent record after profile deletion.
  profile_id uuid,
  profile_name text,
  route_revision bigint CHECK (route_revision > 0),
  route_binding text CHECK (route_binding ~ '^[0-9a-f]{64}$'),
  usage_limit integer CHECK (usage_limit > 0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (id, operation),
  CHECK (requester_id <> profile_owner_id),
  CHECK (
    (status IN ('pending', 'declined') AND profile_id IS NULL AND profile_name IS NULL
      AND route_revision IS NULL AND route_binding IS NULL AND usage_limit IS NULL)
    OR
    (status IN ('accepted', 'revoked', 'invalidated') AND profile_id IS NOT NULL AND profile_name IS NOT NULL
      AND route_revision IS NOT NULL AND route_binding IS NOT NULL AND usage_limit IS NOT NULL)
  )
);

CREATE UNIQUE INDEX ai_profile_sharing_one_pending
  ON public.ai_profile_sharing (requester_id, profile_owner_id, operation, scope, profile_type)
  WHERE status = 'pending';
CREATE INDEX ai_profile_sharing_requester ON public.ai_profile_sharing (requester_id, created_at DESC, id);
CREATE INDEX ai_profile_sharing_owner ON public.ai_profile_sharing (profile_owner_id, created_at DESC, id);
CREATE INDEX ai_profile_sharing_active_profile
  ON public.ai_profile_sharing (profile_owner_id, profile_id) WHERE status = 'accepted';

CREATE TABLE public.ai_profile_usage (
  operation text NOT NULL,
  launch_id uuid NOT NULL,
  sharing_id uuid NOT NULL,
  units integer NOT NULL CHECK (units > 0),
  state text NOT NULL CHECK (state IN ('reserved', 'consumed', 'released')),
  PRIMARY KEY (operation, launch_id),
  FOREIGN KEY (sharing_id, operation) REFERENCES public.ai_profile_sharing (id, operation) ON DELETE CASCADE
);

CREATE INDEX ai_profile_usage_grant ON public.ai_profile_usage (sharing_id, operation, state);

CREATE FUNCTION public.invalidate_ai_profile_sharing() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_TABLE_NAME = 'user_ai_named_profiles' THEN
    UPDATE public.ai_profile_sharing SET status = 'invalidated'
      WHERE profile_owner_id = OLD.user_id AND profile_id = OLD.id AND status = 'accepted';
  ELSE
    UPDATE public.ai_profile_sharing s SET status = 'invalidated'
      FROM public.user_ai_named_profiles n
      WHERE n.user_id = OLD.user_id AND n.legacy AND s.profile_id = n.id
        AND s.profile_owner_id = n.user_id AND s.status = 'accepted';
  END IF;
  RETURN NULL;
END;
$$;

CREATE TRIGGER invalidate_ai_profile_sharing_on_route_change
  AFTER UPDATE OF route_revision ON public.user_ai_named_profiles
  FOR EACH ROW WHEN (OLD.route_revision IS DISTINCT FROM NEW.route_revision)
  EXECUTE FUNCTION public.invalidate_ai_profile_sharing();
CREATE TRIGGER invalidate_ai_profile_sharing_on_profile_delete
  AFTER DELETE ON public.user_ai_named_profiles
  FOR EACH ROW EXECUTE FUNCTION public.invalidate_ai_profile_sharing();
CREATE TRIGGER invalidate_ai_profile_sharing_on_legacy_route_change
  AFTER UPDATE OF revision ON public.user_ai_profiles
  FOR EACH ROW WHEN (OLD.revision IS DISTINCT FROM NEW.revision)
  EXECUTE FUNCTION public.invalidate_ai_profile_sharing();

-- Release only a reservation. The ledger survives pruning jobs and deleting boards.
CREATE FUNCTION public.release_ai_summary_profile_reservation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE public.ai_profile_usage SET state = 'released'
    WHERE operation = 'summary' AND launch_id = OLD.id AND state = 'reserved';
  RETURN NULL;
END;
$$;

CREATE TRIGGER release_ai_summary_profile_reservation_on_terminal
  AFTER UPDATE OF terminal_at ON public.ai_summary_jobs
  FOR EACH ROW WHEN (OLD.terminal_at IS NULL AND NEW.terminal_at IS NOT NULL
    AND NEW.first_attempt_intent_at IS NULL AND OLD.route_snapshot->'selection'->>'source' = 'shared')
  EXECUTE FUNCTION public.release_ai_summary_profile_reservation();
CREATE TRIGGER release_ai_summary_profile_reservation_on_delete
  AFTER DELETE ON public.ai_summary_jobs
  FOR EACH ROW WHEN (OLD.first_attempt_intent_at IS NULL AND OLD.route_snapshot->'selection'->>'source' = 'shared')
  EXECUTE FUNCTION public.release_ai_summary_profile_reservation();
