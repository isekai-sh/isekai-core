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

import { execFileSync, spawnSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, expect, it } from 'vitest';

const SCRIPT = fileURLToPath(new URL('../../../../scripts/build-images.sh', import.meta.url));

/** Writes down its arguments, and answers with the commit that it was given as build argument. */
const DOCKER = `#!/usr/bin/env bash
echo "$*" >> "$DOCKER_LOG"
case "$1" in
  build)
    cat > /dev/null
    [[ "$*" == *"isekai-$FAIL_ON/"* ]] && exit 1
    while (($#)); do
      [[ $1 == --iidfile ]] && echo "sha256:$(basename "$2")" > "$2"
      shift
    done ;;
  image) echo "\${LABEL:-$(git rev-parse HEAD)}" ;;
esac
exit 0
`;

let repo: string;
let tools: string;
const log = () => join(tools, 'docker.log');
const git = (...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], {
    cwd: repo,
    encoding: 'utf8',
  }).trim();
const calls = (command: string) =>
  existsSync(log())
    ? readFileSync(log(), 'utf8')
        .split('\n')
        .filter((line) => line.startsWith(command))
    : [];

function build(env: Record<string, string> = {}) {
  return spawnSync(join(repo, 'scripts/build-images.sh'), ['--pull'], {
    encoding: 'utf8',
    env: {
      ...process.env,
      FAIL_ON: 'none',
      ISEKAI_IMAGE_PREFIX: 'registry.test/isekai',
      ...env,
      PATH: `${tools}:${process.env.PATH}`,
      DOCKER_LOG: log(),
    },
  });
}

beforeEach(() => {
  repo = mkdtempSync(join(tmpdir(), 'isekai-build-'));
  tools = mkdtempSync(join(tmpdir(), 'isekai-tools-'));
  writeFileSync(join(tools, 'docker'), DOCKER, { mode: 0o755 });
  mkdirSync(join(repo, 'scripts'));
  copyFileSync(SCRIPT, join(repo, 'scripts/build-images.sh'));
  writeFileSync(
    join(repo, 'package.json'),
    '{\n  "name": "x",\n  "version": "1.2.3-alpha.4",\n}\n'
  );
  git('init', '--quiet');
  git('add', '.');
  git('commit', '--quiet', '-m', 'first');
});
afterEach(() => {
  for (const path of [repo, tools]) rmSync(path, { recursive: true, force: true });
});

it('builds every image from the commit and gives all the same version', () => {
  const result = build();
  expect(result.stderr).toBe('');
  expect(result.status).toBe(0);
  const builds = calls('build');
  expect(builds).toHaveLength(3);
  for (const line of builds) {
    expect(line).toContain(`VCS_REF=${git('rev-parse', 'HEAD')}`);
    expect(line).toContain('VERSION=1.2.3-alpha.4');
    expect(line).toContain('build --pull');
  }
  expect(calls('tag').map((line) => line.split(' ')[2])).toEqual([
    'registry.test/isekai/isekai-backend:1.2.3-alpha.4',
    'registry.test/isekai/isekai-frontend:1.2.3-alpha.4',
    'registry.test/isekai/isekai-publisher:1.2.3-alpha.4',
  ]);
});

it.each(['package.json', 'new-file'])('refuses a change that is not committed: %s', (path) => {
  writeFileSync(join(repo, path), 'changed');
  const result = build();
  expect(result.status).toBe(1);
  expect(result.stderr).toContain(path);
  expect(calls('build')).toEqual([]);
});

it('refuses to build a released version again from another commit', () => {
  git('tag', 'v1.2.3-alpha.4');
  expect(build().status).toBe(0);

  git('commit', '--quiet', '--allow-empty', '-m', 'second');
  const result = build();
  expect(result.status).toBe(1);
  expect(result.stderr).toContain('raise the version');
});

it.each([
  ['a build fails', { FAIL_ON: 'publisher' }],
  ['an image has another commit', { LABEL: 'other' }],
])('names no image if %s', (_reason, env) => {
  expect(build(env).status).not.toBe(0);
  expect(calls('tag')).toEqual([]);
});
