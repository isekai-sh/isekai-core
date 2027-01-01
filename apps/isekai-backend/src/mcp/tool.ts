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
 * One MCP tool. Every tool is made with `readTool` or `writeTool`, so none can skip the permission
 * check, the limits, the activity log, the check of its arguments or the cleaning of its errors.
 */

import type { CallToolResult, McpServer, ToolAnnotations } from '@modelcontextprotocol/server';
import { isRedisUnavailable } from '@isekai/shared/redis';
import { z } from 'zod4';
import type { AgentPermission } from '../db/index.js';
import { runAgentCall, type Agent, type AgentCall } from '../lib/agent-access.js';
import { AppError, ServiceUnavailableError } from '../middleware/error.js';
import { serverTimezone } from './time.js';

/** What a tool answers: an object that is sent as JSON, or content blocks if it has an image. */
type Answer = Record<string, unknown> | CallToolResult['content'];

interface ToolDefinition<Shape extends z.ZodRawShape> {
  /** Also the name in the activity log. */
  name: string;
  title: string;
  /** What it does and when to use it, for the agent. */
  description: string;
  /** The arguments, each with a `describe`. Any other argument is refused. */
  input: Shape;
  /**
   * The work. Look posts and accounts up with the helpers in `find.ts`, which stay within the key's
   * accounts. Throw an `AppError` to refuse; the agent reads its message, and any other error is
   * only logged.
   */
  run: (args: z.output<z.ZodObject<Shape>>, call: AgentCall) => Promise<Answer>;
}

interface WriteAccess {
  permission: AgentPermission;
  /** True if it can remove or replace something, or put it in public. */
  destructive: boolean;
  /** True if a second call with the same arguments changes nothing more. */
  idempotent: boolean;
}

export interface Tool {
  name: string;
  register: (server: McpServer, agent: Agent) => void;
}

/** A tool that changes nothing. Every key may use it. */
export function readTool<Shape extends z.ZodRawShape>(definition: ToolDefinition<Shape>): Tool {
  return makeTool(definition, null, { readOnlyHint: true, openWorldHint: false });
}

/** A tool that changes something, for keys with its permission. */
export function writeTool<Shape extends z.ZodRawShape>({
  permission,
  destructive,
  idempotent,
  ...definition
}: ToolDefinition<Shape> & WriteAccess): Tool {
  return makeTool(definition, permission, {
    readOnlyHint: false,
    destructiveHint: destructive,
    idempotentHint: idempotent,
    openWorldHint: false,
  });
}

function makeTool<Shape extends z.ZodRawShape>(
  { name, title, description, input, run }: ToolDefinition<Shape>,
  permission: AgentPermission | null,
  annotations: ToolAnnotations
): Tool {
  const schema = z.strictObject(input);
  // The SDK would check the arguments before the call is counted and logged, so it only lists the
  // schema, and the check runs inside the call
  const listed = {
    '~standard': { ...schema['~standard'], validate: (value: unknown) => ({ value }) },
  };

  return {
    name,
    register(server, agent) {
      server.registerTool(
        name,
        { title, description, inputSchema: listed, annotations },
        async (args: unknown): Promise<CallToolResult> => {
          try {
            const answer = await runAgentCall(agent, { tool: name, permission }, (call) =>
              run(checkArguments(schema, args), call)
            );
            return { content: Array.isArray(answer) ? answer : [jsonBlock(answer)] };
          } catch (error) {
            return { content: [{ type: 'text', text: messageFor(name, error) }], isError: true };
          }
        }
      );
    },
  };
}

/** Results are JSON without spaces, to take little of the agent's context. */
export function jsonBlock(value: Record<string, unknown>) {
  const text = JSON.stringify({ ...value, server_timezone: serverTimezone() });
  return { type: 'text' as const, text };
}

function checkArguments<Shape extends z.ZodRawShape>(schema: z.ZodObject<Shape>, args: unknown) {
  const parsed = schema.safeParse(args ?? {});
  if (parsed.success) return parsed.data;
  const problems = parsed.error.issues.map(({ path, message }) =>
    path.length > 0 ? `${path.join('.')}: ${message}` : message
  );
  throw new AppError(400, `These arguments are not valid. ${problems.join('. ')}`);
}

/** Only messages written for people. Others can hold internal addresses, storage keys or tokens. */
export function messageFor(tool: string, error: unknown): string {
  if (error instanceof AppError) return error.message;
  if (isRedisUnavailable(error)) return new ServiceUnavailableError().message;
  console.error(`[MCP] ${tool} failed:`, error);
  return 'Something went wrong in Isekai. Try again in a minute. If it happens again, tell the person you work for.';
}
