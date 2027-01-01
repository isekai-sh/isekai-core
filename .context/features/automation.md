# Automation Workflow System

**Purpose:** Comprehensive guide to the automation system that automatically schedules draft deviations
**Last Updated:** 2026-01-05 (v0.1.0-alpha.5)

---

## Overview

The **Automation Workflow System** allows users to create workflows that automatically schedule draft deviations based on customizable rules. This is the most complex feature in Isekai Core.

**Use Cases:**

- "Schedule 1 post every day at 2pm"
- "Schedule 2 posts every 4 hours"
- "Schedule random drafts throughout the week"
- "Auto-add scheduled posts to exclusives queue with pricing"

**Architecture:**

```
Auto-Scheduler Job (every minute)
    ↓
Find Enabled Automations
    ↓
For Each Automation:
  1. Acquire Execution Lock
  2. Claim Each Rule Whose Next Run Has Come
  3. Select Drafts (random/fifo/lifo)
  4. Apply Default Values
  5. Calculate Jitter & Schedule Time
  6. Queue for Publishing
  7. Release Lock
```

**Related Files:**

- `/apps/isekai-publisher/src/jobs/auto-scheduler.ts` - Execution logic
- `/apps/isekai-backend/src/routes/automations.ts` - API routes
- `/apps/isekai-backend/src/routes/automation-schedule-rules.ts` - Rule management
- `/apps/isekai-backend/src/routes/automation-default-values.ts` - Default value management

---

## Core Concepts

### Automation Workflow

A workflow consists of:

1. **Configuration** - Name, color, icon, selection method
2. **Schedule Rules** - When to trigger (1+ rules)
3. **Default Values** - Metadata to apply (0+ values)
4. **Jitter Settings** - Random time offset range
5. **Sale Queue Integration** - Auto-add to exclusives (optional)

**Example:**

```typescript
{
  name: "Daily Art Posts",
  color: "#3b82f6",
  icon: "🎨",
  enabled: true,
  draftSelectionMethod: "random",
  stashOnlyByDefault: false,
  jitterMinSeconds: 0,
  jitterMaxSeconds: 300, // ±5 minutes
  autoAddToSaleQueue: true,
  saleQueuePresetId: "preset-uuid",
  scheduleRules: [
    { type: "fixed_time", timeOfDay: "14:00", daysOfWeek: ["monday", "wednesday", "friday"] }
  ],
  defaultValues: [
    { fieldName: "tags", value: ["digital art", "fantasy"], applyIfEmpty: true }
  ]
}
```

### Schedule Rules

Three rule types determine **when** the automation triggers:

| Rule Type        | Description            | Trigger Logic                                       |
| ---------------- | ---------------------- | --------------------------------------------------- |
| `fixed_time`     | Specific time each day | Triggers at timeOfDay                               |
| `fixed_interval` | Every N minutes        | Triggers intervalMinutes after its last planned run |
| `daily_quota`    | Max posts per day      | Triggers if scheduled count < dailyQuota today      |

**All rules support:**

- `daysOfWeek` filter - Optional array like `["monday", "friday"]` (in the server's timezone). Empty or `null` means every day
- `enabled` flag - Can disable without deleting
- `priority` - Higher priority rules execute first

### Default Values

Metadata applied to scheduled deviations:

**Supported Fields:**

- `description` (string)
- `tags` (array of strings)
- `isMature` (boolean)
- `matureLevel` ("moderate" | "strict")
- `categoryPath` (string, e.g., "digitalart/paintings/fantasy")
- `galleryIds` (array of strings)
- `isAiGenerated` (boolean)
- `noAi` (boolean)
- `allowComments` (boolean)
- `allowFreeDownload` (boolean)
- `addWatermark` (boolean)
- `displayResolution` (0-8, see glossary.md)
- `stashOnly` (boolean)

**Application Logic:**

```typescript
for (const defaultValue of automation.defaultValues) {
  const fieldName = defaultValue.fieldName;
  const currentValue = draft[fieldName];

  const shouldApply = defaultValue.applyIfEmpty
    ? isEmpty(currentValue) // Only if field is empty
    : true; // Always apply

  if (shouldApply) {
    draft[fieldName] = defaultValue.value;
  }
}
```

**isEmpty Logic:**

```typescript
function isEmpty(value: any): boolean {
  if (value === null || value === undefined) return true;
  if (typeof value === 'string' && value.trim() === '') return true;
  if (Array.isArray(value) && value.length === 0) return true;
  // Treat false/0 as empty so automation can override database defaults
  if (typeof value === 'boolean' && value === false) return true;
  if (typeof value === 'number' && value === 0) return true;
  return false;
}
```

---

## Execution Flow

### Step 1: Auto-Scheduler Cron Job

Runs every minute (`* * * * *`), and once 30 seconds after the publisher starts.

### Step 2: Plan the Next Run of Each Rule

Every rule stores its next run in `nextRunAt`, and in `nextRunTimezone` the timezone that it was
calculated in. The calculation is in `packages/shared/src/schedule.ts` and is the same for the API,
the publisher, generators and the texts in the app.

- `timeOfDay`, `daysOfWeek` and "per day" are in the **server's timezone**, set with `TZ`.
  `User.timezone` is not used.
- A rule without a next run in the current timezone gets one in the next scan. That is how an upgrade
  and a change of `TZ` work: the hours on the rules stay, and the first run is always in the future.
  A fixed time that has already run on a date does not run on that date again.
- Creating a rule, changing its schedule and switching it or its automation on also plan it, from now.

### Step 3: Lock the Automation

`isExecuting` and `lastExecutionLock` keep runs of one automation from overlapping. A lock older than
5 minutes belongs to a crashed run: the scheduler takes it over, and the API allows edits and deletes
(`notRunning` and `isRunning` in `packages/shared/src/automations/next-runs.ts`).

### Step 4: Claim the Due Runs

A rule is due when `nextRunAt` has come. `planRun()` decides what to do:

- After downtime only the latest missed run counts, and only if it was due on the same day (or at most
  10 minutes ago, for a run just before midnight). An older one is logged as skipped.
- The next run follows from the planned time, not from when the scan ran.

`claimRun()` then does all of this in one transaction: it moves `nextRunAt` on if nobody else has,
checks the daily quota, stores an `AutomationScheduleOccurrence` (unique for rule and time) and creates
the log entry. So a planned time runs **at most once**, also with several publishers or a restart in the
middle. A run that dies keeps the message "This run was interrupted before it finished" and is not
repeated.

### Step 5: Number of Posts

| Rule             | Runs                                                        | Posts per run           |
| ---------------- | ----------------------------------------------------------- | ----------------------- |
| `fixed_time`     | at `timeOfDay`                                              | `deviationsPerInterval` |
| `fixed_interval` | every `intervalMinutes`, first one interval after the start | `deviationsPerInterval` |
| `daily_quota`    | every 5 minutes from midnight until `dailyQuota` is reached | 1                       |

Each rule runs and is logged by itself (`AutomationExecutionLog.ruleId`), and a quota only counts the
posts of its own rule.

### Step 6: Select Drafts

**Selection Methods:**

#### Random Selection

```typescript
if (automation.draftSelectionMethod === 'random') {
  // Fetch large pool (up to 1000 drafts) for true randomness
  const allCandidates = await prisma.deviation.findMany({
    where: {
      userId: automation.userId,
      status: 'draft',
      scheduledAt: null,
      files: { some: {} }, // Must have files
    },
    take: 1000,
  });

  // Shuffle entire pool (Fisher-Yates algorithm)
  candidates = shuffle(allCandidates);
}
```

**Why 1000 pool?** Ensures random selection across entire draft library, not just oldest/newest 10.

#### FIFO (First In First Out)

```typescript
if (automation.draftSelectionMethod === 'fifo') {
  candidates = await prisma.deviation.findMany({
    where: { userId, status: 'draft', scheduledAt: null, files: { some: {} } },
    orderBy: { createdAt: 'asc' }, // Oldest first
    take: count * 3, // Extra candidates in case of lock failures
  });
}
```

#### LIFO (Last In First Out)

```typescript
if (automation.draftSelectionMethod === 'lifo') {
  candidates = await prisma.deviation.findMany({
    where: { userId, status: 'draft', scheduledAt: null, files: { some: {} } },
    orderBy: { createdAt: 'desc' }, // Newest first
    take: count * 3,
  });
}
```

**Selecting changes nothing.** Candidates are only read here. Step 9 claims a draft and moves
it to `scheduled` in one conditional update, so a crash in between leaves no mark on it. If
another automation claimed the draft first, the next candidate is used.

**A draft never has a date.** `scheduledAt` is set only together with `status: 'scheduled'`, and
`returnToDraft()` and `markFailed()` in `packages/shared/src/publisher/post-state.ts` always clear
it. A draft with a date cannot be scheduled, published or discarded.

### Step 7: Apply Default Values

```typescript
const updates: any = {};

for (const defaultValue of automation.defaultValues) {
  const fieldName = defaultValue.fieldName;
  const currentValue = draft[fieldName];

  const shouldApply = defaultValue.applyIfEmpty ? isEmpty(currentValue) : true;

  if (shouldApply) {
    updates[fieldName] = defaultValue.value;
  }
}
```

**Sale Queue Protection:**

If `autoAddToSaleQueue` is enabled, force protection defaults:

```typescript
if (automation.autoAddToSaleQueue && automation.saleQueuePresetId) {
  // Force highest resolution with watermark support
  const currentResolution = updates.displayResolution ?? draft.displayResolution ?? 0;
  if (currentResolution === 0) {
    updates.displayResolution = 8; // 1920px
  }

  // Force watermark and disable free download
  updates.addWatermark = true;
  updates.allowFreeDownload = false;
}
```

**Why?** Exclusives require download protection to justify pricing.

### Step 8: Calculate Schedule Time

**Jitter Calculation:**

```typescript
const now = new Date();
const jitterRange = automation.jitterMaxSeconds - automation.jitterMinSeconds;
const jitterSeconds = automation.jitterMinSeconds + Math.floor(Math.random() * (jitterRange + 1));
const actualPublishAt = new Date(now.getTime() + jitterSeconds * 1000);
```

**Example:**

- `jitterMinSeconds: 0`, `jitterMaxSeconds: 300` (5 min)
- Random jitter: 0-300 seconds
- If jitter=173, actualPublishAt = now + 173 seconds

**Purpose:** Spread posts across time window to appear more natural.

### Step 9: Queue for Publishing

**Transaction-Based Scheduling:**

```typescript
await prisma.$transaction(async (tx) => {
  // Claim the draft, only if it is still the one that was selected
  const claimed = await tx.deviation.updateMany({
    where: {
      id: draft.id,
      status: 'draft',
      scheduledAt: null,
      stashItemId: null,
      executionLockId: null,
      executionVersion: draft.executionVersion,
    },
    data: {
      ...updates, // Default values
      status: 'scheduled',
      scheduledAt: now,
      jitterSeconds,
      actualPublishAt,
      automationId: automation.id, // Track which automation scheduled it
      executionVersion: { increment: 1 },
    },
  });
  if (claimed.count === 0) return false; // Another automation got it first

  // Queue for publisher (if this fails, transaction rolls back)
  await scheduleDeviation(draft.id, draft.userId, actualPublishAt, draft.uploadMode);
});
```

**Atomicity:** If queuing fails (e.g., BullMQ down), deviation is NOT marked as scheduled.

### Step 10: Log Execution

```typescript
await prisma.automationExecutionLog.create({
  data: {
    automationId: automation.id,
    scheduledCount: scheduled, // How many deviations scheduled
    errorMessage: null,
    triggeredByRuleType: rulesToExecute[0].type,
  },
});
```

**Use Cases:**

- Debugging ("Why didn't my automation run?")
- Analytics (posts per day, success rate)
- User visibility (automation history)

---

## Validation & Constraints

### API Validation

**Create Automation:**

```typescript
const createAutomationSchema = z
  .object({
    name: z.string().min(1).max(100),
    description: z.string().max(500).optional(),
    color: z
      .string()
      .regex(/^#[0-9A-Fa-f]{6}$/)
      .optional(),
    draftSelectionMethod: z.enum(['random', 'fifo', 'lifo']).default('fifo'),
    jitterMinSeconds: z.number().int().min(0).max(3600).default(0),
    jitterMaxSeconds: z.number().int().min(0).max(3600).default(300),
    autoAddToSaleQueue: z.boolean().default(false),
    saleQueuePresetId: z.string().uuid().optional(),
  })
  .refine(
    (data) => {
      // If sale queue enabled, must have preset
      if (data.autoAddToSaleQueue && !data.saleQueuePresetId) {
        return false;
      }
      return true;
    },
    { message: 'Must select price preset when sale queue is enabled' }
  );
```

**Jitter Range Validation:**

```typescript
if (data.jitterMinSeconds > data.jitterMaxSeconds) {
  throw new AppError(400, 'jitterMinSeconds cannot be greater than jitterMaxSeconds');
}
```

**Enable Automation:**

```typescript
if (data.enabled === true) {
  const ruleCount = await prisma.automationScheduleRule.count({
    where: { automationId: id, enabled: true },
  });

  if (ruleCount === 0) {
    throw new AppError(400, 'Cannot enable automation without at least one active schedule rule');
  }
}
```

**Concurrent Modification:**

```typescript
if (automation.isExecuting) {
  throw new AppError(
    409,
    'Cannot update automation while it is executing. Please try again in a moment.'
  );
}
```

---

## Common Patterns

### Example 1: Daily Posts at Specific Times

**Goal:** Schedule 1 post at 2pm and 1 post at 8pm, Monday-Friday.

**Automation Config:**

```json
{
  "name": "Weekday Posts",
  "draftSelectionMethod": "random",
  "jitterMinSeconds": 0,
  "jitterMaxSeconds": 600,
  "scheduleRules": [
    {
      "type": "fixed_time",
      "timeOfDay": "14:00",
      "daysOfWeek": ["monday", "tuesday", "wednesday", "thursday", "friday"],
      "priority": 1
    },
    {
      "type": "fixed_time",
      "timeOfDay": "20:00",
      "daysOfWeek": ["monday", "tuesday", "wednesday", "thursday", "friday"],
      "priority": 2
    }
  ]
}
```

**Behavior:**

- At 2:00pm (±10 min jitter), schedules 1 random draft (Monday-Friday)
- At 8:00pm (±10 min jitter), schedules 1 random draft (Monday-Friday)
- "2pm" and "8pm" are in the server's timezone (`TZ`)

### Example 2: Fixed Interval with Quotas

**Goal:** Schedule 2 posts every 4 hours, max 10 per day.

**Automation Config:**

```json
{
  "name": "Frequent Posts",
  "draftSelectionMethod": "fifo",
  "jitterMinSeconds": 0,
  "jitterMaxSeconds": 300,
  "scheduleRules": [
    {
      "type": "fixed_interval",
      "intervalMinutes": 240,
      "deviationsPerInterval": 2,
      "priority": 1
    },
    {
      "type": "daily_quota",
      "dailyQuota": 10,
      "priority": 2
    }
  ]
}
```

**Behavior:**

- Every 4 hours, schedules 2 oldest drafts (FIFO)
- Daily quota rule prevents scheduling if already scheduled 10 today
- If 8 scheduled today at 11pm, interval rule won't trigger (blocked by quota)

### Example 3: Exclusives with Protection

**Goal:** Random exclusive posts 3x/day, auto-priced at $30-$100.

**Automation Config:**

```json
{
  "name": "Exclusive Art",
  "draftSelectionMethod": "random",
  "jitterMinSeconds": 0,
  "jitterMaxSeconds": 1800,
  "autoAddToSaleQueue": true,
  "saleQueuePresetId": "preset-uuid",
  "scheduleRules": [
    {
      "type": "daily_quota",
      "dailyQuota": 3,
      "priority": 1
    }
  ],
  "defaultValues": [
    {
      "fieldName": "tags",
      "value": ["exclusive", "high res"],
      "applyIfEmpty": true
    }
  ]
}
```

**Price Preset:**

```json
{
  "name": "Variable Pricing",
  "price": 5000,
  "minPrice": 3000,
  "maxPrice": 10000,
  "currency": "USD"
}
```

**Behavior:**

- Schedules up to 3 random drafts per day (spread throughout day)
- Each scheduled deviation:
  - Has `displayResolution: 8` (1920px, forced)
  - Has `addWatermark: true` (forced)
  - Has `allowFreeDownload: false` (forced)
  - Added to sale queue with random price $30-$100
- "Per day" is a day in the server's timezone (`TZ`)

---

## Performance Considerations

### Execution Lock Timeout

**Default:** 5 minutes

**Why?** If auto-scheduler crashes mid-execution, lock will be released after 5 minutes on next run.

A planned time still runs only once: each run is claimed by itself (see Step 4).

### Draft Selection Pool Size

**Random:** 1000 drafts
**FIFO/LIFO:** `count * 3` drafts

**Why Random Needs Large Pool?**

- Ensures randomness across entire draft library
- Without large pool, would only randomize first 10 drafts

**Why FIFO/LIFO Use 3x?**

- Extra candidates in case of lock failures
- If 5 needed, fetch 15, handle concurrent automation conflicts

### Database Queries

**Optimization:**

```sql
-- Index for draft selection
CREATE INDEX idx_deviations_user_status_scheduled ON deviations(user_id, status, scheduled_at);

-- Index for execution logs (daily quota check)
CREATE INDEX idx_automation_logs_automation_executed ON automation_execution_logs(automation_id, executed_at);
```

**Query Count per Run:**

- 1 query: Find enabled automations
- N queries: Process each automation (N = automation count)
- Per automation: ~5-10 queries (evaluate rules, select drafts, schedule, log)

Automations without a due rule are not loaded, so most scans take two queries.

---

## Troubleshooting

### "Automation not triggering"

**Check:**

1. Is automation enabled? (`enabled: true`)
2. Are schedule rules enabled? (`scheduleRules[].enabled: true`)
3. Are there available drafts? (status='draft', has files, scheduledAt=null)
4. When is the next run? (`nextRunAt` of the rule, in UTC)
5. Is automation execution locked? (check `isExecuting`, `lastExecutionLock`)

**Debug:**

```typescript
// Check execution logs
const logs = await prisma.automationExecutionLog.findMany({
  where: { automationId },
  orderBy: { executedAt: 'desc' },
  take: 10,
});

// If no logs, automation never triggered
// If logs have errorMessage, see what failed
```

### "Same drafts always selected (FIFO)"

**Cause:** Drafts have same `createdAt` timestamp (bulk upload).

**Fix:** Add sort by `id` as tiebreaker:

```typescript
orderBy: [{ createdAt: 'asc' }, { id: 'asc' }];
```

### "Daily quota not working"

**Cause:** The day starts at midnight in the server's timezone, which is UTC unless `TZ` is set.

**Fix:** Set `TZ`, for example `America/Los_Angeles`, for the backend, the publisher and the media
worker, and restart them.

### "Jitter too predictable"

**Cause:** Small jitter range (e.g., 0-30 seconds).

**Recommendation:** Use 0-1800 seconds (30 min) for natural spread:

```json
{
  "jitterMinSeconds": 0,
  "jitterMaxSeconds": 1800
}
```

---

## Related Documentation

- `.context/database/models.md` - Automation model explanations
- `.context/workers/background-jobs.md` - Auto-scheduler job details
- `.context/api/endpoints.md` - Automation API routes
- `.context/architecture/patterns.md` - Execution lock pattern
- `.context/glossary.md` - Automation terminology

---

## Future Enhancements

**Planned Features:**

- **Time ranges:** "Schedule between 2pm-8pm"
- **Weighted selection:** "70% random, 30% oldest"
- **Conditional rules:** "Only if no posts in last 6 hours"
- **Multi-rule combinations:** "fixed_time AND daily_quota" (both must pass)
- **Retry failed scheduling:** Auto-retry if queue fails

**Not Planned:**

- AI-powered scheduling (out of scope for Core)
- External calendar integration (use API instead)
