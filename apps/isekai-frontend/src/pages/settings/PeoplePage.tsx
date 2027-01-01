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

import { useState } from 'react';
import { useQuery, useQueryClient, useMutation } from '@tanstack/react-query';
import { ErrorState } from '@/components/ErrorState';
import { ListSkeleton } from '@/components/shared/ListSkeleton';
import { notify } from '@/components/shared/notify';
import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';
import { admin, type InstanceUser } from '@/lib/api/server';
import { errorText } from '@/lib/request';
import { formatServerDate } from '@/lib/timezone';
import { useAccount, useSessionStore } from '@/stores/session';
import { AdminsOnly } from './AdminsOnly';
import { ConfirmDanger } from './ConfirmDanger';
import { CopyField } from './CopyField';
import { Section } from './Section';

const TEAM = ['admin', 'team'] as const;
const SETTINGS = ['admin', 'settings'] as const;

/** Whether people who are not here yet may sign in. Says nothing while it does not know. */
function Invites() {
  const client = useQueryClient();
  const { data, error, refetch } = useQuery({ queryKey: SETTINGS, queryFn: admin.getSettings });
  const change = useMutation({
    mutationFn: (teamInvitesEnabled: boolean) => admin.updateSettings({ teamInvitesEnabled }),
    onSuccess: (settings) => client.setQueryData(SETTINGS, settings),
    onError: (reason) => notify(errorText(reason), { tone: 'error' }),
  });

  return (
    <Section
      title="Invites"
      text="With invites on, anyone with a DeviantArt account who can open this server can sign in and join."
    >
      {data ? (
        <>
          <label className="flex min-h-11 cursor-pointer items-center justify-between gap-3 text-sm">
            <span className="font-medium">
              Let new people join: {data.teamInvitesEnabled ? 'on' : 'off'}
            </span>
            <Switch
              aria-label="Let new people join"
              checked={data.teamInvitesEnabled}
              disabled={change.isPending}
              onCheckedChange={(on) => change.mutate(on)}
            />
          </label>
          {data.teamInvitesEnabled && (
            <>
              <CopyField
                label="Send them this address"
                value={`${window.location.origin}/login`}
                copyLabel="Copy address"
              />
              <p className="text-sm text-muted-foreground">
                Everyone joins as a member. Switch this off again when they are in.
              </p>
            </>
          )}
        </>
      ) : error ? (
        <ErrorState
          compact
          title="This setting could not be loaded"
          error={error}
          onRetry={refetch}
        />
      ) : (
        <ListSkeleton kind="rows" count={1} />
      )}
    </Section>
  );
}

function People() {
  const client = useQueryClient();
  const { data, error, refetch } = useQuery({ queryKey: TEAM, queryFn: admin.getTeam });
  const [removing, setRemoving] = useState<InstanceUser | null>(null);
  const [leaving, setLeaving] = useState<InstanceUser | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const { username } = useAccount();
  const loadSession = useSessionStore((state) => state.load);

  const setRole = async (person: InstanceUser, role: InstanceUser['role']) => {
    try {
      await admin.setRole(person.id, role);
      // The menu of this browser shows what each of its accounts may do
      await loadSession();
    } finally {
      await client.invalidateQueries({ queryKey: TEAM });
    }
  };
  const changeRole = async (person: InstanceUser) => {
    const role = person.role === 'admin' ? 'member' : 'admin';
    setBusyId(person.id);
    try {
      await setRole(person, role);
      notify(`${person.daUsername} is now ${role === 'admin' ? 'an admin' : 'a member'}`, {
        undo: () => setRole(person, person.role),
      });
    } catch (reason) {
      notify(errorText(reason), { tone: 'error' });
    }
    setBusyId(null);
  };

  const remove = async (person: InstanceUser) => {
    try {
      // The question has shown the warning if there are such posts
      await admin.removeTeamMember(person.id, { mayBeLive: person.mayBeLiveCount > 0 });
      notify(`${person.daUsername} was removed`);
    } finally {
      // Also after a refusal, so that the next question warns about posts that came up since
      await client.invalidateQueries({ queryKey: TEAM });
    }
  };
  const asked = data?.users.find(({ id }) => id === removing?.id) ?? removing;
  const admins = data?.users.filter(({ role }) => role === 'admin').length ?? 0;

  return (
    <Section
      title="People"
      text="Everyone who can sign in to this server. Each sees only their own posts. Admins also manage people, this server and the keys of all agents."
    >
      {!data ? (
        error ? (
          <ErrorState title="People could not be loaded" error={error} onRetry={refetch} />
        ) : (
          <ListSkeleton kind="rows" count={3} />
        )
      ) : data.users.length === 0 ? (
        <p className="text-sm text-muted-foreground">Nobody has signed in yet.</p>
      ) : (
        <ul aria-label="People" className="divide-y">
          {data.users.map((person) => (
            <li
              key={person.id}
              className="flex flex-wrap items-center gap-3 py-3 first:pt-0 last:pb-0"
            >
              {person.daAvatar ? (
                <img src={person.daAvatar} alt="" className="h-10 w-10 shrink-0 rounded-full" />
              ) : (
                <span
                  aria-hidden="true"
                  className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-secondary font-medium"
                >
                  {person.daUsername[0]?.toUpperCase()}
                </span>
              )}
              <div className="min-w-0 flex-1 basis-40">
                <p className="break-words text-sm font-medium">{person.daUsername}</p>
                <p className="text-sm text-muted-foreground">
                  {person.role === 'admin' ? 'Admin' : 'Member'} · joined{' '}
                  {formatServerDate(person.createdAt)}
                  {person.lastLoginAt && ` · last sign-in ${formatServerDate(person.lastLoginAt)}`}
                </p>
              </div>
              <div className="flex flex-wrap gap-2">
                {/* The only admin stays one */}
                {(person.role === 'member' || admins > 1) && (
                  <Button
                    variant="outline"
                    className="min-h-11 lg:min-h-9"
                    aria-label={`Make ${person.role === 'admin' ? 'member' : 'admin'}: ${person.daUsername}`}
                    disabled={busyId === person.id}
                    onClick={() =>
                      person.role === 'admin' && person.daUsername === username
                        ? setLeaving(person)
                        : void changeRole(person)
                    }
                  >
                    Make {person.role === 'admin' ? 'member' : 'admin'}
                  </Button>
                )}
                {person.role === 'member' && (
                  <Button
                    variant="ghost"
                    className="min-h-11 lg:min-h-9"
                    aria-label={`Remove ${person.daUsername}`}
                    onClick={() => setRemoving(person)}
                  >
                    Remove
                  </Button>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
      {leaving && (
        <ConfirmDanger
          title="Give up the admin role?"
          confirmLabel="Become a member"
          onConfirm={() => setRole(leaving, 'member')}
          onClose={() => setLeaving(null)}
        >
          {leaving.daUsername} can then no longer open this page. Only another admin can give the
          role back.
        </ConfirmDanger>
      )}
      {asked && removing && (
        <ConfirmDanger
          title={`Remove ${asked.daUsername}?`}
          confirmLabel="Remove for good"
          onConfirm={() => remove(asked)}
          onClose={() => setRemoving(null)}
        >
          <p>
            Their posts, images, automations and keys on this server are deleted, and nothing of
            theirs goes out any more. This cannot be undone.
          </p>
          {asked.mayBeLiveCount > 0 && (
            <p role="alert" className="text-danger">
              {asked.mayBeLiveCount === 1
                ? '1 of their posts may already be live on DeviantArt. Check it first: if it is not live, this deletes the only original image.'
                : `${asked.mayBeLiveCount} of their posts may already be live on DeviantArt. Check them first: if one is not live, this deletes its only original image.`}
            </p>
          )}
        </ConfirmDanger>
      )}
    </Section>
  );
}

/** For admins */
export default function PeoplePage() {
  return useAccount().isAdmin ? (
    <>
      <People />
      <Invites />
    </>
  ) : (
    <AdminsOnly />
  );
}
