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

import { useQuery } from '@tanstack/react-query';
import { ErrorState } from '@/components/ErrorState';
import { ListSkeleton } from '@/components/shared/ListSkeleton';
import { TimeText } from '@/components/shared/TimeText';
import { admin } from '@/lib/api/server';
import { serverTimeZone, serverZoneName } from '@/lib/timezone';
import { useAccount } from '@/stores/session';
import NotFoundPage from '../NotFoundPage';
import { Section } from './Section';

function formatBytes(bytes: number): string {
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const power = bytes > 0 ? Math.floor(Math.log(bytes) / Math.log(1024)) : 0;
  return `${parseFloat((bytes / 1024 ** power).toFixed(1))} ${units[power]}`;
}

function About() {
  const { data, error, refetch } = useQuery({
    queryKey: ['admin', 'instance'],
    queryFn: admin.getInstance,
  });
  const facts: [string, string][] = [
    ['Version', typeof __APP_VERSION__ === 'string' ? __APP_VERSION__ : 'unknown'],
    ['Time zone', `${serverTimeZone()} (${serverZoneName()}). All times in Isekai are in it.`],
    ...(data
      ? ([
          [
            'DeviantArt accounts',
            data.limits.unlimited
              ? String(data.limits.currentDaAccounts)
              : `${data.limits.currentDaAccounts} of ${data.limits.maxDaAccounts}`,
          ],
          ['Posts', data.stats.deviations.toLocaleString('en-US')],
          ['Storage used', formatBytes(data.stats.storageUsedBytes)],
        ] as [string, string][])
      : []),
  ];
  return (
    <Section title="This server">
      <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-[max-content_1fr]">
        {facts.map(([name, value]) => (
          <div key={name} className="contents">
            <dt className="text-muted-foreground">{name}</dt>
            <dd className="break-words">{value}</dd>
          </div>
        ))}
      </dl>
      {!data && Boolean(error) && (
        <ErrorState
          compact
          title="The numbers could not be loaded"
          error={error}
          onRetry={refetch}
        />
      )}
    </Section>
  );
}

function Health() {
  const { data, error, refetch } = useQuery({
    queryKey: ['admin', 'account-health'],
    queryFn: admin.getAccountHealth,
    staleTime: 0,
  });
  return (
    <Section title="Accounts on this server" text="Whether DeviantArt still accepts each one.">
      {!data ? (
        error ? (
          <ErrorState title="The accounts could not be loaded" error={error} onRetry={refetch} />
        ) : (
          <ListSkeleton kind="rows" count={3} />
        )
      ) : data.accounts.length === 0 ? (
        <p className="text-sm text-muted-foreground">No accounts yet.</p>
      ) : (
        <ul aria-label="Accounts on this server" className="divide-y">
          {data.accounts.map((account) => (
            <li key={account.id} className="space-y-0.5 py-3 text-sm first:pt-0 last:pb-0">
              <p className="break-words font-medium">
                {account.username}
                <span
                  className={`ml-2 font-normal ${account.needsReauth ? 'text-amber-400' : 'text-muted-foreground'}`}
                >
                  {account.needsReauth ? 'Reconnect needed' : 'Connected'}
                </span>
              </p>
              <p className="text-muted-foreground">
                {account.enabledAutomationCount}{' '}
                {account.enabledAutomationCount === 1 ? 'automation' : 'automations'} on ·{' '}
                {account.scheduledCount} scheduled
                {account.lastValidatedAt && (
                  <>
                    {' · checked '}
                    <TimeText at={account.lastValidatedAt} />
                  </>
                )}
              </p>
              {account.needsReauth && account.failureAt && (
                <p className="text-muted-foreground">
                  Refused <TimeText at={account.failureAt} />. Its owner signs in and presses
                  Reconnect.
                </p>
              )}
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}

/** For admins */
export default function ServerPage() {
  return useAccount().isAdmin ? (
    <>
      <About />
      <Health />
    </>
  ) : (
    <NotFoundPage />
  );
}
