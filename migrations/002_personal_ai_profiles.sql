CREATE TABLE public.user_ai_named_profiles (
  id uuid PRIMARY KEY DEFAULT public.uuid_generate_v4(),
  user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  name text NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 80),
  type text NOT NULL CHECK (type IN ('generative', 'embedding')),
  revision bigint NOT NULL DEFAULT 1 CHECK (revision > 0),
  route_revision bigint NOT NULL DEFAULT 1 CHECK (route_revision > 0),
  is_default boolean NOT NULL DEFAULT false,
  legacy boolean NOT NULL DEFAULT false,
  provider_override jsonb,
  transport_mode text CHECK (transport_mode IN ('direct', 'global_proxy')),
  credential_generation bigint NOT NULL DEFAULT 0 CHECK (credential_generation >= 0),
  secret_envelope jsonb,
  CHECK (provider_override IS NULL OR (jsonb_typeof(provider_override) = 'object' AND octet_length(provider_override::text) <= 16384)),
  CHECK (secret_envelope IS NULL OR (jsonb_typeof(secret_envelope) = 'object' AND octet_length(secret_envelope::text) <= 24576)),
  CHECK ((legacy AND type = 'generative' AND provider_override IS NULL AND transport_mode IS NULL AND secret_envelope IS NULL AND credential_generation = 0)
    OR (NOT legacy AND provider_override IS NOT NULL AND transport_mode IS NOT NULL))
);

CREATE INDEX ai_named_profiles_owner ON public.user_ai_named_profiles(user_id, type, id);
CREATE UNIQUE INDEX ai_named_profiles_default ON public.user_ai_named_profiles(user_id, type) WHERE is_default;
CREATE UNIQUE INDEX ai_named_profiles_legacy ON public.user_ai_named_profiles(user_id) WHERE legacy;

-- The original rows remain the sole source of their current route and key.
-- Existing AES-GCM binding, settings revisions and frozen jobs remain valid.
INSERT INTO public.user_ai_named_profiles(user_id, name, type, is_default, legacy)
SELECT user_id, 'Personal AI', 'generative', true, true
FROM public.user_ai_profiles WHERE provider_override IS NOT NULL;
