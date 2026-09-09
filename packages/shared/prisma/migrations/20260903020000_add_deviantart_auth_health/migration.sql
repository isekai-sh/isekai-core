-- Additive OAuth health state used to serialize refresh-token rotation and
-- surface provider-confirmed reauthorization requirements.
CREATE TYPE "DeviantArtAuthState" AS ENUM ('active', 'reauth_required');

ALTER TABLE "users"
  ADD COLUMN "deviantart_auth_state" "DeviantArtAuthState" NOT NULL DEFAULT 'active',
  ADD COLUMN "credential_version" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "last_token_validated_at" TIMESTAMP(3),
  ADD COLUMN "last_refresh_attempt_at" TIMESTAMP(3),
  ADD COLUMN "auth_failure_code" TEXT,
  ADD COLUMN "auth_failure_at" TIMESTAMP(3),
  ADD COLUMN "refresh_lease_owner" TEXT,
  ADD COLUMN "refresh_lease_expires_at" TIMESTAMP(3);

CREATE INDEX "users_deviantart_auth_state_idx" ON "users"("deviantart_auth_state");
CREATE INDEX "users_token_expires_at_idx" ON "users"("token_expires_at");
