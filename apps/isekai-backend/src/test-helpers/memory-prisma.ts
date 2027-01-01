/*
 * Copyright (C) 2025 Isekai
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 * GNU Affero General Public License for more details.
 *
 * You should have received a copy of the GNU Affero General Public License
 * along with this program.  If not, see <https://www.gnu.org/licenses/>.
 */

/**
 * A small Prisma client in memory, for tests of whole features without a database. It knows the
 * filters and relations those features use, and fails for any other. Real locks, constraints and
 * calls at the same time need the tests on Postgres.
 */

import { randomUUID } from 'crypto';

export type Row = Record<string, any>;

/** Relations by table and field: the other table, its key for `many` or `single`, or the own key. */
const RELATIONS: Record<
  string,
  Record<string, { table: string; many?: string; single?: string; one?: string }>
> = {
  deviation: {
    files: { table: 'deviationFile', many: 'deviationId' },
    subscriptionQueues: { table: 'subscriptionQueue', many: 'deviationId' },
    user: { table: 'user', one: 'userId' },
    automation: { table: 'automation', one: 'automationId' },
    scheduledByAgentKey: { table: 'agentKey', one: 'scheduledByAgentKeyId' },
    saleQueue: { table: 'saleQueue', single: 'deviationId' },
  },
  user: { automations: { table: 'automation', many: 'userId' } },
  deviationFile: { variants: { table: 'deviationFileVariant', many: 'deviationFileId' } },
  agentKey: {
    creator: { table: 'user', one: 'userId' },
    accounts: { table: 'agentKeyAccount', many: 'keyId' },
  },
  agentRequest: {
    key: { table: 'agentKey', one: 'keyId' },
    decidedBy: { table: 'user', one: 'decidedById' },
  },
  automation: {
    scheduleRules: { table: 'automationScheduleRule', many: 'automationId' },
    defaultValues: { table: 'automationDefaultValue', many: 'automationId' },
  },
};

const DEFAULTS: Record<string, () => Row> = {
  deviation: () => ({
    status: 'draft',
    tags: [],
    galleryIds: [],
    uploadMode: 'single',
    isMature: false,
    retryCount: 0,
  }),
  deviationFile: () => ({ publishState: 'pending', sortOrder: 0 }),
  subscriptionQueue: () => ({ status: 'pending', dryRun: true, targetTierNames: [], attempts: 0 }),
  agentRequest: () => ({ state: 'waiting', postIds: [] }),
  automationScheduleRule: () => ({ enabled: true, priority: 0 }),
  storageDeletion: () => ({ attempts: 0, nextAttemptAt: new Date() }),
};

const comparable = (value: unknown) => (value instanceof Date ? value.getTime() : value);

const OPERATORS: Record<string, (value: any, operand: any) => boolean> = {
  in: (value, operand) => operand.includes(value),
  equals: (value, operand) => JSON.stringify(value) === JSON.stringify(operand),
  gt: (value, operand) => value !== null && value > operand,
  gte: (value, operand) => value !== null && value >= operand,
  lt: (value, operand) => value !== null && value < operand,
  lte: (value, operand) => value !== null && value <= operand,
  not: (value, operand) => comparable(value) !== comparable(operand),
  hasSome: (value, operand) => operand.some((item: unknown) => value.includes(item)),
  startsWith: (value, operand) => value.startsWith(operand),
};

export function createMemoryPrisma() {
  let tables: Record<string, Row[]> = {};
  const rowsOf = (table: string) => (tables[table] ??= []);

  function related(table: string, row: Row, field: string) {
    const relation = RELATIONS[table]?.[field];
    if (!relation) return undefined;
    const rows = rowsOf(relation.table);
    if (relation.single) return rows.find((other) => other[relation.single!] === row.id) ?? null;
    return relation.many
      ? rows.filter((other) => other[relation.many!] === row.id)
      : (rows.find((other) => other.id === row[relation.one!]) ?? null);
  }

  function matches(table: string, row: Row, where: Row = {}): boolean {
    return Object.entries(where).every(([field, condition]) => {
      if (condition === undefined) return true;
      if (field === 'OR') return condition.some((option: Row) => matches(table, row, option));
      if (field === 'NOT') {
        return ![condition].flat().some((option: Row) => matches(table, row, option));
      }
      if (field === 'AND') {
        return [condition].flat().every((option: Row) => matches(table, row, option));
      }
      if (field === 'keyId_requestId') return matches(table, row, condition);

      const others = related(table, row, field);
      if (others !== undefined) {
        const other = RELATIONS[table][field].table;
        if (!Array.isArray(others)) return matches(other, others, condition);
        const { some, none } = condition;
        return (
          (!some || others.some((item: Row) => matches(other, item, some))) &&
          (!none || !others.some((item: Row) => matches(other, item, none)))
        );
      }
      const value = row[field] ?? null;
      if (condition === null || typeof condition !== 'object' || condition instanceof Date) {
        return comparable(value) === comparable(condition);
      }
      return Object.entries<any>(condition).every(([operator, operand]) => {
        if (operand === undefined) return true;
        const limit = operand?.fieldName ? row[operand.fieldName] : operand;
        if (!OPERATORS[operator]) throw new Error(`Unsupported filter ${operator} on ${field}`);
        return OPERATORS[operator](value, limit);
      });
    });
  }

  function load(table: string, row: Row, { include, select }: Row = {}): Row {
    const copy = structuredClone(row);
    for (const [field, options] of Object.entries<any>(include ?? select ?? {})) {
      const others = related(table, row, field);
      if (!options || others === undefined) continue;
      const { table: other } = RELATIONS[table][field];
      const nested = options === true ? {} : options;
      copy[field] = Array.isArray(others)
        ? others
            .filter((item: Row) => matches(other, item, nested.where))
            .map((item: Row) => load(other, item, nested))
        : others && load(other, others, nested);
    }
    return copy;
  }

  function assign(row: Row, data: Row) {
    for (const [field, value] of Object.entries(data)) {
      if (value === undefined) continue;
      if (value?.increment) row[field] += value.increment;
      else if (value?.decrement) row[field] -= value.decrement;
      else if (!value?.create) row[field] = value;
    }
  }

  function makeTable(table: string) {
    const find = (where?: Row) => rowsOf(table).filter((row) => matches(table, row, where));
    const first = ({ where, ...options }: Row) => {
      const [row] = find(where);
      return row ? load(table, row, options) : null;
    };
    const required = (options: Row) => {
      const row = first(options);
      if (!row) throw new Error(`No ${table} found`);
      return row;
    };
    const create = ({ data, ...options }: Row) => {
      const now = new Date();
      const row = { id: randomUUID(), createdAt: now, updatedAt: now, ...DEFAULTS[table]?.() };
      assign(row, data);
      rowsOf(table).push(row);
      return load(table, row, options);
    };
    const updateAll = ({ where, data }: Row) => {
      const found = find(where);
      for (const row of found) assign(row, data);
      return found;
    };
    const removeAll = ({ where }: Row = {}) => {
      const found = find(where);
      tables[table] = rowsOf(table).filter((row) => !found.includes(row));
      return found;
    };
    return {
      fields: new Proxy({}, { get: (_target, fieldName) => ({ fieldName }) }),
      findMany: async ({ where, take, cursor, skip, orderBy, ...options }: Row = {}) => {
        let rows = find(where);
        // Newest last in the table, so this is the only order that matters here
        if (JSON.stringify(orderBy ?? '').includes('"createdAt":"desc"')) rows = rows.reverse();
        const start = cursor ? rows.findIndex((row) => row.id === cursor.id) + skip : 0;
        return rows
          .slice(start, take ? start + take : undefined)
          .map((row) => load(table, row, options));
      },
      findFirst: async (options: Row) => first(options),
      findUnique: async (options: Row) => first(options),
      findUniqueOrThrow: async (options: Row) => required(options),
      count: async ({ where }: Row = {}) => find(where).length,
      create: async (options: Row) => create(options),
      createManyAndReturn: async ({ data }: Row) => data.map((row: Row) => create({ data: row })),
      update: async ({ where, data, ...options }: Row) => {
        const [row] = updateAll({ where, data });
        if (!row) throw new Error(`No ${table} to update`);
        return load(table, row, options);
      },
      updateMany: async (options: Row) => ({ count: updateAll(options).length }),
      updateManyAndReturn: async (options: Row) => updateAll(options).map((row) => ({ ...row })),
      delete: async (options: Row) => removeAll(options)[0],
      deleteMany: async (options: Row) => ({ count: removeAll(options).length }),
    };
  }

  const made: Record<string, ReturnType<typeof makeTable>> = {};
  const prisma: any = new Proxy(
    {
      $queryRaw: async () => [],
      /** Puts everything back if the work fails. */
      $transaction: async (work: (tx: unknown) => Promise<unknown>) => {
        const before = structuredClone(tables);
        try {
          return await work(prisma);
        } catch (error) {
          tables = before;
          throw error;
        }
      },
      clear: () => void (tables = {}),
    } as Row,
    {
      get: (target, name: string) => target[name] ?? (made[name] ??= makeTable(name)),
    }
  );
  return prisma;
}
