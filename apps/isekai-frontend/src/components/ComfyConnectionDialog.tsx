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
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the
 * GNU Affero General Public License for more details.
 */

import { useEffect, useState, type FormEvent } from 'react';
import type { ComfyConnection } from '@/lib/api/generation';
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
import { Switch } from '@/components/ui/switch';

export interface ComfyConnectionInput {
  name: string;
  baseUrl: string;
  enabled: boolean;
}

interface Props {
  open: boolean;
  connection: ComfyConnection | null;
  saving: boolean;
  onOpenChange: (open: boolean) => void;
  onSave: (value: ComfyConnectionInput) => Promise<void>;
}

export function ComfyConnectionDialog({ open, connection, saving, onOpenChange, onSave }: Props) {
  const [name, setName] = useState('');
  const [baseUrl, setBaseUrl] = useState('http://127.0.0.1:8188');
  const [enabled, setEnabled] = useState(true);

  useEffect(() => {
    if (!open) return;
    setName(connection?.name ?? 'ComfyUI Server');
    setBaseUrl(connection?.baseUrl ?? 'http://127.0.0.1:8188');
    setEnabled(connection?.enabled ?? true);
  }, [connection, open]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    await onSave({ name: name.trim(), baseUrl: baseUrl.trim(), enabled });
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <form onSubmit={submit} className="space-y-5">
          <DialogHeader>
            <DialogTitle>
              {connection ? 'Edit ComfyUI connection' : 'Add ComfyUI connection'}
            </DialogTitle>
            <DialogDescription>
              Use a private VPN or authenticated reverse-proxy URL. Do not expose bare ComfyUI to
              the public internet.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-2">
            <Label htmlFor="connection-name">Name</Label>
            <Input
              id="connection-name"
              value={name}
              onChange={(event) => setName(event.target.value)}
              maxLength={100}
              required
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="connection-url">Server URL</Label>
            <Input
              id="connection-url"
              value={baseUrl}
              onChange={(event) => setBaseUrl(event.target.value)}
              placeholder="http://100.64.0.10:8188"
              type="url"
              required
            />
          </div>
          <div className="flex items-center justify-between rounded-lg border p-3">
            <div>
              <Label htmlFor="connection-enabled">Enabled</Label>
              <p className="text-xs text-muted-foreground">Disabled servers cannot receive work.</p>
            </div>
            <Switch id="connection-enabled" checked={enabled} onCheckedChange={setEnabled} />
          </div>

          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={saving || !name.trim() || !baseUrl.trim()}>
              {saving ? 'Saving…' : 'Save connection'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
