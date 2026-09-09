CREATE TABLE "automation_schedule_occurrences" (
  "id" TEXT NOT NULL,
  "rule_id" TEXT NOT NULL,
  "scheduled_for" TIMESTAMP(3) NOT NULL,
  "claimed_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "automation_schedule_occurrences_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "automation_schedule_occurrences_rule_id_scheduled_for_key"
  ON "automation_schedule_occurrences"("rule_id", "scheduled_for");

CREATE INDEX "automation_schedule_occurrences_scheduled_for_idx"
  ON "automation_schedule_occurrences"("scheduled_for");

ALTER TABLE "automation_schedule_occurrences"
  ADD CONSTRAINT "automation_schedule_occurrences_rule_id_fkey"
  FOREIGN KEY ("rule_id") REFERENCES "automation_schedule_rules"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;
