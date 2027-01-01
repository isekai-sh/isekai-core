import {
  canonicalizeSubscriptionTierNames,
  dueBy,
  freshDrafts,
  makeSubscriptionIdempotencyKey,
  NO_FILE_MAY_BE_LIVE,
  NO_FILE_WAS_PUBLISHED,
  notRunning,
  stagedDrafts,
  startRule,
  uncheckedDrafts,
  withoutNextRun,
} from '@isekai/shared';
import { serverTimeZone } from '@isekai/shared/env';
import {
  formatDateTime,
  nextDayOf,
  planRun,
  postsPerRun,
  startOfDay,
  type PlannedRun,
} from '@isekai/shared/schedule';
import { logFailure } from '@isekai/shared/service';
import {
  prisma,
  Automation,
  AutomationScheduleRule,
  AutomationDefaultValue,
  Deviation,
  DeviationFile,
} from '../db/index.js';
import type { Prisma } from '../db/index.js';
import { scheduleDeviation } from '../queues/deviation-publisher.js';
import { runAfterStart, runOnCron } from './background.js';

/**
 * Auto-Scheduler System
 *
 * Takes drafts for publishing or for subscribers when an automation's rules say so.
 *
 * Every rule has its next run saved in the database. Each minute, the rules whose time has come
 * are claimed one by one: the claim moves the rule to its next run and creates the log entry in
 * one transaction, before any draft is taken. So a planned time runs at most once, also with two
 * publishers or after a crash in the middle of a run.
 */

/** Saved when a run starts, and replaced when it ends. */
const UNFINISHED_RUN = 'This run was interrupted before it finished.';

interface AutomationWithRelations extends Automation {
  scheduleRules: AutomationScheduleRule[];
  defaultValues: AutomationDefaultValue[];
}

/** A claimed run. Drafts are counted on its log entry in the transaction that takes them. */
interface Run {
  automation: AutomationWithRelations;
  logId: string;
}

type DraftCandidate = Deviation & { files: DeviationFile[] };

/**
 * Main auto-scheduler function
 */
async function runAutoScheduler(): Promise<void> {
  try {
    const now = new Date();
    const timeZone = serverTimeZone();
    await startRulesWithoutNextRun(now, timeZone);

    const due = { enabled: true, ...dueBy(now, timeZone) };
    const automations = await prisma.automation.findMany({
      where: {
        enabled: true,
        user: { deviantArtAuthState: 'active' },
        scheduleRules: { some: due },
      },
      include: {
        scheduleRules: { where: due, orderBy: { priority: 'asc' } },
        defaultValues: true,
      },
    });

    for (const automation of automations) {
      try {
        await processAutomation(automation, timeZone);
      } catch (error) {
        logFailure(`[Auto-Scheduler] Failed to process automation ${automation.id}:`, error);
      }
    }
  } catch (error) {
    logFailure('[Auto-Scheduler] Critical error in scheduler:', error);
  }
}

/**
 * Calculate the next run of rules that have none for the server's timezone: after an upgrade, or
 * after TZ was changed. They keep their hours, and the next run is always in the future.
 */
async function startRulesWithoutNextRun(now: Date, timeZone: string): Promise<void> {
  const rules = await prisma.automationScheduleRule.findMany({
    where: { enabled: true, automation: { enabled: true }, ...withoutNextRun(timeZone) },
  });
  for (const rule of rules) {
    try {
      const next = await startRule(prisma, rule, now, timeZone);
      // Unless it was edited or started by another publisher in the meantime
      await prisma.automationScheduleRule.updateMany({
        where: { id: rule.id, updatedAt: rule.updatedAt, ...withoutNextRun(timeZone) },
        data: next,
      });
    } catch (error) {
      logFailure(`[Auto-Scheduler] Could not plan rule ${rule.id}:`, error);
    }
  }
}

/**
 * Lock an automation, so that it is not edited or run twice at the same time.
 *
 * @returns a function that releases the lock, or null if it is running already
 */
async function lockAutomation(id: string): Promise<(() => Promise<void>) | null> {
  const lockedAt = new Date();
  const lock = await prisma.automation.updateMany({
    where: { id, ...notRunning(lockedAt) },
    data: { isExecuting: true, lastExecutionLock: lockedAt },
  });
  if (lock.count === 0) return null;

  // After a very long run, the lock may belong to someone else by now
  return async () => {
    await prisma.automation.updateMany({
      where: { id, lastExecutionLock: lockedAt },
      data: { isExecuting: false, lastExecutionLock: null },
    });
  };
}

/** Run the rules of an automation that are due, each by itself. */
async function processAutomation(
  automation: AutomationWithRelations,
  timeZone: string
): Promise<void> {
  const release = await lockAutomation(automation.id);
  if (!release) {
    console.log(`[Auto-Scheduler] Automation ${automation.id} is already executing, skipping`);
    return;
  }

  try {
    for (const rule of automation.scheduleRules) {
      try {
        const logId = await claimRun(rule, new Date(), timeZone);
        if (logId) await executeRun({ automation, logId }, postsPerRun(rule));
      } catch (error) {
        logFailure(`[Auto-Scheduler] Rule ${rule.id} of ${automation.id} failed:`, error);
      }
    }
  } finally {
    await release();
  }
}

/**
 * Claim the planned run of a rule and move the rule to its next one.
 *
 * @returns the id of the run's log entry, or null if there is nothing to run
 */
async function claimRun(
  rule: AutomationScheduleRule,
  now: Date,
  timeZone: string
): Promise<string | null> {
  const run = planRun(rule, rule.nextRunAt!, now, timeZone);

  return prisma.$transaction(async (tx) => {
    const claimed = await tx.automationScheduleRule.updateMany({
      where: {
        id: rule.id,
        enabled: true,
        nextRunAt: rule.nextRunAt,
        nextRunTimezone: timeZone,
        // Not if it was edited since it was read
        updatedAt: rule.updatedAt,
        automation: { enabled: true },
      },
      data: { nextRunAt: run.next },
    });
    if (claimed.count === 0) return null;

    if (rule.type === 'daily_quota' && (await isQuotaReached(tx, rule, now, timeZone))) {
      await tx.automationScheduleRule.update({
        where: { id: rule.id },
        data: { nextRunAt: nextDayOf(rule, now, timeZone) },
      });
      return null;
    }

    const isNew = run.isDue && (await saveOccurrence(tx, rule, run, timeZone));
    if (run.isDue && !isNew) return null;

    const log = await tx.automationExecutionLog.create({
      data: {
        automationId: rule.automationId,
        ruleId: rule.id,
        triggeredByRuleType: rule.type,
        scheduledCount: 0,
        errorMessage: run.isDue
          ? UNFINISHED_RUN
          : `Skipped the run of ${formatDateTime(run.slot, timeZone, now)}, because it was missed on an earlier day.`,
      },
    });
    return run.isDue ? log.id : null;
  });
}

/** The record that a planned time has run. False if it has run before. */
async function saveOccurrence(
  tx: Prisma.TransactionClient,
  rule: AutomationScheduleRule,
  run: PlannedRun,
  timeZone: string
): Promise<boolean> {
  const saved = await tx.automationScheduleOccurrence.createMany({
    data: [{ ruleId: rule.id, scheduledFor: run.slot, timezone: timeZone }],
    skipDuplicates: true,
  });
  return saved.count === 1;
}

async function isQuotaReached(
  tx: Prisma.TransactionClient,
  rule: AutomationScheduleRule,
  now: Date,
  timeZone: string
): Promise<boolean> {
  const today = await tx.automationExecutionLog.aggregate({
    where: {
      automationId: rule.automationId,
      executedAt: { gte: startOfDay(now, timeZone) },
      // Without a rule: logged earlier today by a version that did not save it
      OR: [{ ruleId: rule.id }, { ruleId: null, triggeredByRuleType: 'daily_quota' }],
    },
    _sum: { scheduledCount: true },
  });
  return (today._sum.scheduledCount ?? 0) >= (rule.dailyQuota ?? 0);
}

/** Take the drafts of a claimed run and complete its log entry. */
async function executeRun(run: Run, count: number): Promise<void> {
  const { automation } = run;
  try {
    let problem: string | null = null;
    if (automation.kind === 'subscription') {
      const queued = await prepareDraftsForSubscribers(run, count);
      if (queued === 0) {
        problem = automation.subscriptionDryRun
          ? 'No eligible drafts available'
          : 'No dry-run-verified Sta.sh drafts available';
      }
      console.log(
        `[Auto-Scheduler] Prepared ${queued}/${count} draft(s) for subscriber submission`
      );
    } else {
      const { claimed, failed } = await claimDrafts(run, count, scheduleDraft);
      if (claimed + failed === 0) {
        problem = 'No drafts available';
        console.log(`[Auto-Scheduler] No drafts available for user ${automation.userId}`);
      } else {
        console.log(
          `[Auto-Scheduler] Successfully scheduled ${claimed}/${claimed + failed} deviation(s)`
        );
      }
    }
    await finishLog(run.logId, problem);
  } catch (error) {
    await finishLog(run.logId, error instanceof Error ? error.message : 'Unknown error').catch(
      (logError) => logFailure(`[Auto-Scheduler] Could not log ${automation.id}:`, logError)
    );
    throw error;
  }
}

async function finishLog(logId: string, errorMessage: string | null): Promise<void> {
  await prisma.automationExecutionLog.update({ where: { id: logId }, data: { errorMessage } });
}

/** Count drafts on the run, in the transaction that takes them. */
async function countTaken(tx: Prisma.TransactionClient, run: Run, count: number): Promise<void> {
  if (count === 0) return;
  await tx.automationExecutionLog.update({
    where: { id: run.logId },
    data: { scheduledCount: { increment: count } },
  });
}

function subscriptionIdempotencyKey(
  deviationId: string,
  automation: AutomationWithRelations,
  dryRun: boolean
): string {
  return makeSubscriptionIdempotencyKey({
    deviationId,
    targetTierId: automation.subscriptionTierId,
    primaryTierName: automation.subscriptionTierName!,
    targetTierNames: subscriptionTargetTierNames(automation),
    dryRun,
  });
}

function subscriptionTargetTierNames(automation: AutomationWithRelations): string[] {
  if (!automation.subscriptionTierName) {
    throw new Error('Subscription workflow has no primary tier name');
  }
  return canonicalizeSubscriptionTierNames(
    automation.subscriptionTargetTierNames?.length
      ? automation.subscriptionTargetTierNames
      : [automation.subscriptionTierName],
    automation.subscriptionTierName
  );
}

async function prepareDraftsForSubscribers(run: Run, count: number): Promise<number> {
  const { automation } = run;
  const isLive = !automation.subscriptionDryRun;
  const target = {
    userId: automation.userId,
    tierName: automation.subscriptionTierName!,
    tierNames: subscriptionTargetTierNames(automation),
  };

  // Prefer drafts already uploaded to Sta.sh. A live browser mutation is only
  // eligible after a completed dry run captured the exact Sta.sh URL.
  let queued = await queueStagedDrafts(run, stagedDrafts(target, !isLive), !isLive, count);

  // A live automation first creates a dry-run validation job for any Sta.sh
  // draft that has not been verified yet. Completing that dry run atomically
  // promotes the item into the live queue in the backend.
  if (queued < count && isLive) {
    queued += await queueStagedDrafts(run, uncheckedDrafts(target), true, count - queued);
  }

  // Fresh drafts always enter through Sta.sh and the browser dry-run gate.
  // For live automations, the completion route creates the live queue item.
  if (queued < count) {
    const { claimed } = await claimDrafts(run, count - queued, stageDraftForSubscription);
    queued += claimed;
  }

  return queued;
}

function subscriptionJob(
  automation: AutomationWithRelations,
  deviationId: string,
  dryRun: boolean
): Prisma.SubscriptionQueueCreateManyInput {
  const targetTierNames = subscriptionTargetTierNames(automation);
  return {
    userId: automation.userId,
    deviationId,
    automationId: automation.id,
    targetTierId: automation.subscriptionTierId,
    targetTierName: automation.subscriptionTierName!,
    targetTierNames,
    requiresMultiTier: targetTierNames.length > 1,
    dryRun,
    idempotencyKey: subscriptionIdempotencyKey(deviationId, automation, dryRun),
  };
}

/** Create browser jobs for up to `count` of the drafts on Sta.sh that match. */
async function queueStagedDrafts(
  run: Run,
  where: Prisma.DeviationWhereInput,
  dryRun: boolean,
  count: number
): Promise<number> {
  const { automation } = run;
  const method = automation.draftSelectionMethod;
  const found = await prisma.deviation.findMany({
    where,
    orderBy:
      method === 'random'
        ? { createdAt: 'asc' }
        : { stashedAt: method === 'lifo' ? 'desc' : 'asc' },
    take: method === 'random' ? 1000 : count * 3,
    select: { id: true },
  });

  let queued = 0;
  for (const { id } of method === 'random' ? shuffle(found) : found) {
    if (queued >= count) break;
    queued += await prisma.$transaction(async (tx) => {
      const created = await tx.subscriptionQueue.createMany({
        data: [subscriptionJob(automation, id, dryRun)],
        skipDuplicates: true,
      });
      await countTaken(tx, run, created.count);
      return created.count;
    });
  }
  return queued;
}

/**
 * Queue a controlled batch for an existing subscription automation without
 * evaluating its recurring schedule. Intended for operator-run backfills.
 * The automation lock and normal dry-run promotion pipeline are preserved.
 */
export async function runSubscriptionAutomationBatch(
  automationId: string,
  count: number
): Promise<number> {
  if (!Number.isInteger(count) || count < 1 || count > 100) {
    throw new Error('Subscription batch count must be an integer between 1 and 100');
  }

  const automation = await prisma.automation.findUnique({
    where: { id: automationId },
    include: {
      user: { select: { deviantArtAuthState: true } },
      scheduleRules: { where: { enabled: true }, orderBy: { priority: 'asc' } },
      defaultValues: true,
    },
  });

  if (!automation || automation.kind !== 'subscription') {
    throw new Error('Subscription automation not found');
  }
  if (!automation.enabled) {
    throw new Error('Subscription automation is disabled');
  }
  if (automation.user.deviantArtAuthState !== 'active') {
    throw new Error('DeviantArt authorization is not active');
  }

  const release = await lockAutomation(automation.id);
  if (!release) throw new Error('Subscription automation is already executing');

  try {
    const log = await prisma.automationExecutionLog.create({
      data: {
        automationId: automation.id,
        triggeredByRuleType: 'manual_backfill',
        errorMessage: UNFINISHED_RUN,
      },
    });
    const queued = await prepareDraftsForSubscribers({ automation, logId: log.id }, count);
    await finishLog(
      log.id,
      queued === 0 ? 'No eligible drafts available for manual backfill' : null
    );
    return queued;
  } finally {
    await release();
  }
}

async function stageDraftForSubscription(draft: DraftCandidate, run: Run): Promise<boolean> {
  const { automation } = run;
  const defaultUpdates = automationDefaultUpdates(draft, automation);
  const now = new Date();
  const jitterRange = automation.jitterMaxSeconds - automation.jitterMinSeconds;
  const jitterSeconds = automation.jitterMinSeconds + Math.floor(Math.random() * (jitterRange + 1));
  const actualPublishAt = new Date(now.getTime() + jitterSeconds * 1000);

  const claimed = await prisma.$transaction(async (tx) => {
    const isClaimed = await claimDraft(tx, draft, {
      ...defaultUpdates,
      stashOnly: true,
      scheduledAt: now,
      jitterSeconds,
      actualPublishAt,
      automationId: automation.id,
    });
    if (!isClaimed) return false;

    await tx.subscriptionQueue.create({ data: subscriptionJob(automation, draft.id, true) });
    await countTaken(tx, run, 1);

    return true;
  });
  if (!claimed) return false;

  await queueClaimedDraft(draft, actualPublishAt);
  return true;
}

/**
 * Select drafts with the automation's selection method and claim up to `count`.
 *
 * Selecting leaves no mark on a draft; only `claim` changes it, in one conditional
 * update. A draft lost to someone else is skipped for the next candidate. One that
 * throws uses up a slot, so an outage cannot walk through the whole pool.
 */
async function claimDrafts(
  run: Run,
  count: number,
  claim: (draft: DraftCandidate, run: Run) => Promise<boolean>
): Promise<{ claimed: number; failed: number }> {
  let claimed = 0;
  let failed = 0;

  // Curation status affects preference, not eligibility. Exhaust curated candidates
  // first, then fall back to uncurated drafts when the curated pool cannot fill the run.
  for (const curationTier of ['curated', 'uncurated'] as const) {
    if (claimed + failed >= count) break;

    for (const candidate of await findDraftCandidates(run.automation, count, curationTier)) {
      if (claimed + failed >= count) break;

      try {
        if (await claim(candidate, run)) {
          claimed++;
        } else {
          console.log(`[Auto-Scheduler] Draft ${candidate.id} is no longer available, skipping`);
        }
      } catch (error) {
        failed++;
        console.error(`[Auto-Scheduler] Failed to schedule draft ${candidate.id}:`, error);
      }
    }
  }

  return { claimed, failed };
}

/**
 * Move a draft to scheduled with all its fields, only if it is still the draft
 * that was selected. This is the scheduler's only write to a draft, so a crash
 * before it leaves the draft untouched.
 */
async function claimDraft(
  tx: Prisma.TransactionClient,
  draft: DraftCandidate,
  data: Prisma.DeviationUncheckedUpdateManyInput
): Promise<boolean> {
  const result = await tx.deviation.updateMany({
    where: {
      id: draft.id,
      status: 'draft',
      scheduledAt: null,
      stashItemId: null,
      executionLockId: null,
      executionVersion: draft.executionVersion,
      ...(data.stashOnly ? NO_FILE_WAS_PUBLISHED : NO_FILE_MAY_BE_LIVE),
    },
    data: { ...data, status: 'scheduled', retryCount: 0, executionVersion: { increment: 1 } },
  });
  return result.count > 0;
}

/**
 * Queue a claimed draft. Call it only after the claim has committed: a job queued
 * inside the transaction outlives a rollback and publishes an unscheduled draft.
 *
 * A failure is not passed on. The draft is scheduled and counts toward the run, and
 * past-due recovery queues it, as it also does after a crash before this call.
 */
async function queueClaimedDraft(draft: DraftCandidate, actualPublishAt: Date): Promise<void> {
  try {
    await scheduleDeviation(draft.id, draft.userId, actualPublishAt, draft.uploadMode);
  } catch (error) {
    console.error(
      `[Auto-Scheduler] Failed to queue draft ${draft.id}, leaving it to past-due recovery:`,
      error
    );
  }
}

function effectiveCurationFilter(
  curationTier: 'curated' | 'uncurated'
): Prisma.DeviationWhereInput {
  if (curationTier === 'uncurated') {
    return {
      OR: [
        { curationStatus: 'uncurated' },
        { curationStatus: null, ingestSource: 'direct_to_draft', curatedAt: null },
      ],
    };
  }

  return {
    OR: [
      { curationStatus: 'curated' },
      {
        AND: [
          { curationStatus: null },
          {
            OR: [
              { curatedAt: { not: null } },
              { ingestSource: null },
              { ingestSource: { not: 'direct_to_draft' } },
            ],
          },
        ],
      },
    ],
  };
}

async function findDraftCandidates(
  automation: AutomationWithRelations,
  count: number,
  curationTier: 'curated' | 'uncurated'
) {
  const where: Prisma.DeviationWhereInput = {
    ...freshDrafts(automation.userId, automation.kind),
    ...effectiveCurationFilter(curationTier),
  };

  if (automation.draftSelectionMethod === 'random') {
    const candidates = await prisma.deviation.findMany({
      where,
      take: 1000,
      include: { files: true },
    });
    return shuffle(candidates);
  }

  const orderBy =
    automation.draftSelectionMethod === 'lifo'
      ? { createdAt: 'desc' as const }
      : { createdAt: 'asc' as const };

  return prisma.deviation.findMany({
    where,
    orderBy,
    take: count * 3,
    include: { files: true },
  });
}

/**
 * Shuffle array (Fisher-Yates algorithm)
 */
function shuffle<T>(array: T[]): T[] {
  const result = [...array];
  for (let i = result.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [result[i], result[j]] = [result[j], result[i]];
  }
  return result;
}

/**
 * Helper to check if a value is empty
 * Treats false and 0 as empty to allow automation defaults to override database defaults
 */
function isEmpty(value: any): boolean {
  if (value === null || value === undefined) return true;
  if (typeof value === 'string' && value.trim() === '') return true;
  if (Array.isArray(value) && value.length === 0) return true;
  // Consider false as empty for booleans (so automation defaults can override database default of false)
  if (typeof value === 'boolean' && value === false) return true;
  // Consider 0 as empty for numbers (so automation defaults can override database default of 0)
  if (typeof value === 'number' && value === 0) return true;
  return false;
}

function automationDefaultUpdates(
  draft: any,
  automation: AutomationWithRelations
): Record<string, any> {
  const updates: Record<string, any> = {};

  for (const defaultValue of automation.defaultValues) {
    const fieldName = defaultValue.fieldName;
    const shouldApply = defaultValue.applyIfEmpty ? isEmpty(draft[fieldName]) : true;

    if (shouldApply) {
      updates[fieldName] = defaultValue.value;
    }
  }

  return updates;
}

/**
 * Schedule a single draft
 *
 * @returns false if the draft was taken or changed since it was selected
 */
async function scheduleDraft(draft: DraftCandidate, run: Run): Promise<boolean> {
  const { automation } = run;

  // 1. Apply default values
  const updates = automationDefaultUpdates(draft, automation);

  // Force protection defaults if sale queue is enabled
  if (automation.autoAddToSaleQueue && automation.saleQueuePresetId) {
    // Override displayResolution to highest if it's 0 (original)
    const currentResolution = updates.displayResolution ?? draft.displayResolution ?? 0;
    if (currentResolution === 0) {
      updates.displayResolution = 8; // Force 1920px (highest with watermark support)
    }

    // Force watermark and disable free download for exclusives
    updates.addWatermark = true;
    updates.allowFreeDownload = false;
  }

  // An enabled Sta.sh-only workflow always targets Sta.sh. The database field
  // is non-nullable and defaults to false, so a null-only check could never
  // apply this automation setting to newly created drafts.
  if (automation.stashOnlyByDefault) {
    updates.stashOnly = true;
  }

  // 2. Calculate schedule time using jitter only (no random offset)
  const now = new Date();
  const jitterRange = automation.jitterMaxSeconds - automation.jitterMinSeconds;
  const jitterSeconds = automation.jitterMinSeconds + Math.floor(Math.random() * (jitterRange + 1));
  const actualPublishAt = new Date(now.getTime() + jitterSeconds * 1000);

  // 3. Claim the draft, then queue it once the claim has committed
  const claimed = await prisma.$transaction(async (tx) => {
    const isClaimed = await claimDraft(tx, draft, {
      ...updates,
      scheduledAt: now,
      jitterSeconds,
      actualPublishAt,
      automationId: automation.id, // Track which automation scheduled this
    });
    if (isClaimed) await countTaken(tx, run, 1);
    return isClaimed;
  });
  if (!claimed) return false;

  await queueClaimedDraft(draft, actualPublishAt);

  console.log(
    `[Auto-Scheduler] Scheduled deviation ${draft.id} for ${actualPublishAt.toISOString()}`
  );
  return true;
}

/**
 * Check every minute, so that a rule runs at the minute it says.
 */
export function startAutoScheduler(): void {
  runOnCron('Auto-Scheduler', '* * * * *', runAutoScheduler);
  console.log('[Auto-Scheduler] Cron job started (runs every minute)');

  // Catch up after a restart (after 30 seconds to allow server to fully start)
  runAfterStart('Auto-Scheduler', 30_000, 'initial check', runAutoScheduler);
}

/**
 * Manually run auto-scheduler (for testing)
 */
export async function runAutoSchedulerManually(): Promise<void> {
  await runAutoScheduler();
}
