import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { MAX_TIERS } from '@isekai/shared/automation-text';
import { ErrorState } from '@/components/ErrorState';
import { HelperNote } from '@/components/sales/HelperNote';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { automations } from '@/lib/api/automations';
import { connections } from '@/lib/api/keys';
import { pricePresets, type PricePreset } from '@/lib/api/sales';
import { automationKeys, connectionKeys, savedPriceKeys } from '@/lib/query-keys';
import { cn } from '@/lib/utils';
import { Choice, Problem } from './Choice';
import type { Settings } from './settings';

type Changes = Partial<Settings>;
interface AudienceFieldsProps {
  value: Settings;
  onChange(changes: Changes): void;
  problems: Record<string, string>;
}

/** Who sees the posts, and which images are taken. */
export function AudienceFields({ value, onChange, problems }: AudienceFieldsProps) {
  const { audience, savedPriceId, takes } = value;
  const kind =
    audience.type === 'subscribers' ? 'subscribers' : savedPriceId !== null ? 'sale' : 'everyone';

  const choose = (next: typeof kind) => {
    if (next === 'subscribers') {
      const tiers = audience.type === 'subscribers' ? audience.tiers : [];
      onChange({
        audience: { type: 'subscribers', tiers },
        savedPriceId: null,
        privateOnly: false,
      });
    } else {
      onChange({
        audience: { type: 'everyone' },
        // Empty: still to choose, which the checks refuse to save
        savedPriceId: next === 'sale' ? '' : null,
        ...(next === 'sale' && { privateOnly: false }),
      });
    }
  };

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <span className="inline-flex max-w-full items-center gap-2">
          for
          <Choice
            label="Who sees it"
            value={kind}
            onChange={choose}
            options={[
              { value: 'everyone', label: 'everyone' },
              { value: 'subscribers', label: 'subscribers' },
              { value: 'sale', label: 'everyone, then for sale' },
            ]}
          />
        </span>
        <span className="inline-flex max-w-full items-center gap-2">
          taking
          <Choice
            label="Which images"
            value={takes}
            onChange={(next) => onChange({ takes: next })}
            options={[
              { value: 'oldest', label: 'oldest first' },
              { value: 'newest', label: 'newest first' },
              { value: 'random', label: 'random' },
            ]}
          />
        </span>
      </div>
      {audience.type === 'subscribers' && (
        <TierField
          value={audience.tiers}
          onChange={(tiers) => onChange({ audience: { type: 'subscribers', tiers } })}
          problem={problems['audience.tiers']}
        />
      )}
      {kind === 'sale' && (
        <SavedPriceField
          value={savedPriceId ?? ''}
          onChange={(id) => onChange({ savedPriceId: id })}
          problem={problems.savedPriceId}
        />
      )}
      <p className="text-[13px] leading-[18px] text-muted-foreground">
        Images you have looked at go first, then the other Ready ones.
      </p>
    </div>
  );
}

function TierField({
  value,
  onChange,
  problem,
}: {
  value: string[];
  onChange(value: string[]): void;
  problem?: string;
}) {
  const [text, setText] = useState('');
  // Without them, a tier can still be typed
  const { data } = useQuery({ queryKey: automationKeys.tiers, queryFn: automations.tiers });
  const helper = useQuery({ queryKey: connectionKeys.all, queryFn: connections.get }).data?.helper;
  const isIn = (names: string[], name: string) =>
    names.some((other) => other.toLowerCase() === name.toLowerCase());
  const known = [...value, ...(data?.tiers ?? []).filter((name) => !isIn(value, name))].sort(
    (a, b) => a.localeCompare(b)
  );

  const add = () => {
    // "Tall, Grande" means two. Together they would be a tier that DeviantArt does not have
    const next = [...value];
    for (const name of text.split(',').map((part) => part.trim())) {
      if (name && !isIn(next, name)) next.push(name);
    }
    if (next.length > value.length) onChange(next);
    setText('');
  };
  return (
    <fieldset className="space-y-2">
      <legend className="sr-only">Tiers</legend>
      <div className="flex flex-wrap items-center gap-2">
        {known.map((name) => {
          const isChosen = value.includes(name);
          return (
            <label
              key={name}
              className={cn(
                'flex min-h-11 cursor-pointer items-center gap-2 rounded-md border border-input px-3 text-sm [overflow-wrap:anywhere] focus-within:ring-2 focus-within:ring-ring sm:min-h-9',
                isChosen && 'border-primary bg-secondary'
              )}
            >
              <Checkbox
                checked={isChosen}
                disabled={!isChosen && value.length >= MAX_TIERS}
                onCheckedChange={() =>
                  onChange(isChosen ? value.filter((other) => other !== name) : [...value, name])
                }
                className="h-5 w-5"
              />
              {name}
            </label>
          );
        })}
        <Input
          aria-label="Another tier"
          aria-invalid={Boolean(problem) || undefined}
          placeholder={known.length > 0 ? 'Another tier' : 'Tall, Grande'}
          value={text}
          maxLength={1000}
          onChange={(event) => setText(event.target.value)}
          onBlur={add}
          onKeyDown={(event) => {
            if (event.key !== 'Enter') return;
            event.preventDefault();
            add();
          }}
          className="h-11 w-44 aria-[invalid=true]:border-destructive sm:h-9"
        />
      </div>
      <Problem>{problem}</Problem>
      <p className="text-[13px] leading-[18px] text-muted-foreground">
        Write each tier exactly as on DeviantArt, several with commas between them. Your browser
        helper checks each post and sends it.
      </p>
      {helper && <HelperNote helper={helper} work="subscribers" inNewTab />}
    </fieldset>
  );
}

function priceText({ name, price, minPrice, maxPrice, currency }: PricePreset): string {
  const money = (cents: number) =>
    new Intl.NumberFormat('en-US', { style: 'currency', currency }).format(cents / 100);
  return minPrice != null && maxPrice != null
    ? `${name}, ${money(minPrice)} to ${money(maxPrice)}`
    : `${name}, ${money(price)}`;
}

function SavedPriceField({
  value,
  onChange,
  problem,
}: {
  value: string;
  onChange(value: string): void;
  problem?: string;
}) {
  const query = useQuery({
    queryKey: [...savedPriceKeys.all, 'choice'],
    queryFn: pricePresets.list,
    // A price made in the other tab is there when this one gets the focus
    staleTime: 0,
  });
  const presets = query.data?.presets;
  const manage = (label: string) => (
    <Link to="/sales?prices=1" target="_blank" className="underline">
      {label}
    </Link>
  );

  return (
    <div className="space-y-2">
      {query.isError && !presets ? (
        <ErrorState
          compact
          title="Saved prices could not be loaded"
          error={query.error}
          onRetry={query.refetch}
        />
      ) : presets?.length === 0 ? (
        <p className="text-sm">You have no saved price yet. {manage('Save one in Sales')}.</p>
      ) : (
        presets && (
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <span>at</span>
            <Choice
              label="Saved price"
              value={value}
              onChange={onChange}
              aria-invalid={Boolean(problem) || undefined}
              options={[
                ...(presets.some(({ id }) => id === value)
                  ? []
                  : [{ value, label: 'Choose a saved price' }]),
                ...presets.map((preset) => ({ value: preset.id, label: priceText(preset) })),
              ]}
            />
            {manage('Saved prices')}
          </div>
        )
      )}
      <Problem>{problem}</Problem>
      <p className="text-[13px] leading-[18px] text-muted-foreground">
        Adds a watermark, limits the size to 1920 px and turns free download off. The browser helper
        then sets the price on DeviantArt.
      </p>
    </div>
  );
}
