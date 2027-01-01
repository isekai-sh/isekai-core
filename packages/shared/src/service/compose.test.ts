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

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const read = (path: string) =>
  readFileSync(new URL(`../../../../${path}`, import.meta.url), 'utf8');

/** Each service in a compose file, as text. */
function servicesOf(path: string): Map<string, string> {
  const block = read(path)
    .split(/^services:$/m)[1]
    .split(/^(?=[a-z]+:$)/m)[0];
  return new Map(
    block
      .split(/^ {2}(?=[a-z-]+:$)/m)
      .slice(1)
      .map((section) => [section.slice(0, section.indexOf(':')), section])
  );
}

/** The seconds a service gives its running work, from the call in its source. */
function limitOf(source: string): number {
  return Number(/shutdownLimitMs\((\d+)\)/.exec(read(source))![1]);
}

const limits = {
  backend: limitOf('apps/isekai-backend/src/index.ts'),
  publisher: limitOf('apps/isekai-publisher/src/index.ts'),
  'media-worker': limitOf('apps/isekai-publisher/src/media-worker.ts'),
};

it.each([
  ['docker-compose.yml', ['backend', 'publisher']],
  ['docker-compose.prod.yml', ['backend', 'publisher', 'media-worker']],
] as const)('gives the services in %s time to stop and asks if they are ready', (path, names) => {
  for (const name of names) {
    const service = servicesOf(path).get(name)!;
    const grace = Number(/stop_grace_period: (\d+)s/.exec(service)?.[1]);
    // 5 more seconds for a forced stop, and some for the exit
    expect(grace, name).toBeGreaterThanOrEqual(limits[name] + 10);
    expect(service, name).toMatch(/localhost:\d+(\/api)?\/ready/);
  }
});

describe.each(['docker-compose.yml', 'docker-compose.prod.yml'])('%s', (path) => {
  const services = servicesOf(path);
  const dataServices = ['postgres', 'redis', 'minio', 'minio-init'];
  const apps = [...services.keys()].filter((name) => ![...dataServices, 'migrate'].includes(name));

  it('starts the applications only after the migrations', () => {
    expect(apps).toEqual(expect.arrayContaining(['backend', 'publisher', 'frontend']));
    expect(services.get('migrate')).toContain("'migrate', 'deploy'");
    for (const name of apps) {
      expect(services.get(name), name).toMatch(
        /migrate:\n {8}condition: service_completed_successfully/
      );
      expect(services.get(name), name).not.toContain("deploy'");
    }
  });

  it('rotates the log of every service', () => {
    expect(read(path)).toMatch(/max-size: 50m\n {4}max-file: '5'/);
    for (const [name, service] of services) expect(service, name).toContain('logging: *logging');
  });

  it('never lets Redis drop jobs and sessions', () => {
    expect(services.get('redis')).toContain('--maxmemory-policy noeviction');
  });

  it('opens only what browsers need to other machines', () => {
    const open = [...services.values()]
      .flatMap((service) => service.match(/^ {6}- '[^']*:\d+'/gm) ?? [])
      .filter((port) => !port.includes('_BIND:-127.0.0.1}:'))
      .map((port) => /(\d+)'$/.exec(port)![1]);
    expect(open.sort()).toEqual(['4000', '80', '9000']);
  });

  it('tells the web server of the pages nothing that is secret', () => {
    const frontend = services.get('frontend')!;
    expect(frontend).not.toContain('env_file');
    expect(frontend.match(/^ {6}[A-Z0-9_]+(?=:)/gm)!.map((name) => name.trim())).toEqual([
      'VITE_API_URL',
      'VITE_DEVIANTART_CLIENT_ID',
      'VITE_S3_PUBLIC_URL',
    ]);
  });

  it('gives one TZ to everything that runs our code', () => {
    for (const name of ['migrate', ...apps.filter((app) => app !== 'frontend')]) {
      expect(services.get(name), name).toContain('TZ: ${TZ:-UTC}');
    }
  });
});

it('runs all services of a release from one version without a default', () => {
  const images = ['migrate', 'backend', 'publisher', 'media-worker', 'frontend'].map(
    (name) => /image: (.*)/.exec(servicesOf('docker-compose.prod.yml').get(name)!)![1]
  );
  for (const image of images) expect(image).toMatch(/isekai-[a-z]+:\$\{ISEKAI_VERSION:\?[^}]+\}$/);
});
