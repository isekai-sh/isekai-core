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
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { ApiKey } from '@isekai/shared';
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
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { apiKeys } from '@/lib/api/keys';
import { errorText } from '@/lib/request';
import { ConfirmDanger } from '../ConfirmDanger';
import { CopyField } from '../CopyField';
import { Section } from '../Section';

const KEYS = ['api-keys'] as const;

/** A new upload key. It is shown once, in the window that made it. */
export function NewKeyDialog({ name: suggested, onClose }: { name: string; onClose(): void }) {
  const client = useQueryClient();
  const [name, setName] = useState(suggested);
  const create = useMutation({
    mutationFn: () => apiKeys.create({ name: name.trim() }),
    onSuccess: () => client.invalidateQueries({ queryKey: KEYS }),
  });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (name.trim()) create.mutate();
  };

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        // The key cannot be shown again, so a stray click must not close the window
        onInteractOutside={(event) => create.data && event.preventDefault()}
      >
        <DialogHeader>
          <DialogTitle>{create.data ? 'Your new upload key' : 'New upload key'}</DialogTitle>
          <DialogDescription>
            {create.data
              ? 'Copy it now. It is shown only this once.'
              : 'An upload key lets the ComfyUI node or the browser helper work for this account.'}
          </DialogDescription>
        </DialogHeader>
        {create.data ? (
          <>
            <CopyField label="Upload key" value={create.data.key} copyLabel="Copy key" rows={2} />
            <DialogFooter>
              <Button onClick={onClose}>Done</Button>
            </DialogFooter>
          </>
        ) : (
          <form onSubmit={submit} className="space-y-4">
            <div className="space-y-2">
              <Label htmlFor="key-name">Name</Label>
              <Input
                id="key-name"
                value={name}
                maxLength={100}
                onChange={(event) => setName(event.target.value)}
              />
            </div>
            {create.isError && (
              <p role="alert" className="text-sm text-danger">
                {errorText(create.error)}
              </p>
            )}
            <DialogFooter className="gap-2">
              <Button type="button" variant="outline" onClick={onClose}>
                Cancel
              </Button>
              <Button type="submit" disabled={!name.trim() || create.isPending}>
                Create key
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}

function KeyList({
  label,
  keys,
  onEnd,
}: {
  label: string;
  keys: ApiKey[];
  onEnd(key: ApiKey): void;
}) {
  return (
    <ul aria-label={label} className="divide-y">
      {keys.map((key) => (
        <li key={key.id} className="flex flex-wrap items-center gap-3 py-3 first:pt-0 last:pb-0">
          <div className="min-w-0 flex-1 basis-48">
            <p className="break-words text-sm font-medium">{key.name}</p>
            <p className="text-sm text-muted-foreground">
              <span className="font-mono">{key.keyPrefix}...</span>
              {' · '}
              {key.lastUsedAt ? (
                <>
                  last used <TimeText at={key.lastUsedAt} />
                </>
              ) : (
                'never used'
              )}
            </p>
          </div>
          <Button
            variant="ghost"
            className="min-h-11 lg:min-h-9"
            aria-label={`${key.revokedAt ? 'Delete' : 'Revoke'} ${key.name}`}
            onClick={() => onEnd(key)}
          >
            {key.revokedAt ? 'Delete' : 'Revoke'}
          </Button>
        </li>
      ))}
    </ul>
  );
}

/** Every upload key of the account, with its last use. */
export function UploadKeys() {
  const client = useQueryClient();
  const { data, error, refetch } = useQuery({
    queryKey: KEYS,
    queryFn: apiKeys.list,
    // Says by itself when a key is used for the first time
    staleTime: 0,
    refetchInterval: 15_000,
  });
  const [isCreating, setCreating] = useState(false);
  const [ending, setEnding] = useState<ApiKey | null>(null);

  const end = async (key: ApiKey) => {
    await (key.revokedAt ? apiKeys.delete(key.id) : apiKeys.revoke(key.id));
    await client.invalidateQueries({ queryKey: KEYS });
  };

  return (
    <Section
      title="Upload keys"
      text="For the ComfyUI node and the browser helper."
      action={
        <Button variant="outline" className="min-h-11 lg:min-h-9" onClick={() => setCreating(true)}>
          New upload key
        </Button>
      }
    >
      {!data ? (
        error ? (
          <ErrorState title="Upload keys could not be loaded" error={error} onRetry={refetch} />
        ) : (
          <ListSkeleton kind="rows" count={2} />
        )
      ) : data.apiKeys.length === 0 ? (
        <p className="text-sm text-muted-foreground">No upload keys yet.</p>
      ) : (
        <>
          <KeyList
            label="Upload keys"
            keys={data.apiKeys.filter((key) => !key.revokedAt)}
            onEnd={setEnding}
          />
          {data.apiKeys.some((key) => key.revokedAt) && (
            <details>
              <summary className="cursor-pointer py-2 text-sm font-medium">
                Revoked upload keys ({data.apiKeys.filter((key) => key.revokedAt).length})
              </summary>
              <KeyList
                label="Revoked upload keys"
                keys={data.apiKeys.filter((key) => key.revokedAt)}
                onEnd={setEnding}
              />
            </details>
          )}
        </>
      )}
      {isCreating && <NewKeyDialog name="" onClose={() => setCreating(false)} />}
      {ending && (
        <ConfirmDanger
          title={`${ending.revokedAt ? 'Delete' : 'Revoke'} "${ending.name}"?`}
          confirmLabel={ending.revokedAt ? 'Delete key' : 'Revoke key'}
          onConfirm={() => end(ending)}
          onClose={() => setEnding(null)}
        >
          {ending.revokedAt
            ? 'It disappears from this list for good.'
            : 'Whatever uses this key stops working at once. This cannot be undone.'}
        </ConfirmDanger>
      )}
    </Section>
  );
}
