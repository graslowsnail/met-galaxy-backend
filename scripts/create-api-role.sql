-- Least-privilege login for the running API (src/). Run as neondb_owner over the direct
-- (non-pooler) connection. Migrations and offline scripts keep using neondb_owner.
--
-- The role starts as NOLOGIN with a random throwaway password, because Neon can only reset
-- a password that already exists. Afterwards, on the same branch:
--   1. neon roles reset-password met_galaxy_api --project-id <project> --branch <branch>
--   2. ALTER ROLE met_galaxy_api LOGIN;
--
-- Do not create this role in the Neon Console or API: it would join neon_superuser, which can
-- read neon_auth. New tables are not covered automatically, so a migration that adds a table
-- the API uses must also GRANT access to it.

BEGIN;

DO $$
BEGIN
  EXECUTE format('CREATE ROLE met_galaxy_api NOLOGIN PASSWORD %L', 'Tmp!' || gen_random_uuid());
END
$$;

GRANT CONNECT ON DATABASE neondb TO met_galaxy_api;
GRANT USAGE ON SCHEMA public TO met_galaxy_api;

GRANT SELECT ON
  "met-galaxy_artwork",
  "met-galaxy_image_asset",
  "met-galaxy_image_asset_canonical"
TO met_galaxy_api;

-- Columns filled in from the Met API by src/lib/artworkMetadata.ts
GRANT UPDATE (
  "title",
  "artist",
  "date",
  "department",
  "culture",
  "medium",
  "creditLine",
  "accessionNumber",
  "objectUrl",
  "metMetadataFetchedAt"
) ON "met-galaxy_artwork" TO met_galaxy_api;

GRANT SELECT, INSERT, DELETE ON "met-galaxy_artwork_like" TO met_galaxy_api;

GRANT SELECT, INSERT, UPDATE ("username") ON "met-galaxy_game_player" TO met_galaxy_api;
GRANT SELECT, INSERT, UPDATE ("userId") ON "met-galaxy_game_result" TO met_galaxy_api;

COMMIT;
