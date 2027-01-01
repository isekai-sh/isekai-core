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
  gte: (value, operand) => value !== null && value >= operand,
  contains: (value, operand) => value !== null && value.includes(operand),
};

/** The part of Prisma's filter language the publishing code uses. */
function matches(world: MemoryWorld, row: Row, where: Row = {}): boolean {
  return Object.entries(where).every(([key, condition]) => {
    if (condition === undefined) return true;
    if (key === 'OR') return condition.some((option: Row) => matches(world, row, option));
    if (key === 'AND') {
      return [condition].flat().every((option: Row) => matches(world, row, option));
    }
    if (key === 'user') return matches(world, world.users[row.userId], condition);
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
