import { useId, useState, type ReactNode } from 'react';
import { ChevronRight, Plus } from 'lucide-react';
import type { AutomationInput, Fill } from '@isekai/shared/api';
import { DescriptionField } from '@/components/fields/DescriptionField';
import { FolderField } from '@/components/fields/FolderField';
import { TagField } from '@/components/fields/TagField';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { cn } from '@/lib/utils';
import { Choice, Problem } from './Choice';
import { count } from './run-text';
import { AddLineButton } from './ScheduleFields';
import type { Settings } from './settings';

type FillIn = AutomationInput['fillIn'];
type FillField = keyof FillIn;
type AlwaysField = keyof AutomationInput['always'];

const SIZES = [
  'Original',
  '400 px',
  '600 px',
  '800 px',
  '900 px',
  '1024 px',
  '1280 px',
  '1600 px',
  '1920 px',
];

const FILLS: { field: FillField; label: string; start: Fill<unknown> }[] = [
  { field: 'description', label: 'Description', start: { value: '', replace: false } },
  { field: 'tags', label: 'Tags', start: { value: [], replace: false } },
  { field: 'folderIds', label: 'Folders', start: { value: [], replace: false } },
  { field: 'matureLevel', label: 'Mature level', start: { value: 'moderate', replace: false } },
  { field: 'displaySize', label: 'Size', start: { value: 8, replace: false } },
];
const ALWAYS: { field: AlwaysField; label: string }[] = [
  { field: 'isMature', label: 'Mature' },
  { field: 'isAiGenerated', label: 'Made with AI' },
  { field: 'noAi', label: 'Not for training AI' },
  { field: 'allowComments', label: 'Comments' },
  { field: 'allowDownload', label: 'Free download' },
  { field: 'watermark', label: 'Watermark' },
];
/** What a sale decides by itself */
const SET_BY_SALE: AlwaysField[] = ['allowDownload', 'watermark'];

interface MoreFieldsProps {
  value: Settings;
  onChange(changes: Partial<Settings>): void;
  problems: Record<string, string>;
}

/** How many of these options are in use. */
const countUsed = ({ lateByUpTo, privateOnly, fillIn, always }: Settings) =>
  Number(lateByUpTo > 0) +
  Number(privateOnly) +
  Object.keys(fillIn).length +
  Object.values(always).filter((value) => value !== undefined).length;

/** What most automations never need. Open if something in it is used. */
export function MoreFields({ value, onChange, problems }: MoreFieldsProps) {
  const used = countUsed(value);
  const [isOpen, setOpen] = useState(used > 0);
  const id = useId();
  const hasProblem = Object.keys(problems).some((path) => /^(fillIn|privateOnly)/.test(path));
  const isShown = isOpen || hasProblem;
  const isPublic = value.audience.type === 'everyone';
  const isForSale = value.savedPriceId !== null;

  const fill = (field: FillField, next: Fill<unknown> | undefined) => {
    const { [field]: _old, ...others } = value.fillIn;
    onChange({ fillIn: next ? { ...others, [field]: next } : others });
  };
  const setAlways = (field: AlwaysField, next: boolean | undefined) => {
    const { [field]: _old, ...others } = value.always;
    onChange({ always: next === undefined ? others : { ...others, [field]: next } });
  };
  const missing = FILLS.filter(({ field }) => !value.fillIn[field]);

  return (
    <section>
      <button
        type="button"
        aria-expanded={isShown}
        aria-controls={id}
        onClick={() => setOpen(!isShown)}
        className="flex min-h-11 w-full items-center gap-2 rounded-md text-left text-sm font-normal focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <ChevronRight
          aria-hidden="true"
          className={cn('h-4 w-4 shrink-0 transition-transform', isShown && 'rotate-90')}
        />
        <span>
          <span className="font-medium">More</span>{' '}
          <span className="text-muted-foreground">
            {used > 0
              ? count(used, 'option') + ' used'
              : 'text and tags for images without, a random delay, private uploads, other times'}
          </span>
        </span>
      </button>
      {isShown && (
        <div id={id} className="space-y-6 pb-2 pt-3">
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <span>Go out</span>
            <Choice
              label="Random delay"
              value={String(value.lateByUpTo)}
              onChange={(minutes) =>
                onChange({ lateByUpTo: Number(minutes) as Settings['lateByUpTo'] })
              }
              options={[
                { value: '0', label: 'at the minute above' },
                ...['5', '15', '30', '60'].map((minutes) => ({
                  value: minutes,
                  label: `up to ${minutes} minutes later`,
                })),
              ]}
            />
          </div>

          {isPublic && (
            <div>
              <label className="flex min-h-11 items-center gap-3 text-sm sm:min-h-0">
                <Checkbox
                  checked={value.privateOnly}
                  disabled={isForSale && !value.privateOnly}
                  onCheckedChange={(checked) => onChange({ privateOnly: checked === true })}
                  className="h-5 w-5 shrink-0"
                />
                <span>
                  Only upload as Private on DeviantArt
                  <span className="block text-[13px] leading-[18px] text-muted-foreground">
                    {isForSale
                      ? 'Not possible together with a sale.'
                      : 'Nothing becomes public until you publish it yourself.'}
                  </span>
                </span>
              </label>
              <Problem>{problems.privateOnly}</Problem>
            </div>
          )}

          <Group title="Fill in when missing" text="Only for images that have none of their own.">
            {FILLS.map(({ field, label }) => {
              const current = value.fillIn[field];
              if (!current) return null;
              return (
                <div key={field} className="space-y-2 border-l-2 pl-3">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-sm font-medium">{label}</span>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      aria-label={`Remove ${label}`}
                      onClick={() => fill(field, undefined)}
                    >
                      Remove
                    </Button>
                  </div>
                  <FillValue field={field} fillIn={value.fillIn} onChange={fill} />
                  <label className="flex min-h-11 items-center gap-2 text-sm text-muted-foreground sm:min-h-0">
                    <Checkbox
                      checked={current.replace}
                      onCheckedChange={(checked) =>
                        fill(field, { ...current, replace: checked === true })
                      }
                      className="h-5 w-5 shrink-0"
                    />
                    Replace it even if the image has its own
                  </label>
                  <Problem>{problems[`fillIn.${field}`]}</Problem>
                </div>
              );
            })}
            {missing.length > 0 && (
              <div className="flex flex-wrap gap-2">
                {missing.map(({ field, label, start }) => (
                  <Button
                    key={field}
                    type="button"
                    variant="outline"
                    size="sm"
                    className="h-11 sm:h-8"
                    onClick={() => fill(field, start)}
                  >
                    <Plus /> {label}
                  </Button>
                ))}
              </div>
            )}
          </Group>

          <Group title="Always set" text="On every image, whatever it has now.">
            <div className="grid gap-x-8 gap-y-2 sm:grid-cols-2">
              {ALWAYS.map(({ field, label }) => {
                const isFixed = isForSale && SET_BY_SALE.includes(field);
                const current = value.always[field];
                return (
                  <div key={field} className="flex items-center justify-between gap-3 text-sm">
                    <span>{label}</span>
                    {isFixed ? (
                      <span className="text-muted-foreground">
                        {field === 'watermark' ? 'Yes' : 'No'}, because of the sale
                      </span>
                    ) : (
                      <Choice
                        label={label}
                        value={current === undefined ? '' : current ? 'yes' : 'no'}
                        onChange={(next) => setAlways(field, next ? next === 'yes' : undefined)}
                        className="w-40"
                        options={[
                          { value: '', label: 'As it is' },
                          { value: 'yes', label: 'Yes' },
                          { value: 'no', label: 'No' },
                        ]}
                      />
                    )}
                  </div>
                );
              })}
            </div>
          </Group>

          <AddLineButton value={value.schedule} onChange={(schedule) => onChange({ schedule })} />
        </div>
      )}
    </section>
  );
}

function Group({ title, text, children }: { title: string; text: string; children: ReactNode }) {
  return (
    <div role="group" aria-label={title} className="space-y-3">
      <p className="text-sm">
        <span className="font-medium">{title}.</span>{' '}
        <span className="text-muted-foreground">{text}</span>
      </p>
      {children}
    </div>
  );
}

function FillValue({
  field,
  fillIn,
  onChange,
}: {
  field: FillField;
  fillIn: FillIn;
  onChange(field: FillField, next: Fill<unknown>): void;
}) {
  const set = (value: unknown) =>
    onChange(field, { value, replace: fillIn[field]?.replace ?? false });
  switch (field) {
    case 'description':
      return <DescriptionField value={fillIn.description!.value} onChange={set} />;
    case 'tags':
      return <TagField value={fillIn.tags!.value} onChange={set} suggestSaved />;
    case 'folderIds':
      return <FolderField value={fillIn.folderIds!.value} onChange={set} />;
    case 'matureLevel':
      return (
        <Choice
          label="Mature level"
          value={fillIn.matureLevel!.value}
          onChange={set}
          options={[
            { value: 'moderate', label: 'Moderate' },
            { value: 'strict', label: 'Strict' },
          ]}
        />
      );
    case 'displaySize':
      return (
        <Choice
          label="Size"
          value={String(fillIn.displaySize!.value)}
          onChange={(size) => set(Number(size))}
          options={SIZES.map((label, index) => ({ value: String(index), label }))}
        />
      );
  }
}
