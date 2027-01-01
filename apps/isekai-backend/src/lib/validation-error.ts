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

/** Turns a Zod error into text an artist can act on. */

import { ZodIssueCode, type ZodError, type ZodIssue } from 'zod';

// Zod's own wording. Anything else was written for the schema and is kept.
const DEFAULT_MESSAGE = /^(Required$|Expected |Invalid|String must |Number must |Array must )/;

/** "deviationIds.0" reads as "Deviation ids, item 1". */
function fieldLabel(path: ZodIssue['path']): string {
  const words = path
    .map((part) =>
      typeof part === 'number'
        ? `item ${part + 1}`
        : part.replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase()
    )
    .join(', ');
  return words ? words[0].toUpperCase() + words.slice(1) : 'Request';
}

function plainMessage(issue: ZodIssue): string {
  if (!DEFAULT_MESSAGE.test(issue.message)) return issue.message;

  switch (issue.code) {
    case ZodIssueCode.invalid_type:
      return issue.received === 'undefined' ? 'is required' : `must be a ${issue.expected}`;
    case ZodIssueCode.too_small:
      if (issue.type === 'string') {
        return issue.minimum === 1
          ? 'must not be empty'
          : `must be at least ${issue.minimum} characters`;
      }
      if (issue.type === 'array') return `needs at least ${issue.minimum} item(s)`;
      return `must be ${issue.inclusive ? 'at least' : 'more than'} ${issue.minimum}`;
    case ZodIssueCode.too_big:
      if (issue.type === 'string') return `must be at most ${issue.maximum} characters`;
      if (issue.type === 'array') return `can have at most ${issue.maximum} items`;
      return `must be ${issue.inclusive ? 'at most' : 'less than'} ${issue.maximum}`;
    case ZodIssueCode.invalid_enum_value:
    case ZodIssueCode.invalid_union_discriminator:
      return `must be one of: ${issue.options.join(', ')}`;
    case ZodIssueCode.invalid_string:
      return typeof issue.validation === 'string' && issue.validation !== 'regex'
        ? `must be a valid ${issue.validation === 'datetime' ? 'date and time' : issue.validation}`
        : 'is not in the expected format';
    default:
      return 'is not valid';
  }
}

/** For a union, report the alternative that came closest to matching. */
function flatten(issue: ZodIssue): ZodIssue[] {
  if (issue.code !== ZodIssueCode.invalid_union) return [issue];
  const closest = [...issue.unionErrors].sort((a, b) => a.issues.length - b.issues.length)[0];
  return closest ? closest.issues.flatMap(flatten) : [issue];
}

export function describeValidationError(error: ZodError): {
  message: string;
  /** By path, such as "schedule.0.times.1". The first problem of each field. */
  fields: Record<string, string>;
} {
  const messages: string[] = [];
  const fields: Record<string, string> = {};
  for (const issue of error.issues.flatMap(flatten)) {
    const message = `${fieldLabel(issue.path)}: ${plainMessage(issue)}`;
    messages.push(message);
    fields[issue.path.join('.')] ??= message;
  }
  return { message: messages.join('. '), fields };
}
