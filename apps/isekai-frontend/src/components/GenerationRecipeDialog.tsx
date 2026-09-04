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

import { useEffect, useState, type ChangeEvent, type FormEvent } from 'react';
import type {
  ComfyConnection,
  GenerationOutputPolicy,
  GenerationRecipe,
  GenerationRecipeInput,
  GenerationTriggerMode,
} from '@/lib/api';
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
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import { Upload } from 'lucide-react';

const ALL_DAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];

const EMPTY_WORKFLOW = '';

interface Props {
  open: boolean;
  recipe: GenerationRecipe | null;
  connections: ComfyConnection[];
  saving: boolean;
  onOpenChange: (open: boolean) => void;
  onSave: (value: GenerationRecipeInput) => Promise<void>;
}

export function GenerationRecipeDialog({
  open,
  recipe,
  connections,
  saving,
  onOpenChange,
  onSave,
}: Props) {
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [connectionId, setConnectionId] = useState('');
  const [enabled, setEnabled] = useState(false);
  const [workflowText, setWorkflowText] = useState(EMPTY_WORKFLOW);
  const [triggerMode, setTriggerMode] = useState<GenerationTriggerMode>('manual');
  const [outputPolicy, setOutputPolicy] = useState<GenerationOutputPolicy>('manual_review');
  const [lowWatermark, setLowWatermark] = useState(5);
  const [targetStock, setTargetStock] = useState(10);
  const [scheduledQuantity, setScheduledQuantity] = useState(1);
  const [scheduleTime, setScheduleTime] = useState('02:00');
  const [maxPerRun, setMaxPerRun] = useState(5);
  const [maxPerDay, setMaxPerDay] = useState(20);
  const [cooldownMinutes, setCooldownMinutes] = useState(30);
  const [timeoutMinutes, setTimeoutMinutes] = useState(180);
  const [formError, setFormError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setName(recipe?.name ?? '');
    setDescription(recipe?.description ?? '');
    setConnectionId(recipe?.connectionId ?? '');
    setEnabled(recipe?.enabled ?? false);
    setWorkflowText(recipe ? JSON.stringify(recipe.workflow, null, 2) : EMPTY_WORKFLOW);
    setTriggerMode(recipe?.triggerMode ?? 'manual');
    setOutputPolicy(recipe?.outputPolicy ?? 'manual_review');
    setLowWatermark(recipe?.lowWatermark ?? 5);
    setTargetStock(recipe?.targetStock ?? 10);
    setScheduledQuantity(recipe?.scheduledQuantity ?? 1);
    setScheduleTime(recipe?.scheduleTime ?? '02:00');
    setMaxPerRun(recipe?.maxPerRun ?? 5);
    setMaxPerDay(recipe?.maxPerDay ?? 20);
    setCooldownMinutes(recipe?.cooldownMinutes ?? 30);
    setTimeoutMinutes(recipe?.timeoutMinutes ?? 180);
    setFormError(null);
  }, [open, recipe]);

  useEffect(() => {
    if (open && !recipe && !connectionId && connections[0]) {
      setConnectionId(connections[0].id);
    }
  }, [connectionId, connections, open, recipe]);

  function changeTrigger(value: GenerationTriggerMode) {
    setTriggerMode(value);
    if (value === 'inventory' || value === 'scheduled_inventory') {
      setOutputPolicy('direct_to_draft');
    }
  }

  async function importWorkflow(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    if (!file) return;
    try {
      const parsed = JSON.parse(await file.text()) as Record<string, unknown>;
      setWorkflowText(JSON.stringify(parsed, null, 2));
      setFormError(null);
    } catch {
      setFormError('The selected file is not valid JSON.');
    } finally {
      event.target.value = '';
    }
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    setFormError(null);
    let workflow: Record<string, unknown>;
    try {
      const parsed = JSON.parse(workflowText) as unknown;
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error();
      workflow = parsed as Record<string, unknown>;
    } catch {
      setFormError('Workflow must be valid ComfyUI API-format JSON.');
      return;
    }

    await onSave({
      name: name.trim(),
      description: description.trim() || null,
      connectionId,
      enabled,
      workflow,
      triggerMode,
      outputPolicy,
      lowWatermark,
      targetStock,
      scheduledQuantity,
      scheduleTime: triggerMode.startsWith('scheduled_') ? scheduleTime : null,
      daysOfWeek: recipe?.daysOfWeek ?? ALL_DAYS,
      maxPerRun,
      maxPerDay,
      cooldownMinutes,
      timeoutMinutes,
    });
  }

  const usesInventory = triggerMode === 'inventory' || triggerMode === 'scheduled_inventory';
  const usesSchedule = triggerMode.startsWith('scheduled_');

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[92vh] max-w-3xl overflow-y-auto">
        <form onSubmit={submit} className="space-y-6">
          <DialogHeader>
            <DialogTitle>{recipe ? 'Edit generator' : 'New generator'}</DialogTitle>
            <DialogDescription>
              Store an API-format ComfyUI workflow and choose when Core should request it.
            </DialogDescription>
          </DialogHeader>

          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-2">
              <Label htmlFor="generator-name">Name</Label>
              <Input
                id="generator-name"
                value={name}
                onChange={(event) => setName(event.target.value)}
                placeholder="Portrait draft refill"
                required
              />
            </div>
            <div className="space-y-2">
              <Label>ComfyUI connection</Label>
              <Select value={connectionId} onValueChange={setConnectionId}>
                <SelectTrigger>
                  <SelectValue placeholder="Select a server" />
                </SelectTrigger>
                <SelectContent>
                  {connections.map((connection) => (
                    <SelectItem key={connection.id} value={connection.id}>
                      {connection.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>

          <div className="space-y-2">
            <Label htmlFor="generator-description">Description</Label>
            <Input
              id="generator-description"
              value={description}
              onChange={(event) => setDescription(event.target.value)}
              placeholder="What this workflow generates"
            />
          </div>

          <div className="space-y-2">
            <div className="flex items-center justify-between gap-3">
              <div>
                <Label htmlFor="generator-workflow">Workflow JSON</Label>
                <p className="text-xs text-muted-foreground">
                  Export with ComfyUI’s Save (API Format). Multiple Isekai upload nodes are
                  supported.
                </p>
              </div>
              <Button type="button" variant="outline" size="sm" asChild>
                <label className="cursor-pointer">
                  <Upload className="mr-2 h-4 w-4" /> Import JSON
                  <input
                    type="file"
                    accept="application/json,.json"
                    hidden
                    onChange={importWorkflow}
                  />
                </label>
              </Button>
            </div>
            <Textarea
              id="generator-workflow"
              value={workflowText}
              onChange={(event) => setWorkflowText(event.target.value)}
              className="min-h-52 font-mono text-xs"
              spellCheck={false}
              required
            />
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-2">
              <Label>Trigger</Label>
              <Select
                value={triggerMode}
                onValueChange={(value) => changeTrigger(value as GenerationTriggerMode)}
              >
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="manual">Manual only</SelectItem>
                  <SelectItem value="inventory">Keep drafts stocked</SelectItem>
                  <SelectItem value="scheduled_inventory">Scheduled stock check</SelectItem>
                  <SelectItem value="scheduled_batch">Scheduled fixed batch</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-2">
              <Label>Output destination</Label>
              <Select
                value={outputPolicy}
                onValueChange={(value) => setOutputPolicy(value as GenerationOutputPolicy)}
                disabled={usesInventory}
              >
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="manual_review">Review queue</SelectItem>
                  <SelectItem value="direct_to_draft">Direct to draft</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>

          {usesInventory && (
            <div className="grid gap-4 rounded-lg border p-4 sm:grid-cols-2">
              <NumberField
                label="Low watermark"
                value={lowWatermark}
                min={0}
                onChange={setLowWatermark}
              />
              <NumberField
                label="Refill target"
                value={targetStock}
                min={1}
                onChange={setTargetStock}
              />
            </div>
          )}

          {usesSchedule && (
            <div className="grid gap-4 rounded-lg border p-4 sm:grid-cols-2">
              <div className="space-y-2">
                <Label htmlFor="schedule-time">Time in your Core timezone</Label>
                <Input
                  id="schedule-time"
                  type="time"
                  value={scheduleTime}
                  onChange={(event) => setScheduleTime(event.target.value)}
                  required
                />
              </div>
              {triggerMode === 'scheduled_batch' && (
                <NumberField
                  label="Images per scheduled run"
                  value={scheduledQuantity}
                  min={1}
                  onChange={setScheduledQuantity}
                />
              )}
            </div>
          )}

          <div className="grid gap-4 sm:grid-cols-4">
            <NumberField label="Max per run" value={maxPerRun} min={1} onChange={setMaxPerRun} />
            <NumberField label="Max per day" value={maxPerDay} min={1} onChange={setMaxPerDay} />
            <NumberField
              label="Cooldown (min)"
              value={cooldownMinutes}
              min={1}
              onChange={setCooldownMinutes}
            />
            <NumberField
              label="Timeout (min)"
              value={timeoutMinutes}
              min={5}
              onChange={setTimeoutMinutes}
            />
          </div>

          <div className="flex items-center justify-between rounded-lg border p-3">
            <div>
              <Label htmlFor="generator-enabled">Enable generator</Label>
              <p className="text-xs text-muted-foreground">Manual runs work even while disabled.</p>
            </div>
            <Switch id="generator-enabled" checked={enabled} onCheckedChange={setEnabled} />
          </div>

          {formError && <p className="text-sm text-destructive">{formError}</p>}

          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={saving || !name.trim() || !connectionId}>
              {saving ? 'Saving…' : 'Save generator'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function NumberField({
  label,
  value,
  min,
  onChange,
}: {
  label: string;
  value: number;
  min: number;
  onChange: (value: number) => void;
}) {
  return (
    <div className="space-y-2">
      <Label>{label}</Label>
      <Input
        type="number"
        value={value}
        min={min}
        onChange={(event) => onChange(Number(event.target.value))}
        required
      />
    </div>
  );
}
