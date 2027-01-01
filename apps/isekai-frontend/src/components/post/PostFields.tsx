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

import { useEffect, useRef, type ReactNode } from 'react';
import { ChevronDown } from 'lucide-react';
import type { PostDetail } from '@isekai/shared/api';
import { MAX_TAGS } from '@isekai/shared/automation-text';
import { DescriptionField } from '@/components/fields/DescriptionField';
import { FolderField } from '@/components/fields/FolderField';
import { TagField } from '@/components/fields/TagField';
import { Button } from '@/components/ui/button';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { cn } from '@/lib/utils';
import type { PostForm } from './usePostForm';

const MAX_TITLE = 50;
/** By the number that DeviantArt gives them */
const SIZES = [
  'Original size',
  ...[400, 600, 800, 900, 1024, 1280, 1600, 1920].map((width) => `${width} px`),
];

/** The text of a post. The field that DeviantArt refused is marked and has the focus. */
export function PostFields({ post, form }: { post: PostDetail; form: PostForm }) {
  const { shown, change, titleError, fieldErrors } = form;
  const wrong = post.state === 'failed' && post.problem?.fix === 'edit' ? post.problem : null;
  const root = useRef<HTMLDivElement>(null);
  const wrongField = wrong?.field;
  useEffect(() => {
    if (!wrongField || wrongField === 'file') return;
    const field = root.current?.querySelector<HTMLElement>(
      `[data-field="${wrongField}"] :is(input, textarea)`
    );
    field?.focus({ preventScroll: true });
    field?.scrollIntoView({ block: 'center' });
  }, [wrongField]);

  const tooMany = shown.tags.length - MAX_TAGS;
  const hint = (field: string) =>
    fieldErrors[field] ?? (wrong?.field === field ? wrong.text : undefined);
  const flag = (
    name: 'allowComments' | 'allowDownload' | 'isAiGenerated' | 'noAi' | 'watermark',
    label: string
  ) => <Flag label={label} isOn={shown[name]} onChange={(isOn) => change({ [name]: isOn })} />;

  return (
    <div ref={root} className="space-y-5">
      <Field name="title" hint={titleError ?? hint('title')}>
        <div className="flex items-baseline justify-between gap-2">
          <Label htmlFor="post-title">Title</Label>
          <span className="text-xs tabular-nums text-muted-foreground">
            {shown.title.length}/{MAX_TITLE}
          </span>
        </div>
        <Input
          id="post-title"
          maxLength={MAX_TITLE}
          aria-invalid={titleError !== null || hint('title') !== undefined}
          value={shown.title}
          onChange={(event) => change({ title: event.target.value })}
        />
      </Field>
      <Field
        name="tags"
        label={`Tags (${shown.tags.length})`}
        hint={
          tooMany > 0
            ? `DeviantArt allows at most ${MAX_TAGS} tags. Remove ${tooMany}.`
            : // Not any more, once there are few enough
              wrong?.group === 'tags' && shown.tags !== post.tags
              ? undefined
              : hint('tags')
        }
      >
        {tooMany > 0 && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => change({ tags: shown.tags.slice(0, MAX_TAGS) })}
          >
            Keep the first {MAX_TAGS}
          </Button>
        )}
        <TagField suggestSaved value={shown.tags} onChange={(tags) => change({ tags })} />
      </Field>
      <Field name="description" label="Description" hint={hint('description')}>
        <DescriptionField
          value={shown.description}
          onChange={(description) => change({ description })}
        />
      </Field>
      <Field name="folder" label="Folder" hint={hint('folderIds')}>
        <FolderField value={shown.folderIds} onChange={(folderIds) => change({ folderIds })} />
      </Field>

      <Collapsible>
        <CollapsibleTrigger className="group flex min-h-11 items-center gap-2 text-left text-sm font-medium lg:min-h-9">
          <ChevronDown
            aria-hidden="true"
            className="h-4 w-4 transition-transform group-data-[state=closed]:-rotate-90"
          />
          More
          <span className="font-normal text-muted-foreground">
            mature, comments, download, AI, watermark, size
          </span>
        </CollapsibleTrigger>
        <CollapsibleContent className="space-y-1 pt-2">
          <Flag
            label="Mature"
            isOn={shown.isMature}
            onChange={(isMature) =>
              change({
                isMature,
                // DeviantArt wants a level with it
                ...(isMature && !shown.matureLevel ? { matureLevel: 'moderate' } : {}),
              })
            }
          />
          {shown.isMature && (
            <RadioGroup
              aria-label="How mature"
              value={shown.matureLevel ?? 'moderate'}
              onValueChange={(value) => change({ matureLevel: value as 'moderate' | 'strict' })}
              className="flex gap-6 pb-2"
            >
              {(['moderate', 'strict'] as const).map((level) => (
                <Label key={level} className="flex min-h-9 items-center gap-2 font-normal">
                  <RadioGroupItem value={level} />
                  {level === 'moderate' ? 'Moderate' : 'Strict'}
                </Label>
              ))}
            </RadioGroup>
          )}
          {flag('allowComments', 'Allow comments')}
          {flag('allowDownload', 'Allow free download')}
          {flag('isAiGenerated', 'Made with AI')}
          {flag('noAi', 'Not for training AI')}
          {flag('watermark', 'Watermark')}
          {shown.files > 1 && (
            <Flag
              label="Each image becomes a post of its own"
              isOn={shown.onePostPerFile}
              onChange={(onePostPerFile) => change({ onePostPerFile })}
            />
          )}
          <div className="flex min-h-11 items-center justify-between gap-4">
            <Label htmlFor="post-size" className="font-normal">
              Largest size shown
            </Label>
            <Select
              value={String(shown.displaySize)}
              onValueChange={(value) => change({ displaySize: Number(value) })}
            >
              <SelectTrigger id="post-size" className="w-40">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {SIZES.map((label, value) => (
                  <SelectItem key={label} value={String(value)}>
                    {label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </CollapsibleContent>
      </Collapsible>
    </div>
  );
}

function Field({
  name,
  label,
  hint,
  children,
}: {
  name: string;
  label?: string;
  hint?: string;
  children: ReactNode;
}) {
  return (
    <div
      role="group"
      aria-label={label}
      data-field={name}
      className={cn('space-y-2', hint && 'border-l-2 border-danger pl-3')}
    >
      {label && (
        <p aria-hidden="true" className="text-sm font-medium leading-none">
          {label}
        </p>
      )}
      {hint && (
        <p role="alert" className="text-sm text-danger">
          {hint}
        </p>
      )}
      {children}
    </div>
  );
}

function Flag({
  label,
  isOn,
  onChange,
}: {
  label: string;
  isOn: boolean;
  onChange(isOn: boolean): void;
}) {
  return (
    <Label className="flex min-h-11 cursor-pointer items-center justify-between gap-4 font-normal">
      {label}
      <Switch checked={isOn} onCheckedChange={onChange} />
    </Label>
  );
}

/** What a post that cannot be changed says. */
export function PostText({ post }: { post: PostDetail }) {
  return (
    <dl className="space-y-4 text-sm">
      {post.tags.length > 0 && (
        <div>
          <dt className="mb-1 font-medium">Tags ({post.tags.length})</dt>
          <dd className="text-muted-foreground [overflow-wrap:anywhere]">{post.tags.join(', ')}</dd>
        </div>
      )}
      {post.description.trim() && (
        <div>
          <dt className="mb-1 font-medium">Description</dt>
          <dd className="whitespace-pre-line text-muted-foreground [overflow-wrap:anywhere]">
            {post.description}
          </dd>
        </div>
      )}
    </dl>
  );
}
