export type Row = Record<string, any>;

export interface MemoryWorld {
  posts: Row[];
  users: Record<string, Row>;
}

const OPERATORS: Record<string, (value: any, operand: any) => boolean> = {
  equals: (value, operand) => JSON.stringify(value) === JSON.stringify(operand),
  in: (value, operand) => operand.includes(value),
  not: (value, operand) => value !== operand,
  lt: (value, operand) => value !== null && value < operand,
  lte: (value, operand) => value !== null && value <= operand,
  gt: (value, operand) => value !== null && value > operand,
  gte: (value, operand) => value !== null && value >= operand,
  contains: (value, operand) => value !== null && value.includes(operand),
};

/** Relations to one row. Lists are filtered with `some` and `none`. */
const TO_ONE = ['automation', 'deviation'];

/** The part of Prisma's filter language the publishing code uses. */
function matches(world: MemoryWorld, row: Row, where: Row = {}): boolean {
  return Object.entries(where).every(([key, condition]) => {
    if (condition === undefined) return true;
    if (key === 'OR') return condition.some((option: Row) => matches(world, row, option));
    if (key === 'AND') {
      return [condition].flat().every((option: Row) => matches(world, row, option));
    }
    if (key === 'NOT') {
      return [condition].flat().every((option: Row) => !matches(world, row, option));
    }
    // Accounts that a test does not mention are connected and not paused
    const account = { deviantArtAuthState: 'active', ...world.users[row.userId] };
    if (key === 'user') return matches(world, account, condition);
    if (TO_ONE.includes(key)) return row[key] !== undefined && matches(world, row[key], condition);
    const value = row[key] ?? null;
    if (condition === null || typeof condition !== 'object') return value === condition;
    return Object.entries<any>(condition).every(([operator, operand]) => {
      const isMatch = (item: Row) => matches(world, item, operand);
      if (operator === 'some') return (value ?? []).some(isMatch);
      if (operator === 'none') return !(value ?? []).some(isMatch);
      if (OPERATORS[operator]) return OPERATORS[operator](value, operand);
      throw new Error(`Unsupported filter ${operator} on ${key}`);
    });
  });
}

function assign(row: Row, data: Row) {
  for (const [key, value] of Object.entries(data)) {
    if (value?.increment) row[key] += value.increment;
    else if (value?.decrement) row[key] -= value.decrement;
    else row[key] = value;
  }
}

/** Like a query result: later changes to the database do not show in it. */
function copyPost(post: Row): Row {
  return { ...post, files: post.files?.map((file: Row) => ({ ...file })) };
}

/** `prisma.deviation` on the posts of an in-memory world. */
export function memoryDeviations(world: MemoryWorld) {
  const find = (where: Row) => world.posts.find((row) => matches(world, row, where));
  return {
    findMany: async ({ where, take, orderBy }: Row) => {
      const [field] = Object.keys(orderBy ?? { id: 'asc' });
      return world.posts
        .filter((post) => matches(world, post, where))
        .sort((a, b) => (a[field] > b[field] ? 1 : -1))
        .slice(0, take)
        .map(copyPost);
    },
    findFirst: async ({ where }: Row) => {
      const post = find(where);
      return post ? { ...copyPost(post), user: world.users[post.userId] } : null;
    },
    count: async ({ where }: Row) =>
      world.posts.filter((post) => matches(world, post, where)).length,
    updateMany: async ({ where, data }: Row) => {
      const found = world.posts.filter((post) => matches(world, post, where));
      found.forEach((post) => assign(post, data));
      return { count: found.length };
    },
    update: async ({ where, data }: Row) => {
      const post = find(where)!;
      assign(post, data);
      return copyPost(post);
    },
  };
}

/** `prisma.deviationFile` on the files of those posts. */
export function memoryFiles(world: MemoryWorld) {
  const filter = (where: Row) =>
    world.posts.flatMap((post) =>
      (post.files ?? []).filter((file: Row) => {
        const { deviation, ...own } = where;
        const row = { ...file, deviationId: post.id };
        return matches(world, row, own) && matches(world, post, deviation);
      })
    ) as Row[];
  return {
    findMany: async ({ where }: Row) => filter(where).map((file) => ({ ...file })),
    updateMany: async ({ where, data }: Row) => {
      const found = filter(where);
      found.forEach((file) => assign(file, data));
      return { count: found.length };
    },
  };
}

export interface MemoryEngine extends MemoryWorld {
  /** With `scheduleRules` and `defaultValues` inside */
  automations: Row[];
  logs: Row[];
  occurrences: Row[];
  jobs: Row[];
}

/** One table. `view` adds the relations that filters and results use. */
function table(
  world: MemoryWorld,
  rows: () => Row[],
  view: (row: Row) => Row,
  name: string,
  defaults: Row = {}
) {
  const filter = (where?: Row) => rows().filter((row) => matches(world, view(row), where));
  const sorted = (found: Row[], orderBy: Row | Row[] = []) =>
    [...found].sort((a, b) => {
      for (const order of [orderBy].flat()) {
        const [[field, direction]] = Object.entries(order);
        if (a[field] === b[field]) continue;
        return (a[field] > b[field] ? 1 : -1) * (direction === 'desc' ? -1 : 1);
      }
      return 0;
    });
  const insert = (data: Row) => {
    const row = { id: `${name}-${rows().length + 1}`, ...defaults, ...data };
    rows().push(row);
    return view(row);
  };
  const change = (found: Row[], data: Row) => {
    for (const row of found) {
      assign(row, { updatedAt: new Date(), ...data });
    }
    return { count: found.length };
  };
  const first = async ({ where }: Row) => filter(where).map(view)[0] ?? null;
  return {
    findMany: async ({ where, orderBy, take }: Row = {}) =>
      sorted(filter(where), orderBy).slice(0, take).map(view),
    findFirst: first,
    findUnique: first,
    findUniqueOrThrow: async (query: Row) => {
      const row = await first(query);
      if (!row) throw new Error(`No ${name}`);
      return row;
    },
    count: async ({ where }: Row) => filter(where).length,
    create: async ({ data }: Row) => insert(data),
    createMany: async ({ data }: Row) => {
      const added = data.filter(
        ({ idempotencyKey: key }: Row) => !key || !rows().some((row) => row.idempotencyKey === key)
      );
      added.forEach(insert);
      return { count: added.length };
    },
    update: async ({ where, data }: Row) => {
      const [row] = filter(where);
      change([row], data);
      return view(row);
    },
    updateMany: async ({ where, data }: Row) => change(filter(where), data),
    upsert: async ({ where, create, update }: Row) => {
      const [row] = filter(where);
      if (!row) return insert(create);
      change([row], update);
      return view(row);
    },
  };
}

/** Everything the auto-scheduler uses. `$transaction` takes back what it did if it throws. */
export function memoryEngine(world: MemoryEngine): Row {
  const jobsOf = (post: Row) => world.jobs.filter((job) => job.deviationId === post.id);
  const rules = () => world.automations.flatMap((automation) => automation.scheduleRules);
  const user = (row: Row) => ({
    id: row.userId,
    deviantArtAuthState: 'active',
    postingPausedAt: null,
    helperLastSeenAt: null,
    ...world.users[row.userId],
  });
  const withUser = (row: Row) => ({ ...row, user: user(row) });
  const ownerOf = (rule: Row) =>
    world.automations.find((automation) => automation.scheduleRules.includes(rule));
  const prisma: Row = {
    deviation: table(
      world,
      () => world.posts,
      (post) => ({ ...post, user: user(post), subscriptionQueues: jobsOf(post) }),
      'post'
    ),
    user: {
      findUnique: async ({ where }: Row) => user({ userId: where.id }),
      findUniqueOrThrow: async ({ where }: Row) => user({ userId: where.id }),
      findMany: async () => [],
    },
    automation: table(world, () => world.automations, withUser, 'automation'),
    automationScheduleRule: table(
      world,
      rules,
      (rule) => ({ ...rule, automation: ownerOf(rule) }),
      'rule'
    ),
    automationScheduleOccurrence: table(
      world,
      () => world.occurrences,
      (row) => row,
      'time'
    ),
    automationExecutionLog: table(
      world,
      () => world.logs,
      (log) => ({
        ...log,
        automation: world.automations.find(({ id }) => id === log.automationId),
        posts: world.posts.filter((post) => post.automationRunId === log.id),
      }),
      'log',
      { scheduledCount: 0, missedCount: 0, isManual: false, reasonCode: null, errorMessage: null }
    ),
    subscriptionQueue: table(
      world,
      () => world.jobs,
      (row) => row,
      'job',
      { status: 'pending' }
    ),
    $queryRaw: async () => [],
    $transaction: async (work: (tx: Row) => Promise<unknown>) => {
      const lists = ['posts', 'logs', 'occurrences', 'jobs'] as const;
      const before = lists.map((list) => world[list].map((row) => ({ ...row })));
      const nextRuns = rules().map((rule) => ({ rule, before: { ...rule } }));
      try {
        return await work(prisma);
      } catch (error) {
        lists.forEach((list, index) => world[list].splice(0, Infinity, ...before[index]));
        for (const { rule, before } of nextRuns) Object.assign(rule, before);
        throw error;
      }
    },
  };
  return prisma;
}
