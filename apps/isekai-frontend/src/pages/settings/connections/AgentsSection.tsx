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

import { useState, type ReactNode } from 'react';
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { Connections } from '@isekai/shared/api';
import { Link } from 'react-router-dom';
import { ErrorState } from '@/components/ErrorState';
import { ListSkeleton } from '@/components/shared/ListSkeleton';
import { TimeText } from '@/components/shared/TimeText';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  agentKeys,
  agentRequests,
  type AgentKey,
  type AgentKeySettings,
  type CoveringAgentKey,
} from '@/lib/api/agents';
import { formatServerDate } from '@/lib/timezone';
import { useAccount } from '@/stores/session';
import { ConfirmDanger } from '../ConfirmDanger';
import { CopyField } from '../CopyField';
import { Section } from '../Section';
import { serverAddress } from './address';
import { AgentForm } from './AgentForm';
import { connectCommand, PERMISSIONS, resultText, toolText } from './agent-words';

const KEYS = ['agent-keys'] as const;
const listKey = [...KEYS, 'list'];
const buttonClass = 'min-h-11 lg:min-h-9';

function mayText(key: CoveringAgentKey): string {
  const names = PERMISSIONS.filter(({ value }) => key.permissions.includes(value)).map(
    ({ value, name }) =>
      value === 'publish'
        ? key.publishNeedsApproval
          ? 'publish after you approve'
          : 'publish without asking'
        : name.toLowerCase()
  );
  return names.length > 0 ? `Can look, ${names.join(', ')}` : 'Can only look';
}

/** Requests say who asks by this name, so two agents should not share one. */
function freeName(taken: string[]): string {
  for (let number = 1; ; number++) {
    const name = number === 1 ? 'Claude' : `Claude ${number}`;
    if (!taken.includes(name)) return name;
  }
}

/** Makes a key, shows the command once, and says when the agent has arrived. */
function ConnectDialog({
  address,
  suggestedName,
  onClose,
}: {
  address: string;
  suggestedName: string;
  onClose(): void;
}) {
  const client = useQueryClient();
  const create = useMutation({
    mutationFn: (settings: AgentKeySettings) => agentKeys.create(settings),
    onSuccess: () => client.invalidateQueries({ queryKey: KEYS }),
  });
  const made = create.data;
  const { data } = useQuery({
    queryKey: listKey,
    queryFn: agentKeys.list,
    enabled: Boolean(made),
    refetchInterval: 3_000,
  });
  const hasCalled = Boolean(data?.keys.find(({ id }) => id === made?.id)?.lastUsedAt);

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        className="max-h-[90dvh] max-w-xl overflow-y-auto"
        onInteractOutside={(event) => made && event.preventDefault()}
      >
        <DialogHeader>
          <DialogTitle>{made ? 'Run this once' : 'Connect an agent'}</DialogTitle>
          <DialogDescription>
            {made
              ? 'Paste it in a terminal on the computer where Claude Code runs. The key in it is shown only now.'
              : 'An agent such as Claude Code can look after your posts for you, within what you allow here.'}
          </DialogDescription>
        </DialogHeader>
        {made ? (
          <div className="min-w-0 space-y-4">
            <CopyField
              label="Command"
              value={connectCommand(address, made.key)}
              copyLabel="Copy command"
              rows={5}
            />
            <details className="text-sm">
              <summary className="cursor-pointer py-2 font-medium">Another MCP client</summary>
              <div className="space-y-3 pt-1">
                <CopyField label="Server address" value={`${address}/mcp`} />
                <CopyField label="Header" value={`Authorization: Bearer ${made.key}`} rows={2} />
              </div>
            </details>
            <p role="status" className="rounded-md border p-3 text-sm">
              {hasCalled
                ? `Connected. ${made.name} has made its first request.`
                : 'Waiting for the agent... then ask it: "What needs my attention in Isekai?"'}
            </p>
            <p className="text-sm text-muted-foreground">
              If it cannot connect, the server may not accept that address: add its name to
              MCP_ALLOWED_HOSTS.
            </p>
            <DialogFooter>
              <Button onClick={onClose}>Done</Button>
            </DialogFooter>
          </div>
        ) : (
          <AgentForm
            suggestedName={suggestedName}
            submitLabel="Create key and show command"
            isBusy={create.isPending}
            error={create.error}
            onSubmit={(settings) => create.mutate(settings)}
            onCancel={onClose}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

function ChangeDialog({ agentKey, onClose }: { agentKey: AgentKey; onClose(): void }) {
  const client = useQueryClient();
  const change = useMutation({
    mutationFn: (settings: AgentKeySettings) => agentKeys.update(agentKey.id, settings),
    onSuccess: async () => {
      await client.invalidateQueries({ queryKey: KEYS });
      onClose();
    },
  });
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Change "{agentKey.name}"</DialogTitle>
          <DialogDescription>Takes effect with the agent's next request.</DialogDescription>
        </DialogHeader>
        <AgentForm
          agentKey={agentKey}
          submitLabel="Save"
          isBusy={change.isPending}
          error={change.error}
          onSubmit={(settings) => change.mutate(settings)}
          onCancel={onClose}
        />
      </DialogContent>
    </Dialog>
  );
}

/** What a key has been used for, newest first. */
function Activity({ keyId }: { keyId: string }) {
  const { data, error, refetch, hasNextPage, fetchNextPage, isFetchingNextPage } = useInfiniteQuery(
    {
      queryKey: [...KEYS, 'activity', keyId],
      queryFn: ({ pageParam }) => agentKeys.activity(keyId, pageParam),
      initialPageParam: undefined as string | undefined,
      getNextPageParam: (page) => page.nextCursor ?? undefined,
    }
  );
  if (!data) {
    return error ? (
      <ErrorState
        compact
        title="The activity could not be loaded"
        error={error}
        onRetry={refetch}
      />
    ) : (
      <ListSkeleton kind="rows" count={2} />
    );
  }
  const rows = data.pages.flatMap((page) => page.activity);
  if (rows.length === 0)
    return <p className="text-sm text-muted-foreground">It has not done anything yet.</p>;
  return (
    <div className="space-y-2">
      <ul aria-label="Activity" className="max-h-72 space-y-2 overflow-y-auto">
        {rows.map((row) => {
          const posts = row.accounts.reduce((sum, account) => sum + account.postIds.length, 0);
          return (
            <li key={row.id} className="text-sm">
              <span className="font-medium">{toolText(row.tool)}</span>
              {posts > 0 && ` (${posts} ${posts === 1 ? 'post' : 'posts'})`}
              <span className="block text-muted-foreground">
                <TimeText at={row.createdAt} />
                {row.result && ` · ${resultText(row.result)}`}
                {row.message && ` · ${row.message}`}
              </span>
            </li>
          );
        })}
      </ul>
      {hasNextPage && (
        <Button
          variant="outline"
          size="sm"
          disabled={isFetchingNextPage}
          onClick={() => void fetchNextPage()}
        >
          Show older
        </Button>
      )}
    </div>
  );
}

function KeyRow({
  agentKey: key,
  children,
  note,
}: {
  agentKey: CoveringAgentKey;
  children: ReactNode;
  note?: ReactNode;
}) {
  const [showActivity, setShowActivity] = useState(false);
  return (
    <li className="space-y-2 py-3 first:pt-0 last:pb-0">
      <div>
        <p className="break-words text-sm font-medium">
          {key.name}
          {key.state !== 'active' && (
            <span className="ml-2 font-normal text-warning">
              {key.state === 'expired' ? 'Expired: the agent is refused' : 'Revoked'}
            </span>
          )}
        </p>
        <p className="text-sm text-muted-foreground">{mayText(key)}.</p>
        <p className="text-sm text-muted-foreground">
          {key.postsPerDay} posts a day at most ·{' '}
          {key.state === 'revoked'
            ? 'ended'
            : `${key.state === 'expired' ? 'expired' : 'expires'} ${formatServerDate(key.expiresAt)}`}{' '}
          ·{' '}
          {key.lastUsedAt ? (
            <>
              last used <TimeText at={key.lastUsedAt} />
            </>
          ) : (
            'never used'
          )}
        </p>
        {note}
      </div>
      <div className="flex flex-wrap gap-2">
        <Button
          variant="outline"
          size="sm"
          className={buttonClass}
          aria-expanded={showActivity}
          onClick={() => setShowActivity(!showActivity)}
        >
          {showActivity ? 'Hide activity' : 'Activity'}
        </Button>
        {children}
      </div>
      {showActivity && <Activity keyId={key.id} />}
    </li>
  );
}

/** The keys that let AI agents work here, the own ones and those of others that reach this account. */
export function AgentsSection({ connections }: { connections: Connections }) {
  const me = useAccount();
  const client = useQueryClient();
  const own = useQuery({ queryKey: listKey, queryFn: agentKeys.list });
  const covering = useQuery({ queryKey: [...KEYS, 'covering'], queryFn: agentKeys.covering });
  const waiting = useQuery({
    queryKey: [...KEYS, 'waiting'],
    queryFn: () => agentRequests.list({ state: 'waiting' }),
    staleTime: 0,
  });
  const [isConnecting, setConnecting] = useState(false);
  const [changing, setChanging] = useState<AgentKey | null>(null);
  const [revoking, setRevoking] = useState<AgentKey | null>(null);
  const [leaving, setLeaving] = useState<CoveringAgentKey | null>(null);

  const keys = own.data?.keys ?? [];
  const mine = keys.filter((key) => key.creator.id === me.id);
  const active = mine.filter((key) => key.state !== 'revoked');
  const ended = mine.filter((key) => key.state === 'revoked');
  const others = (covering.data?.keys ?? []).filter((key) => key.creator.id !== me.id);
  // An admin also manages keys that do not reach this account
  const elsewhere = keys.filter(
    (key) =>
      key.creator.id !== me.id && key.state !== 'revoked' && !others.some(({ id }) => id === key.id)
  );
  const requests = waiting.data?.items.length ?? 0;
  const error = own.error ?? covering.error;

  const refresh = () => client.invalidateQueries({ queryKey: KEYS });
  const manage = (key: AgentKey) => (
    <>
      <Button
        variant="outline"
        size="sm"
        className={buttonClass}
        aria-label={`Change ${key.name}`}
        onClick={() => setChanging(key)}
      >
        Change
      </Button>
      <Button
        variant="ghost"
        size="sm"
        className={buttonClass}
        aria-label={`Revoke ${key.name}`}
        onClick={() => setRevoking(key)}
      >
        Revoke
      </Button>
    </>
  );

  return (
    <Section
      title="Agents"
      text="AI tools such as Claude Code, over MCP. Each has its own key that you can end at any time."
      action={
        <Button className={buttonClass} onClick={() => setConnecting(true)}>
          Connect an agent
        </Button>
      }
    >
      <p className="text-sm">
        <Link to="/requests" className="underline">
          {requests > 0
            ? `${requests} ${requests === 1 ? 'request waits' : 'requests wait'} for you`
            : 'Requests from agents'}
        </Link>
      </p>
      {!own.data || !covering.data ? (
        error ? (
          <ErrorState
            title="Agent keys could not be loaded"
            error={error}
            onRetry={() => Promise.all([own.refetch(), covering.refetch()])}
          />
        ) : (
          <ListSkeleton kind="rows" count={2} />
        )
      ) : (
        <>
          {active.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              No agent is connected. Until you connect one, no agent can reach Isekai.
            </p>
          ) : (
            <ul aria-label="Your agent keys" className="divide-y">
              {active.map((key) => (
                <KeyRow key={key.id} agentKey={key}>
                  {manage(key)}
                </KeyRow>
              ))}
            </ul>
          )}
          {others.length > 0 && (
            <div className="space-y-2">
              <h3 className="text-sm font-semibold">Keys of others that reach {me.username}</h3>
              <ul aria-label="Keys of others" className="divide-y">
                {others.map((key) => (
                  <KeyRow
                    key={key.id}
                    agentKey={key}
                    note={
                      <p className="text-sm text-muted-foreground">
                        Made by {key.creator.username}
                      </p>
                    }
                  >
                    <Button
                      variant="ghost"
                      size="sm"
                      className={buttonClass}
                      onClick={() => setLeaving(key)}
                    >
                      Remove my account
                    </Button>
                  </KeyRow>
                ))}
              </ul>
            </div>
          )}
          {elsewhere.length > 0 && (
            <details>
              <summary className="cursor-pointer py-2 text-sm font-medium">
                Other keys on this server ({elsewhere.length})
              </summary>
              <ul className="divide-y pt-2">
                {elsewhere.map((key) => (
                  <KeyRow
                    key={key.id}
                    agentKey={key}
                    note={
                      <p className="text-sm text-muted-foreground">
                        Made by {key.creator.username}
                      </p>
                    }
                  >
                    {manage(key)}
                  </KeyRow>
                ))}
              </ul>
            </details>
          )}
          {ended.length > 0 && (
            <details>
              <summary className="cursor-pointer py-2 text-sm font-medium">
                Revoked keys ({ended.length})
              </summary>
              <ul className="divide-y pt-2">
                {ended.map((key) => (
                  <KeyRow key={key.id} agentKey={key}>
                    {null}
                  </KeyRow>
                ))}
              </ul>
            </details>
          )}
        </>
      )}
      {isConnecting && (
        <ConnectDialog
          address={serverAddress(connections)}
          suggestedName={freeName(active.map(({ name }) => name))}
          onClose={() => setConnecting(false)}
        />
      )}
      {changing && <ChangeDialog agentKey={changing} onClose={() => setChanging(null)} />}
      {revoking && (
        <ConfirmDanger
          title={`Revoke "${revoking.name}"?`}
          confirmLabel="Revoke key"
          onConfirm={() => agentKeys.revoke(revoking.id).then(refresh)}
          onClose={() => setRevoking(null)}
        >
          The agent is refused from now on, and what it waits for you to approve is cancelled. This
          cannot be undone.
        </ConfirmDanger>
      )}
      {leaving && (
        <ConfirmDanger
          title={`Remove ${me.username} from "${leaving.name}"?`}
          confirmLabel="Remove my account"
          onConfirm={() => agentKeys.leave(leaving.id).then(refresh)}
          onClose={() => setLeaving(null)}
        >
          {leaving.creator.username}'s agent can no longer see or change anything of yours. This
          account cannot be added to that key again.
        </ConfirmDanger>
      )}
    </Section>
  );
}
