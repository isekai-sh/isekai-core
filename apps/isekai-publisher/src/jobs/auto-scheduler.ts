import {
  AUTOMATION_LOCK_MS,
  AUTOMATION_ORDER,
  candidates,
  claimRun,
  dueBy,
  explainShortage,
  imagesFrom,
  isRunning,
  logMissed,
  makeSubscriptionIdempotencyKey,
  NOT_PAUSED,
  notRunning,
  planDue,
  queueForSubscribers,
  REASON_TEXT,
  RULE_ORDER,
  shuffleCandidates,
  skipReason,
  startRule,
  targetTiers,
  withoutNextRun,
  type Candidate,
  type ClaimedRun,
  type RunProblem,
} from '@isekai/shared';
import { serverTimeZone } from '@isekai/shared/env';
import { logFailure } from '@isekai/shared/service';
import {
  prisma,
  type Automation,
  type AutomationDefaultValue,
  type AutomationScheduleRule,
  type Deviation,
  type Prisma,
  type User,
} from '../db/index.js';
import { scheduleDeviation } from '../queues/deviation-publisher.js';
import { runAfterStart, runOnCron } from './background.js';
import { resumeDuePauses } from './pause-resume.js';

/**
 * Auto-Scheduler
 *
 * Takes images for everyone or for subscribers when the times of an automation have come.
 *
 * Every rule has its next time saved in the database. Each minute, the rules whose time has come
 * are claimed one by one, see `claimRun`. The images and their order come from `candidates`, which
 * the forecast in the app uses too.
 */

interface AutomationToRun extends Automation {
  user: Pick<User, 'postingPausedAt' | 'deviantArtAuthState'>;
  scheduleRules: AutomationScheduleRule[];
  defaultValues: AutomationDefaultValue[];
}

interface Run extends ClaimedRun {
  automation: AutomationToRun;
}

const withSettings = {
  user: { select: { postingPausedAt: true, deviantArtAuthState: true } },
  defaultValues: true,
} satisfies Prisma.AutomationInclude;

/** After this many images in a row that cannot be taken, something else is wrong. */
const MAX_FAILURES_IN_A_ROW = 3;

export async function runAutoScheduler(): Promise<void> {
  // Each step by itself: one that fails must not keep the others from running
  const step = async (name: string, work: () => Promise<void>) => {
    try {
      await work();
    } catch (error) {
      logFailure(`[Auto-Scheduler] Could not ${name}:`, error);
    }
  };
  // First, so that a time at the very end of a pause runs
  await step('end pauses', resumeDuePauses);
  await step('finish interrupted runs', finishInterruptedRuns);
  await step('plan new times', startRulesWithoutNextRun);
  await step('run what is due', runDueAutomations);
  await step('run what was asked for', runRequested);
}

async function runDueAutomations(): Promise<void> {
  const timeZone = serverTimeZone();
  const due = { enabled: true, ...dueBy(new Date(), timeZone) };
  const automations = await prisma.automation.findMany({
    where: { enabled: true, scheduleRules: { some: due } },
    include: { scheduleRules: { where: due, orderBy: RULE_ORDER }, ...withSettings },
    orderBy: AUTOMATION_ORDER,
  });
  for (const automation of automations) {
    await whileLocked(automation, () => runDueTimes(automation, timeZone));
  }
}

/**
 * Calculate the next run of rules that have none for the server's timezone: after an upgrade, or
 * after TZ was changed. They keep their hours, and the next run is always in the future.
 */
async function startRulesWithoutNextRun(): Promise<void> {
  const now = new Date();
  const timeZone = serverTimeZone();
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

/** Work on an automation that nobody edits or runs at the same time. Skipped if somebody does. */
async function whileLocked(automation: Automation, work: () => Promise<void>): Promise<void> {
  const { id } = automation;
  const lockedAt = new Date();
  try {
    const lock = await prisma.automation.updateMany({
      where: { id, ...notRunning(lockedAt) },
      data: { isExecuting: true, lastExecutionLock: lockedAt },
    });
    if (lock.count === 0) {
      console.log(`[Auto-Scheduler] Automation ${id} is already executing, skipping`);
      return;
    }
    try {
      await work();
    } finally {
      // After a very long run, the lock may belong to someone else by now
      await prisma.automation.updateMany({
        where: { id, lastExecutionLock: lockedAt },
        data: { isExecuting: false, lastExecutionLock: null },
      });
    }
  } catch (error) {
    logFailure(`[Auto-Scheduler] Failed to process automation ${id}:`, error);
  }
}

/** Run the times of an automation that have come, each by itself, and log those that were missed. */
async function runDueTimes(automation: AutomationToRun, timeZone: string): Promise<void> {
  const now = new Date();
  const plan = planDue(automation.scheduleRules, now, timeZone);
  let rules = plan.due.map(({ rule }) => rule);
  if (plan.missed.length > 0) {
    await prisma.$transaction((tx) => logMissed(tx, automation.id, plan.missed, now));
    // It moved them to the time that is left
    const moved = await prisma.automationScheduleRule.findMany({
      where: { id: { in: rules.map(({ id }) => id) }, ...dueBy(now, timeZone) },
    });
    rules = rules.flatMap(({ id }) => moved.find((rule) => rule.id === id) ?? []);
  }
  for (const rule of rules) {
    try {
      const claimed = await prisma.$transaction((tx) =>
        claimRun(tx, automation, rule, new Date(), timeZone)
      );
      if (claimed) await executeRun({ automation, ...claimed });
    } catch (error) {
      logFailure(`[Auto-Scheduler] Rule ${rule.id} of ${automation.id} failed:`, error);
    }
  }
}

/** "Run now" in the app leaves the number of posts and a log entry on the automation. */
async function runRequested(): Promise<void> {
  const requested = await prisma.automation.findMany({
    where: { runNowPosts: { not: null } },
    include: { scheduleRules: true, ...withSettings },
    orderBy: AUTOMATION_ORDER,
  });
  for (const automation of requested) {
    await whileLocked(automation, async () => {
      const run = await claimRequested(automation);
      if (run) await executeRun(run);
    });
  }
}

async function claimRequested(automation: AutomationToRun): Promise<Run | null> {
  const { id, runNowPosts: count, runNowLogId } = automation;
  return prisma.$transaction(async (tx) => {
    const now = new Date();
    const claimed = await tx.automation.updateMany({
      where: { id, runNowPosts: count, runNowLogId },
      data: { runNowPosts: null, runNowLogId: null },
    });
    if (claimed.count === 0 || count === null) return null;

    const current = await tx.automation.findUniqueOrThrow({
      where: { id },
      select: { enabled: true, user: withSettings.user },
    });
    const skipped = skipReason(current.user);
    const ending = skipped
      ? { reasonCode: skipped, errorMessage: REASON_TEXT[skipped] }
      : current.enabled
        ? null
        : { reasonCode: 'other' as const, errorMessage: 'The automation was switched off.' };
    const data = {
      executedAt: now,
      requestedCount: count,
      isManual: true,
      outcome: ending ? ('skipped' as const) : ('working' as const),
      ...ending,
    };
    // The entry is missing if somebody deleted the history in between
    const log = await tx.automationExecutionLog.upsert({
      where: { id: runNowLogId ?? '' },
      create: { automationId: id, plannedFor: now, ...data },
      update: data,
    });
    return ending ? null : { automation, logId: log.id, count };
  });
}

/** End the log entries of runs whose publisher died. What they took is counted already. */
async function finishInterruptedRuns(): Promise<void> {
  const unfinished = await prisma.automationExecutionLog.findMany({
    where: {
      outcome: 'working',
      executedAt: { lt: new Date(Date.now() - AUTOMATION_LOCK_MS) },
    },
    include: { automation: true },
  });
  for (const { id, automation, scheduledCount, requestedCount } of unfinished) {
    if (automation.runNowLogId === id || isRunning(automation)) continue;
    await finishRun({ logId: id, count: requestedCount ?? 0 }, scheduledCount, {
      code: 'interrupted',
      text: REASON_TEXT.interrupted,
    });
  }
}

/** Take the images of a claimed run and complete its log entry. */
async function executeRun(run: Run): Promise<void> {
  const { automation } = run;
  try {
    const { failure } = await takeImages(run);
    const { scheduledCount: taken } = await prisma.automationExecutionLog.findUniqueOrThrow({
      where: { id: run.logId },
      select: { scheduledCount: true },
    });
    let problem: RunProblem | null = null;
    if (taken < run.count || automation.kind === 'subscription') {
      problem = await explainShortage(prisma, automation, {
        wanted: run.count,
        taken,
        now: new Date(),
        timeZone: serverTimeZone(),
        failure,
      });
    }
    await finishRun(run, taken, problem);
    console.log(
      `[Auto-Scheduler] Automation ${automation.id} took ${taken}/${run.count} image(s)${
        problem ? `: ${problem.text}` : ''
      }`
    );
  } catch (error) {
    // Without an ending, `finishInterruptedRuns` writes one. What was taken is taken
    logFailure(`[Auto-Scheduler] Run ${run.logId} of ${automation.id} failed:`, error);
  }
}

async function finishRun(
  run: ClaimedRun,
  taken: number,
  problem: RunProblem | null
): Promise<void> {
  await prisma.automationExecutionLog.updateMany({
    where: { id: run.logId, outcome: 'working' },
    data: {
      outcome: taken >= run.count ? 'done' : taken > 0 ? 'partly' : 'nothing',
      // A private upload may have failed by now, with a reason of its own
      ...(problem ? { reasonCode: problem.code, errorMessage: problem.text } : {}),
    },
  });
}

/**
 * Take up to `count` images, in order. One that somebody else took in the meantime, or that
 * cannot be taken, makes room for the next.
 *
 * @returns `failure` if it gave up because of an error
 */
async function takeImages(run: Run): Promise<{ failure: unknown }> {
  const { automation, count } = run;
  let taken = 0;
  let failuresInARow = 0;
  let failure: unknown = null;
  const tried = new Set<string>();

  // The second time for those that were lost to somebody else
  for (let round = 0; round < 3 && taken < count; round++) {
    const ordered = await candidates(prisma, automation, count + tried.size);
    const isRandom = automation.draftSelectionMethod === 'random';
    const images = (isRandom ? shuffleCandidates(ordered) : ordered).filter(
      ({ id }) => !tried.has(id)
    );
    if (images.length === 0) break;
    for (const image of images) {
      if (taken >= count) break;
      tried.add(image.id);
      try {
        if (await takeImage(image, run)) taken++;
        else console.log(`[Auto-Scheduler] Image ${image.id} is no longer available, skipping`);
        failuresInARow = 0;
      } catch (error) {
        failure = error;
        console.error(`[Auto-Scheduler] Failed to take image ${image.id}:`, error);
        if (++failuresInARow >= MAX_FAILURES_IN_A_ROW) return { failure };
      }
    }
  }
  return { failure: taken < count ? failure : null };
}

/** @returns false if the image was taken or changed since it was chosen, or posting was paused */
async function takeImage(image: Candidate, run: Run): Promise<boolean> {
  const { automation } = run;
  const post = await prisma.deviation.findUnique({ where: { id: image.id } });
  if (!post) return false;
  const now = new Date();
  const isPrivateCopy = image.source !== 'fresh';
  const publishAt = new Date(now.getTime() + randomDelaySeconds(automation) * 1000);

  const isTaken = await prisma.$transaction(async (tx) => {
    // The only write to the image. So a crash before it leaves the image as it was
    const claimed = await tx.deviation.updateMany({
      where: {
        AND: [imagesFrom(image.source, automation)],
        id: post.id,
        executionVersion: post.executionVersion,
        user: NOT_PAUSED,
      },
      data: {
        automationId: automation.id,
        automationRunId: run.logId,
        scheduledByAgentKeyId: null,
        executionVersion: { increment: 1 },
        ...(isPrivateCopy
          ? {}
          : {
              ...valuesFor(post, automation),
              status: 'scheduled',
              scheduledAt: now,
              jitterSeconds: Math.round((publishAt.getTime() - now.getTime()) / 1000),
              actualPublishAt: publishAt,
              retryCount: 0,
              errorMessage: null,
            }),
      },
    });
    if (claimed.count === 0) return false;

    if (automation.kind === 'subscription') {
      // Every image is checked in the browser first. Passing the check queues its submission
      await queueForSubscribers(tx, subscriberJob(automation, post.id, image.source !== 'send'));
    }
    await tx.automationExecutionLog.update({
      where: { id: run.logId },
      data: { scheduledCount: { increment: 1 } },
    });
    return true;
  });
  if (isTaken && !isPrivateCopy) await queueTakenPost(post, publishAt);
  return isTaken;
}

function randomDelaySeconds({ jitterMinSeconds: min, jitterMaxSeconds: max }: Automation): number {
  return min + Math.floor(Math.random() * (Math.max(0, max - min) + 1));
}

function subscriberJob(
  automation: Automation,
  deviationId: string,
  dryRun: boolean
): Prisma.SubscriptionQueueUncheckedCreateInput {
  const { tierName, tierNames } = targetTiers(automation);
  return {
    userId: automation.userId,
    deviationId,
    automationId: automation.id,
    targetTierId: automation.subscriptionTierId,
    targetTierName: tierName,
    targetTierNames: tierNames,
    requiresMultiTier: tierNames.length > 1,
    dryRun,
    idempotencyKey: makeSubscriptionIdempotencyKey({
      deviationId,
      targetTierId: automation.subscriptionTierId,
      primaryTierName: tierName,
      targetTierNames: tierNames,
      dryRun,
    }),
  };
}

/**
 * Queue a taken post. Only after its transaction: a job queued inside it outlives a rollback and
 * publishes a post that was never scheduled.
 *
 * A failure is not passed on. The post is scheduled and counts toward the run, and past-due
 * recovery queues it, as it also does after a crash before this call.
 */
async function queueTakenPost(post: Deviation, publishAt: Date): Promise<void> {
  try {
    await scheduleDeviation(post.id, post.userId, publishAt, post.uploadMode);
  } catch (error) {
    console.error(
      `[Auto-Scheduler] Failed to queue post ${post.id}, leaving it to past-due recovery:`,
      error
    );
  }
}

/** Off and 0 count as missing: the database has no empty value for them. */
function isMissing(value: unknown): boolean {
  if (typeof value === 'string') return value.trim() === '';
  if (Array.isArray(value)) return value.length === 0;
  return value === null || value === undefined || value === false || value === 0;
}

/** What an automation changes about an image that it takes. */
function valuesFor(post: Deviation, automation: AutomationToRun): Record<string, unknown> {
  const values: Record<string, unknown> = {};
  for (const { fieldName, value, applyIfEmpty } of automation.defaultValues) {
    if (!applyIfEmpty || isMissing(post[fieldName as keyof Deviation])) values[fieldName] = value;
  }
  if (automation.kind === 'subscription') return { ...values, stashOnly: true };

  if (automation.autoAddToSaleQueue && automation.saleQueuePresetId) {
    // What is for sale is protected. 8 is 1920 px, the largest size with a watermark
    values.displayResolution = (values.displayResolution ?? post.displayResolution) || 8;
    values.addWatermark = true;
    values.allowFreeDownload = false;
  }
  return automation.stashOnlyByDefault ? { ...values, stashOnly: true } : values;
}

/** Check every minute, so that a rule runs at the minute it says. */
export function startAutoScheduler(): void {
  runOnCron('Auto-Scheduler', '* * * * *', runAutoScheduler);
  console.log('[Auto-Scheduler] Cron job started (runs every minute)');

  // Catch up after a restart (after 30 seconds to allow server to fully start)
  runAfterStart('Auto-Scheduler', 30_000, 'initial check', runAutoScheduler);
}
