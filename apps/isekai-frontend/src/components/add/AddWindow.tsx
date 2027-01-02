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

import { useEffect, useRef, useState } from 'react';
import { ImagePlus, Loader2, Play, X } from 'lucide-react';
import { DescriptionField } from '@/components/fields/DescriptionField';
import { FolderField } from '@/components/fields/FolderField';
import { TagField } from '@/components/fields/TagField';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { useCounts } from '@/hooks/useCounts';
import { UPLOAD_TYPES } from '@/lib/image';
import { cn } from '@/lib/utils';
import { useAccount } from '@/stores/session';
import {
  addChosen,
  chooseFiles,
  discardChosen,
  removeChosen,
  useUploads,
  type Destination,
  type Plan,
  type UploadFile,
} from './uploads';

const images = (count: number) => (count === 1 ? '1 image' : `${count} images`);

/** "2 cannot be used: too large, wrong type" */
function refusedText(refused: { short: string }[]): string {
  return `${refused.length} cannot be used: ${[...new Set(refused.map(({ short }) => short))].join(', ')}`;
}

/** Choose files, say once what they share, and where they go. */
export function AddWindow({ onClose }: { onClose(): void }) {
  const { username } = useAccount();
  const chosen = useUploads((state) => state.chosen);
  const { data: counts } = useCounts();
  const input = useRef<HTMLInputElement>(null);
  const [isAsking, setAsking] = useState(false);
  const [isShowingRefused, setShowingRefused] = useState(false);
  const [plan, setPlan] = useState<Plan>({
    title: { type: 'name' },
    tags: [],
    folderIds: [],
    description: '',
    isOnePost: false,
    then: 'ready',
  });
  const [sameTitle, setSameTitle] = useState('');
  const [isDescribing, setDescribing] = useState(false);
  const change = (changes: Partial<Plan>) => setPlan((before) => ({ ...before, ...changes }));

  const files = chosen?.files ?? [];
  const refused = chosen?.refused ?? [];
  const isSame = plan.title.type === 'same';
  const isOnePost = plan.isOnePost && files.length > 1;
  const isPaused = Boolean(counts?.paused);
  const needsTitle = isSame && !sameTitle.trim();

  const leave = () => {
    discardChosen();
    onClose();
  };
  /** Nothing is lost by a click beside the window. */
  const tryToLeave = () => (files.length > 0 ? setAsking(!isAsking) : leave());
  const add = () => {
    addChosen({
      ...plan,
      isOnePost,
      title: isSame ? { type: 'same', text: sameTitle } : { type: 'name' },
    });
    onClose();
  };

  const what = isOnePost ? `1 post with ${images(files.length)}` : images(files.length);
  const destinations: [Destination, string, string][] = [
    ['ready', 'Keep in Ready', 'Automations that are on can post them from there.'],
    ['review', 'Review first', 'They wait in Review until you approve them.'],
    ['schedule', 'Schedule...', 'You choose the times as soon as they are added.'],
    [
      'publish',
      'Publish now',
      isPaused
        ? 'Posting is paused. Resume it to publish.'
        : `You are asked once more when they are added. Then they are public on ${username}.`,
    ],
  ];

  return (
    <Dialog open onOpenChange={(open) => !open && tryToLeave()}>
      <DialogContent className="flex max-h-[100dvh] max-w-2xl flex-col gap-0 p-0 sm:p-0 max-sm:h-[100dvh] max-sm:rounded-none sm:max-h-[90dvh]">
        <DialogHeader className="p-4 pb-3 pr-12 text-left sm:p-6 sm:pb-3">
          <DialogTitle className="text-base leading-6 [overflow-wrap:anywhere]">
            Add images to {username}
          </DialogTitle>
          <DialogDescription>
            {files.length > 0
              ? `${images(files.length)} chosen. They are sent while you fill this in.`
              : 'PNG, JPEG, GIF, WebP or a video, up to 50 MB each.'}
          </DialogDescription>
        </DialogHeader>
        <input
          ref={input}
          type="file"
          multiple
          accept={UPLOAD_TYPES.join()}
          aria-label="Choose images"
          className="hidden"
          onChange={(event) => {
            chooseFiles([...(event.target.files ?? [])]);
            // The same file can be chosen again after it was removed
            event.target.value = '';
          }}
        />

        <div className="min-h-0 flex-1 space-y-5 overflow-y-auto px-4 pb-4 sm:px-6">
          {files.length === 0 ? (
            <button
              type="button"
              onClick={() => input.current?.click()}
              className="flex min-h-48 w-full flex-col items-center justify-center gap-2 rounded-lg border-2 border-dashed border-input p-6 text-sm hover:bg-secondary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <ImagePlus className="h-8 w-8" aria-hidden="true" />
              <span className="text-base font-semibold">Choose images</span>
              <span className="hidden font-normal text-muted-foreground lg:block">
                or drop them anywhere
              </span>
            </button>
          ) : (
            <ul
              aria-label="Chosen images"
              className="grid max-h-56 grid-cols-4 gap-2 overflow-y-auto sm:max-h-40 sm:grid-cols-8"
            >
              <li>
                <button
                  type="button"
                  aria-label="Choose more images"
                  onClick={() => input.current?.click()}
                  className="flex aspect-square w-full items-center justify-center rounded-md border-2 border-dashed border-input hover:bg-secondary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <ImagePlus className="h-5 w-5" aria-hidden="true" />
                </button>
              </li>
              {files.map((file) => (
                <ChosenFile key={file.id} file={file} />
              ))}
            </ul>
          )}
          {refused.length > 0 && (
            <div role="status" className="text-sm text-amber-300">
              {refusedText(refused)}.{' '}
              <button
                type="button"
                className="font-medium text-foreground underline"
                aria-expanded={isShowingRefused}
                onClick={() => setShowingRefused(!isShowingRefused)}
              >
                {isShowingRefused ? 'Hide' : 'See which'}
              </button>
              {isShowingRefused && (
                <ul className="mt-1 max-h-32 overflow-y-auto text-foreground">
                  {refused.map(({ name, text }, index) => (
                    <li key={index} className="[overflow-wrap:anywhere]">
                      {name}: {text}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}

          {files.length > 0 && (
            <>
              <div className="grid gap-5 sm:grid-cols-2">
                <Field label="Tags">
                  <TagField value={plan.tags} onChange={(tags) => change({ tags })} suggestSaved />
                </Field>
                <Field label="Folder">
                  <FolderField
                    value={plan.folderIds}
                    onChange={(folderIds) => change({ folderIds })}
                  />
                </Field>
              </div>
              <Field label="Title">
                <RadioGroup
                  aria-label="Title"
                  value={plan.title.type}
                  onValueChange={(type) =>
                    change({ title: type === 'same' ? { type, text: '' } : { type: 'name' } })
                  }
                  className="gap-x-5 gap-y-0 sm:grid-cols-2"
                >
                  <Choice value="name" label="The file name" />
                  <Choice
                    value="same"
                    label={
                      isOnePost || files.length === 1
                        ? 'Another title'
                        : 'The same title and a number'
                    }
                  />
                </RadioGroup>
                {isSame && (
                  <Input
                    aria-label="Title of the posts"
                    autoFocus
                    maxLength={50}
                    value={sameTitle}
                    onChange={(event) => setSameTitle(event.target.value)}
                  />
                )}
                {files.length > 1 && (
                  <label className="flex min-h-11 cursor-pointer items-center gap-3 text-sm lg:min-h-8">
                    <Checkbox
                      checked={plan.isOnePost}
                      onCheckedChange={(checked) => change({ isOnePost: checked === true })}
                    />
                    All in one post
                  </label>
                )}
              </Field>
              {isDescribing ? (
                <Field label="Description">
                  <DescriptionField
                    value={plan.description}
                    onChange={(description) => change({ description })}
                  />
                </Field>
              ) : (
                <Button
                  variant="outline"
                  className="h-11 lg:h-9"
                  onClick={() => setDescribing(true)}
                >
                  Add a description
                </Button>
              )}
              <Field label="Then">
                <RadioGroup
                  aria-label="Then"
                  value={plan.then}
                  onValueChange={(then) => change({ then: then as Destination })}
                  className="gap-x-5 gap-y-0 sm:grid-cols-2"
                >
                  {destinations.map(([value, label]) => (
                    <Choice
                      key={value}
                      value={value}
                      label={label}
                      disabled={value === 'publish' && isPaused}
                    />
                  ))}
                </RadioGroup>
                <p className="text-sm text-muted-foreground" aria-live="polite">
                  {destinations.find(([value]) => value === plan.then)![2]}
                  {isPaused &&
                    plan.then !== 'publish' &&
                    ' Posting is paused, so nothing can be published now.'}
                </p>
              </Field>
            </>
          )}
        </div>

        {isAsking ? (
          <div
            role="alertdialog"
            aria-label="Close without adding?"
            className="flex flex-wrap items-center gap-2 border-t p-4 sm:px-6"
          >
            <p className="mr-auto text-sm">
              Close without adding {files.length === 1 ? 'it' : 'them'}?
            </p>
            <Button
              ref={(button) => button?.focus()}
              className="h-11 lg:h-9"
              onClick={() => setAsking(false)}
            >
              Stay here
            </Button>
            <Button variant="destructive" className="h-11 lg:h-9" onClick={leave}>
              Close without adding
            </Button>
          </div>
        ) : (
          <div className="flex items-center justify-end gap-2 border-t p-4 sm:px-6">
            {needsTitle && files.length > 0 && (
              <p className="mr-auto text-sm text-muted-foreground">Enter a title first.</p>
            )}
            <Button variant="outline" className="h-11 lg:h-9" onClick={tryToLeave}>
              Cancel
            </Button>
            {files.length > 0 && (
              <Button className="h-11 lg:h-9" disabled={needsTitle} onClick={add}>
                Add {what}
                {plan.then === 'schedule' && ', then schedule'}
                {plan.then === 'publish' && ', then publish'}
              </Button>
            )}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="space-y-2">
      <p className="text-sm font-medium">{label}</p>
      {children}
    </div>
  );
}

function Choice({ value, label, disabled }: { value: string; label: string; disabled?: boolean }) {
  const id = `add-${value}`;
  return (
    <div className="flex min-h-11 items-center gap-3 lg:min-h-8">
      <RadioGroupItem id={id} value={value} disabled={disabled} />
      <Label htmlFor={id} className={cn('cursor-pointer font-normal', disabled && 'opacity-50')}>
        {label}
      </Label>
    </div>
  );
}

function ChosenFile({ file }: { file: UploadFile }) {
  const { id, name, preview, isVideo, state, error } = file;
  const [isBroken, setBroken] = useState(false);
  useEffect(() => setBroken(false), [preview]);
  return (
    <li className="relative [content-visibility:auto]" title={error ? `${name}: ${error}` : name}>
      {isVideo || isBroken ? (
        <span className="flex aspect-square items-center justify-center overflow-hidden rounded-md bg-secondary p-1 text-xs [overflow-wrap:anywhere]">
          {isVideo ? <Play className="h-5 w-5" aria-label={name} /> : name.slice(0, 12)}
        </span>
      ) : (
        <img
          src={preview}
          alt={name}
          loading="lazy"
          decoding="async"
          onError={() => setBroken(true)}
          className={cn(
            'aspect-square w-full rounded-md bg-secondary object-cover',
            state !== 'sent' && 'opacity-60'
          )}
        />
      )}
      {state === 'sending' && (
        <Loader2
          className="absolute bottom-1 left-1 h-4 w-4 animate-spin motion-reduce:animate-none"
          aria-label="Sending"
        />
      )}
      {error && (
        <span className="absolute inset-x-0 bottom-0 rounded-b-md bg-background/85 px-1 text-xs text-amber-300">
          Not sent
        </span>
      )}
      <button
        type="button"
        aria-label={`Remove ${name}`}
        onClick={() => removeChosen(id)}
        className="absolute right-0 top-0 flex h-8 w-8 items-start justify-end p-1"
      >
        <span className="rounded bg-background/85 p-0.5">
          <X className="h-3.5 w-3.5" aria-hidden="true" />
        </span>
      </button>
    </li>
  );
}
