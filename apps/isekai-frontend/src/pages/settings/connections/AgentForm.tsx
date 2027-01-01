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

import { useState, type FormEvent } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { DialogFooter } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import {
  agentKeys,
  type AgentKey,
  type AgentPermission,
  type AgentKeySettings,
} from '@/lib/api/agents';
import { errorText } from '@/lib/request';
import { formatServerDate } from '@/lib/timezone';
import { useAccount } from '@/stores/session';
import { ALWAYS_READS, PERMISSIONS } from './agent-words';

const DAY = 24 * 60 * 60 * 1000;
const LIVES = [
  { days: 30, label: '30 days' },
  { days: 90, label: '90 days' },
  { days: 365, label: '1 year' },
];
const selectClass =
  'h-10 w-full rounded-md border border-input bg-background px-3 text-sm touch:h-11';

/** What a key may do. The same fields make a new one and change an old one. */
export function AgentForm({
  agentKey,
  suggestedName = 'Claude',
  submitLabel,
  isBusy,
  error,
  onSubmit,
  onCancel,
}: {
  /** Absent for a new key */
  agentKey?: AgentKey;
  /** For a new key */
  suggestedName?: string;
  submitLabel: string;
  isBusy: boolean;
  error: unknown;
  onSubmit(settings: AgentKeySettings): void;
  onCancel(): void;
}) {
  const me = useAccount();
  const [name, setName] = useState(agentKey?.name ?? suggestedName);
  const [permissions, setPermissions] = useState<AgentPermission[]>(
    agentKey?.permissions ?? ['edit', 'schedule', 'publish']
  );
  const [accountIds, setAccountIds] = useState<string[]>(
    agentKey?.accounts.filter((account) => !account.optedOutAt).map(({ id }) => id) ?? [me.id]
  );
  const [calls, setCalls] = useState(String(agentKey?.callsPerMinute ?? 120));
  const [posts, setPosts] = useState(String(agentKey?.postsPerDay ?? 50));
  const [needsApproval, setNeedsApproval] = useState(agentKey?.publishNeedsApproval ?? true);
  // Empty: a key that exists keeps its date
  const [life, setLife] = useState(agentKey ? '' : '90');
  const { data } = useQuery({ queryKey: ['agent-keys', 'accounts'], queryFn: agentKeys.accounts });
  const accounts = data?.accounts ?? [];

  const toggle = <T,>(list: T[], value: T, on: boolean) =>
    on ? [...list, value] : list.filter((other) => other !== value);
  const isValid = name.trim() && accountIds.length > 0 && Number(calls) >= 1 && Number(posts) >= 1;

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!isValid) return;
    onSubmit({
      name: name.trim(),
      accountIds,
      permissions,
      callsPerMinute: Number(calls),
      postsPerDay: Number(posts),
      // Only an admin may change it
      ...(me.isAdmin ? { publishNeedsApproval: needsApproval } : {}),
      ...(life ? { expiresAt: new Date(Date.now() + Number(life) * DAY).toISOString() } : {}),
    });
  };

  return (
    <form onSubmit={submit} noValidate className="space-y-4">
      <div className="space-y-2">
        <Label htmlFor="agent-name">Name</Label>
        <Input
          id="agent-name"
          value={name}
          maxLength={100}
          onChange={(event) => setName(event.target.value)}
        />
      </div>
      <fieldset className="space-y-1">
        <legend className="text-sm font-medium">What may it do?</legend>
        <p className="text-sm text-muted-foreground">{ALWAYS_READS}</p>
        {PERMISSIONS.map(({ value, name: label, text }) => (
          <label key={value} className="flex min-h-11 cursor-pointer items-start gap-3 py-1">
            <Checkbox
              className="mt-0.5 h-5 w-5"
              aria-label={label}
              checked={permissions.includes(value)}
              onCheckedChange={(on) => setPermissions(toggle(permissions, value, on === true))}
            />
            <span className="text-sm">
              <span className="font-medium">{label}</span>
              <span className="block text-muted-foreground">
                {value === 'publish' && !needsApproval
                  ? 'Publish at once, without asking you. Posts are public immediately.'
                  : text}
              </span>
            </span>
          </label>
        ))}
      </fieldset>
      {accounts.length > 1 && (
        <fieldset>
          <legend className="text-sm font-medium">For which accounts?</legend>
          {accounts.map((account) => (
            <label key={account.id} className="flex min-h-11 cursor-pointer items-center gap-3">
              <Checkbox
                className="h-5 w-5"
                aria-label={account.username}
                checked={accountIds.includes(account.id)}
                onCheckedChange={(on) => setAccountIds(toggle(accountIds, account.id, on === true))}
              />
              <span className="text-sm">{account.username}</span>
            </label>
          ))}
        </fieldset>
      )}
      <details className="rounded-md border px-3" open={Boolean(agentKey)}>
        <summary className="cursor-pointer py-3 text-sm font-medium">Limits and expiry</summary>
        <div className="grid gap-4 pb-3 sm:grid-cols-2">
          <div className="space-y-2">
            <Label htmlFor="agent-posts">Posts it may schedule or publish a day</Label>
            <Input
              id="agent-posts"
              type="number"
              min={1}
              max={1000}
              value={posts}
              onChange={(event) => setPosts(event.target.value)}
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="agent-calls">Requests it may make a minute</Label>
            <Input
              id="agent-calls"
              type="number"
              min={1}
              max={1000}
              value={calls}
              onChange={(event) => setCalls(event.target.value)}
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="agent-life">{agentKey ? 'Renew' : 'Stops working after'}</Label>
            <select
              id="agent-life"
              className={selectClass}
              value={life}
              onChange={(event) => setLife(event.target.value)}
            >
              {agentKey && <option value="">Keep {formatServerDate(agentKey.expiresAt)}</option>}
              {LIVES.map(({ days, label }) => (
                <option key={days} value={days}>
                  {agentKey ? `${label} from today` : label}
                </option>
              ))}
            </select>
          </div>
          {me.isAdmin && (
            <label className="flex min-h-11 cursor-pointer items-center justify-between gap-3 text-sm sm:col-span-2">
              <span>Ask me before it publishes</span>
              <Switch
                aria-label="Ask me before it publishes"
                checked={needsApproval}
                onCheckedChange={setNeedsApproval}
              />
            </label>
          )}
        </div>
      </details>
      {Boolean(error) && (
        <p role="alert" className="text-sm text-danger">
          {errorText(error)}
        </p>
      )}
      <DialogFooter className="gap-2">
        <Button type="button" variant="outline" onClick={onCancel}>
          Cancel
        </Button>
        <Button type="submit" disabled={!isValid || isBusy}>
          {submitLabel}
        </Button>
      </DialogFooter>
    </form>
  );
}
