import cron from 'node-cron';
import * as dateFnsTz from 'date-fns-tz';
import {
  canonicalizeSubscriptionTierNames,
  makeSubscriptionIdempotencyKey,
  NO_FILE_MAY_BE_LIVE,
  NO_FILE_WAS_PUBLISHED,
} from '@isekai/shared';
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

/**
 * Auto-Scheduler System
 *
 * Automatically schedules draft deviations based on user-defined automation rules.
 * Runs every 5 minutes to check for automations that should trigger.
 *
 * Features:
 * - Multiple scheduling patterns (fixed_time, fixed_interval, daily_quota)
 * - Draft selection methods (random, FIFO, LIFO)
 * - Default value application
 * - Execution logging for debugging
 */

interface AutomationWithRelations extends Automation {
  scheduleRules: AutomationScheduleRule[];
  defaultValues: AutomationDefaultValue[];
  user: {
    id: string;
    timezone: string;
  };
}

type DraftCandidate = Deviation & { files: DeviationFile[] };

/**
 * Main auto-scheduler function
 */
async function runAutoScheduler(): Promise<void> {
  console.log('[Auto-Scheduler] Running scheduled check...');

  try {
    // 1. Find all enabled automations with active rules
    const automations = await prisma.automation.findMany({
      where: {
        enabled: true,
        user: { deviantArtAuthState: 'active' },
      },
      include: {
        user: {
          select: {
            id: true,
            timezone: true,
            deviantArtAuthState: true,
          },
        },
        scheduleRules: {
          where: { enabled: true },
          orderBy: { priority: 'asc' },
        },
        defaultValues: true,
        saleQueuePreset: true,
      },
    });

    if (automations.length === 0) {
      console.log('[Auto-Scheduler] No enabled automations found');
      return;
    }

    console.log(`[Auto-Scheduler] Found ${automations.length} enabled automation(s)`);

    // 2. Process each automation
    for (const automation of automations) {
      try {
        await processAutomation(automation as AutomationWithRelations);
      } catch (error) {
        console.error(`[Auto-Scheduler] Failed to process automation ${automation.id}:`, error);
        // Fails if the automation was deleted meanwhile. The others still have to run.
        await logExecution(
          automation.id,
          0,
          error instanceof Error ? error.message : 'Unknown error'
        ).catch((logError) =>
          console.error(`[Auto-Scheduler] Could not log ${automation.id}:`, logError)
        );
      }
    }

    console.log('[Auto-Scheduler] Scheduled check complete');
  } catch (error) {
    console.error('[Auto-Scheduler] Critical error in scheduler:', error);
  }
}

/**
 * Process a single automation with idempotency lock
 */
async function processAutomation(automation: AutomationWithRelations): Promise<void> {
  console.log(
    `[Auto-Scheduler] Processing automation ${automation.id} for user ${automation.userId}`
  );

  // 1. Try to acquire execution lock (with 5-minute timeout)
  const lockTimeout = 5 * 60 * 1000; // 5 minutes
  const lockCutoff = new Date(Date.now() - lockTimeout);

  const lockAcquired = await prisma.automation.updateMany({
    where: {
      id: automation.id,
      OR: [
        { isExecuting: false },
        { lastExecutionLock: null },
        { lastExecutionLock: { lt: lockCutoff } }, // Lock expired
      ],
    },
    data: {
      isExecuting: true,
      lastExecutionLock: new Date(),
    },
  });

  if (lockAcquired.count === 0) {
    console.log(`[Auto-Scheduler] Automation ${automation.id} is already executing, skipping`);
    return;
  }

  try {
    // 2. Evaluate which rules should trigger now (using user's timezone)
    const userTimezone = automation.user.timezone || 'UTC';
    const rulesToExecute = await evaluateScheduleRules(
      automation.scheduleRules,
      automation.id,
      userTimezone
    );

    if (rulesToExecute.length === 0) {
      console.log(`[Auto-Scheduler] No rules triggered for automation ${automation.id}`);
      return;
    }

    console.log(`[Auto-Scheduler] ${rulesToExecute.length} rule(s) triggered`);

    // 3. Calculate how many deviations to schedule
    const countToSchedule = calculateScheduleCount(rulesToExecute);

    if (countToSchedule === 0) {
      console.log(`[Auto-Scheduler] No deviations to schedule (count: 0)`);
      return;
    }

    console.log(`[Auto-Scheduler] Will schedule ${countToSchedule} deviation(s)`);

    if (automation.kind === 'subscription') {
      const queued = await prepareDraftsForSubscribers(automation, countToSchedule);
      await logExecution(
        automation.id,
        queued,
        queued === 0
          ? automation.subscriptionDryRun
            ? 'No eligible drafts available'
            : 'No dry-run-verified Sta.sh drafts available'
          : null,
        rulesToExecute[0].type
      );
      console.log(
        `[Auto-Scheduler] Prepared ${queued}/${countToSchedule} draft(s) for subscriber submission`
      );
      return;
    }

    // 4. Claim and schedule drafts
    const { claimed: scheduled, failed } = await claimDrafts(
      automation,
      countToSchedule,
      scheduleDraft
    );

    if (scheduled + failed === 0) {
      console.log(`[Auto-Scheduler] No drafts available for user ${automation.userId}`);
      await logExecution(automation.id, 0, 'No drafts available');
      return;
    }

    // 5. Log execution
    await logExecution(automation.id, scheduled, null, rulesToExecute[0].type);
    console.log(
      `[Auto-Scheduler] Successfully scheduled ${scheduled}/${scheduled + failed} deviation(s)`
    );
  } catch (error) {
    console.error(`[Auto-Scheduler] Error processing automation ${automation.id}:`, error);
    throw error;
  } finally {
    // 6. Always release lock
    await prisma.automation.update({
      where: { id: automation.id },
      data: {
        isExecuting: false,
        lastExecutionLock: null,
      },
    });
  }
}

function subscriptionIdempotencyKey(
  deviationId: string,
  automation: AutomationWithRelations,
  dryRun = automation.subscriptionDryRun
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

async function prepareDraftsForSubscribers(
  automation: AutomationWithRelations,
  count: number
): Promise<number> {
  if (!automation.subscriptionTierName) {
    throw new Error('Subscription workflow has no target tier name');
  }
  const targetTierNames = subscriptionTargetTierNames(automation);
  const requiresMultiTier = targetTierNames.length > 1;

  // Prefer drafts already uploaded to Sta.sh. A live browser mutation is only
  // eligible after a completed dry run captured the exact Sta.sh URL.
  const stashedCandidates = await prisma.deviation.findMany({
    where: {
      userId: automation.userId,
      status: 'draft',
      stashItemId: { not: null },
      ...NO_FILE_WAS_PUBLISHED,
      AND: [
        {
          subscriptionQueues: {
            none: {
              targetTierName: automation.subscriptionTierName,
              targetTierNames: { equals: targetTierNames },
              dryRun: automation.subscriptionDryRun,
              status: { in: ['pending', 'processing', 'completed'] },
            },
          },
        },
        {
          subscriptionQueues: {
            none: {
              targetTierName: { not: automation.subscriptionTierName },
              status: { in: ['pending', 'processing', 'completed'] },
            },
          },
        },
        ...(automation.subscriptionDryRun
          ? []
          : [
              {
                subscriptionQueues: {
                  some: {
                    targetTierName: automation.subscriptionTierName,
                    targetTierNames: { equals: targetTierNames },
                    dryRun: true,
                    status: 'completed' as const,
                  },
                },
              },
            ]),
      ],
    },
    orderBy:
      automation.draftSelectionMethod === 'lifo'
        ? { stashedAt: 'desc' }
        : automation.draftSelectionMethod === 'fifo'
          ? { stashedAt: 'asc' }
          : { createdAt: 'asc' },
    take: automation.draftSelectionMethod === 'random' ? 1000 : count * 3,
    select: { id: true },
  });

  const ordered =
    automation.draftSelectionMethod === 'random' ? shuffle(stashedCandidates) : stashedCandidates;
  let queued = 0;

  for (const candidate of ordered) {
    if (queued >= count) break;
    const result = await prisma.subscriptionQueue.createMany({
      data: [
        {
          userId: automation.userId,
          deviationId: candidate.id,
          automationId: automation.id,
          targetTierId: automation.subscriptionTierId,
          targetTierName: automation.subscriptionTierName,
          targetTierNames,
          requiresMultiTier,
          dryRun: automation.subscriptionDryRun,
          idempotencyKey: subscriptionIdempotencyKey(candidate.id, automation),
        },
      ],
      skipDuplicates: true,
    });
    queued += result.count;
  }

  // A live automation first creates a dry-run validation job for any Sta.sh
  // draft that has not been verified yet. Completing that dry run atomically
  // promotes the item into the live queue in the backend.
  if (queued < count && !automation.subscriptionDryRun) {
    const validationCandidates = await prisma.deviation.findMany({
      where: {
        userId: automation.userId,
        status: 'draft',
        stashItemId: { not: null },
        ...NO_FILE_WAS_PUBLISHED,
        AND: [
          {
            subscriptionQueues: {
              none: {
                targetTierName: automation.subscriptionTierName,
                targetTierNames: { equals: targetTierNames },
                dryRun: true,
                status: { in: ['pending', 'processing', 'completed'] },
              },
            },
          },
          {
            subscriptionQueues: {
              none: {
                targetTierName: { not: automation.subscriptionTierName },
                status: { in: ['pending', 'processing', 'completed'] },
              },
            },
          },
        ],
      },
      orderBy:
        automation.draftSelectionMethod === 'lifo'
          ? { stashedAt: 'desc' }
          : automation.draftSelectionMethod === 'fifo'
            ? { stashedAt: 'asc' }
            : { createdAt: 'asc' },
      take: automation.draftSelectionMethod === 'random' ? 1000 : (count - queued) * 3,
      select: { id: true },
    });
    const orderedValidations =
      automation.draftSelectionMethod === 'random'
        ? shuffle(validationCandidates)
        : validationCandidates;

    for (const candidate of orderedValidations) {
      if (queued >= count) break;
      const result = await prisma.subscriptionQueue.createMany({
        data: [
          {
            userId: automation.userId,
            deviationId: candidate.id,
            automationId: automation.id,
            targetTierId: automation.subscriptionTierId,
            targetTierName: automation.subscriptionTierName,
            targetTierNames,
            requiresMultiTier,
            dryRun: true,
            idempotencyKey: subscriptionIdempotencyKey(candidate.id, automation, true),
          },
        ],
        skipDuplicates: true,
      });
      queued += result.count;
    }
  }

  // Fresh drafts always enter through Sta.sh and the browser dry-run gate.
  // For live automations, the completion route creates the live queue item.
  if (queued < count) {
    const { claimed } = await claimDrafts(automation, count - queued, stageDraftForSubscription);
    queued += claimed;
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
      user: { select: { id: true, timezone: true, deviantArtAuthState: true } },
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

  const lockCutoff = new Date(Date.now() - 5 * 60 * 1000);
  const lock = await prisma.automation.updateMany({
    where: {
      id: automation.id,
      OR: [
        { isExecuting: false },
        { lastExecutionLock: null },
        { lastExecutionLock: { lt: lockCutoff } },
      ],
    },
    data: { isExecuting: true, lastExecutionLock: new Date() },
  });
  if (lock.count === 0) throw new Error('Subscription automation is already executing');

  try {
    const queued = await prepareDraftsForSubscribers(automation as AutomationWithRelations, count);
    await logExecution(
      automation.id,
      queued,
      queued === 0 ? 'No eligible drafts available for manual backfill' : null,
      'manual_backfill'
    );
    return queued;
  } finally {
    await prisma.automation.update({
      where: { id: automation.id },
      data: { isExecuting: false, lastExecutionLock: null },
    });
  }
}

async function stageDraftForSubscription(
  draft: DraftCandidate,
  automation: AutomationWithRelations
): Promise<boolean> {
  const defaultUpdates = automationDefaultUpdates(draft, automation);
  const targetTierNames = subscriptionTargetTierNames(automation);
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

    await tx.subscriptionQueue.create({
      data: {
        userId: automation.userId,
        deviationId: draft.id,
        automationId: automation.id,
        targetTierId: automation.subscriptionTierId,
        targetTierName: automation.subscriptionTierName!,
        targetTierNames,
        requiresMultiTier: targetTierNames.length > 1,
        dryRun: true,
        idempotencyKey: subscriptionIdempotencyKey(draft.id, automation, true),
      },
    });

    return true;
  });
  if (!claimed) return false;

  await queueClaimedDraft(draft, actualPublishAt);
  return true;
}

/**
 * Evaluate which schedule rules should trigger based on current time
 * Uses user's timezone for time and day calculations
 */
async function evaluateScheduleRules(
  rules: AutomationScheduleRule[],
  automationId: string,
  userTimezone: string
): Promise<AutomationScheduleRule[]> {
  // Get current time in user's timezone
  const nowInUserTz = dateFnsTz.toZonedTime(new Date(), userTimezone);
  const currentTime = `${nowInUserTz.getHours().toString().padStart(2, '0')}:${nowInUserTz.getMinutes().toString().padStart(2, '0')}`;
  const currentDay = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'][
    nowInUserTz.getDay()
  ];

  const triggeredRules: AutomationScheduleRule[] = [];

  for (const rule of rules) {
    // Check day of week filter if set (using user's timezone)
    if (rule.daysOfWeek) {
      const daysArray = rule.daysOfWeek as string[];
      if (!daysArray.includes(currentDay)) {
        continue; // Skip this rule, not the right day
      }
    }

    if (rule.type === 'fixed_time') {
      const scheduledFor = rule.timeOfDay
        ? fixedTimeOccurrence(nowInUserTz, currentTime, rule.timeOfDay, userTimezone)
        : null;
      if (scheduledFor && (await claimFixedTimeOccurrence(rule.id, scheduledFor))) {
        triggeredRules.push(rule);
      }
    } else if (rule.type === 'fixed_interval') {
      // Check if enough time has elapsed since last execution
      const lastExecution = await getLastExecutionForRule(automationId, rule.type);
      if (!lastExecution || hasIntervalElapsed(lastExecution, rule.intervalMinutes!)) {
        triggeredRules.push(rule);
      }
    } else if (rule.type === 'daily_quota') {
      // Check if we need to schedule more today (using user's timezone)
      if (await shouldScheduleForDailyQuota(automationId, rule.dailyQuota!, userTimezone)) {
        triggeredRules.push(rule);
      }
    }
  }

  return triggeredRules;
}

function fixedTimeOccurrence(
  nowInUserTz: Date,
  currentTime: string,
  targetTime: string,
  userTimezone: string
): Date | null {
  if (!isTimeMatch(currentTime, targetTime)) return null;

  const [targetHour, targetMinute] = targetTime.split(':').map(Number);
  const occurrenceInUserTz = new Date(nowInUserTz);
  occurrenceInUserTz.setHours(targetHour, targetMinute, 0, 0);
  return dateFnsTz.fromZonedTime(occurrenceInUserTz, userTimezone);
}

async function claimFixedTimeOccurrence(ruleId: string, scheduledFor: Date): Promise<boolean> {
  const claimed = await prisma.automationScheduleOccurrence.createMany({
    data: [{ ruleId, scheduledFor }],
    skipDuplicates: true,
  });
  return claimed.count === 1;
}

/**
 * Check if current time is past the target time within a safe window.
 */
function isTimeMatch(currentTime: string, targetTime: string): boolean {
  const [currentHour, currentMinute] = currentTime.split(':').map(Number);
  const [targetHour, targetMinute] = targetTime.split(':').map(Number);

  const currentTotalMinutes = currentHour * 60 + currentMinute;
  const targetTotalMinutes = targetHour * 60 + targetMinute;

  // Check if the target time has passed within a reasonable window.
  // The cron job runs every 5 minutes. We allow a 7-minute window
  // to account for small scheduler delays, preventing missed jobs.
  // We also ensure we don't run jobs scheduled for the future (minutesSinceTarget >= 0).
  const minutesSinceTarget = currentTotalMinutes - targetTotalMinutes;
  return minutesSinceTarget >= 0 && minutesSinceTarget < 7;
}

/**
 * Get last execution time for a specific rule type
 */
async function getLastExecutionForRule(
  automationId: string,
  ruleType: string
): Promise<Date | null> {
  const lastLog = await prisma.automationExecutionLog.findFirst({
    where: {
      automationId,
      triggeredByRuleType: ruleType,
    },
    orderBy: { executedAt: 'desc' },
  });

  return lastLog?.executedAt || null;
}

/**
 * Check if interval has elapsed since last execution
 */
function hasIntervalElapsed(lastExecution: Date, intervalMinutes: number): boolean {
  const now = new Date();
  const elapsedMinutes = (now.getTime() - lastExecution.getTime()) / (1000 * 60);
  return elapsedMinutes >= intervalMinutes;
}

/**
 * Check if we should schedule more deviations for daily quota
 * Uses user's timezone to determine "today"
 */
async function shouldScheduleForDailyQuota(
  automationId: string,
  dailyQuota: number,
  userTimezone: string
): Promise<boolean> {
  // Get current time in user's timezone
  const nowInUserTz = dateFnsTz.toZonedTime(new Date(), userTimezone);

  // Get start of today in user's timezone
  const todayInUserTz = new Date(nowInUserTz);
  todayInUserTz.setHours(0, 0, 0, 0);

  // Convert back to UTC for database query
  const todayUtc = dateFnsTz.fromZonedTime(todayInUserTz, userTimezone);

  // Count how many we've scheduled today (in user's timezone)
  const scheduledToday = await prisma.automationExecutionLog.aggregate({
    where: {
      automationId,
      triggeredByRuleType: 'daily_quota',
      executedAt: { gte: todayUtc },
    },
    _sum: {
      scheduledCount: true,
    },
  });

  const totalScheduledToday = scheduledToday._sum.scheduledCount || 0;
  return totalScheduledToday < dailyQuota;
}

/**
 * Calculate how many deviations to schedule based on triggered rules
 */
function calculateScheduleCount(rules: AutomationScheduleRule[]): number {
  let count = 0;

  for (const rule of rules) {
    if (rule.type === 'fixed_time') {
      count += rule.deviationsPerInterval || 1;
    } else if (rule.type === 'fixed_interval') {
      count += rule.deviationsPerInterval || 1;
    } else if (rule.type === 'daily_quota') {
      // For daily quota, schedule 1 at a time to spread throughout the day
      count += 1;
    }
  }

  return count;
}

/**
 * Select drafts with the automation's selection method and claim up to `count`.
 *
 * Selecting leaves no mark on a draft; only `claim` changes it, in one conditional
 * update. A draft lost to someone else is skipped for the next candidate. One that
 * throws uses up a slot, so an outage cannot walk through the whole pool.
 */
async function claimDrafts(
  automation: AutomationWithRelations,
  count: number,
  claim: (draft: DraftCandidate, automation: AutomationWithRelations) => Promise<boolean>
): Promise<{ claimed: number; failed: number }> {
  let claimed = 0;
  let failed = 0;

  // Curation status affects preference, not eligibility. Exhaust curated candidates
  // first, then fall back to uncurated drafts when the curated pool cannot fill the run.
  for (const curationTier of ['curated', 'uncurated'] as const) {
    if (claimed + failed >= count) break;

    for (const candidate of await findDraftCandidates(automation, count, curationTier)) {
      if (claimed + failed >= count) break;

      try {
        if (await claim(candidate, automation)) {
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
  const sendable = automation.kind === 'subscription' ? NO_FILE_WAS_PUBLISHED : NO_FILE_MAY_BE_LIVE;
  const where: Prisma.DeviationWhereInput = {
    userId: automation.userId,
    status: 'draft',
    scheduledAt: null,
    stashItemId: null,
    files: { some: {}, ...sendable.files },
    ...(automation.kind === 'subscription'
      ? {
          subscriptionQueues: {
            none: { status: { in: ['pending', 'processing', 'completed'] } },
          },
        }
      : {}),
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
async function scheduleDraft(
  draft: DraftCandidate,
  automation: AutomationWithRelations
): Promise<boolean> {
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
  const claimed = await prisma.$transaction((tx) =>
    claimDraft(tx, draft, {
      ...updates,
      scheduledAt: now,
      jitterSeconds,
      actualPublishAt,
      automationId: automation.id, // Track which automation scheduled this
    })
  );
  if (!claimed) return false;

  await queueClaimedDraft(draft, actualPublishAt);

  console.log(
    `[Auto-Scheduler] Scheduled deviation ${draft.id} for ${actualPublishAt.toISOString()}`
  );
  return true;
}

/**
 * Log automation execution
 */
async function logExecution(
  automationId: string,
  scheduledCount: number,
  errorMessage: string | null = null,
  triggeredByRuleType: string | null = null
): Promise<void> {
  await prisma.automationExecutionLog.create({
    data: {
      automationId,
      scheduledCount,
      errorMessage,
      triggeredByRuleType,
    },
  });
}

/**
 * Start the cron job
 * Runs every 5 minutes
 */
export function startAutoScheduler(): void {
  // Run every 5 minutes
  cron.schedule('*/5 * * * *', async () => {
    try {
      await runAutoScheduler();
    } catch (error) {
      console.error('[Auto-Scheduler] Cron job failed:', error);
    }
  });

  console.log('[Auto-Scheduler] Cron job started (runs every 5 minutes)');

  // Run once immediately on startup (after 30 seconds to allow server to fully start)
  setTimeout(() => {
    console.log('[Auto-Scheduler] Running initial check...');
    runAutoScheduler().catch((error) => {
      console.error('[Auto-Scheduler] Initial check failed:', error);
    });
  }, 30000); // 30 second delay
}

/**
 * Manually run auto-scheduler (for testing)
 */
export async function runAutoSchedulerManually(): Promise<void> {
  await runAutoScheduler();
}
