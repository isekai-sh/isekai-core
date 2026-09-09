ALTER TABLE "automations"
  ADD COLUMN "subscription_target_tier_names" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];

ALTER TABLE "subscription_queue"
  ADD COLUMN "target_tier_names" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  ADD COLUMN "requires_multi_tier" BOOLEAN NOT NULL DEFAULT false;

-- Preserve every existing configuration and queue item as the exact singleton
-- target it represented before this migration. Historical queue rows remain
-- audit snapshots and their idempotency keys are intentionally not rewritten.
UPDATE "automations"
SET "subscription_target_tier_names" = ARRAY["subscription_tier_name"]
WHERE "kind" = 'subscription' AND "subscription_tier_name" IS NOT NULL;

UPDATE "subscription_queue"
SET "target_tier_names" = ARRAY["target_tier_name"],
    "requires_multi_tier" = false;

ALTER TABLE "automations"
  ADD CONSTRAINT "automations_subscription_target_tiers_check"
  CHECK (
    "kind" <> 'subscription'
    OR (
      "subscription_tier_name" IS NOT NULL
      AND cardinality("subscription_target_tier_names") BETWEEN 1 AND 10
      AND "subscription_tier_name" = ANY("subscription_target_tier_names")
    )
  );

ALTER TABLE "subscription_queue"
  ADD CONSTRAINT "subscription_queue_target_tiers_check"
  CHECK (
    cardinality("target_tier_names") BETWEEN 1 AND 10
    AND "target_tier_name" = ANY("target_tier_names")
    AND "requires_multi_tier" = (cardinality("target_tier_names") > 1)
  );
