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

import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import * as Panel from '@radix-ui/react-dialog';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronLeft, ChevronRight, ExternalLink, X } from 'lucide-react';
import { Link } from 'react-router-dom';
import type { PostDetail } from '@isekai/shared/api';
import { MAX_TAGS } from '@isekai/shared/automation-text';
import { useAddImages } from '@/components/add/add-images';
import { ListSkeleton } from '@/components/shared/ListSkeleton';
import { MoreMenu, type MenuItem } from '@/components/shared/MoreMenu';
import { StateText } from '@/components/shared/StateText';
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { SheetOverlay } from '@/components/ui/sheet';
import { useCounts } from '@/hooks/useCounts';
import { usePostActions } from '@/hooks/usePostActions';
import { usePostFromUrl } from '@/hooks/usePostFromUrl';
import { posts } from '@/lib/api/posts';
import { postKeys } from '@/lib/query-keys';
import { ApiError } from '@/lib/request';
import { formatServerDate } from '@/lib/timezone';
import { cn } from '@/lib/utils';
import { useAccount } from '@/stores/session';
import { ActionNotes } from './ActionNotes';
import { MayBeLive } from './MayBeLiveDialog';
import { PostFields, PostText } from './PostFields';
import { PostImages } from './PostImages';
import { PostMissing } from './PostMissing';
import { PostWindows, type PostWindow } from './PostWindows';
import { ReconnectButton } from './ReconnectButton';
import { usePostForm } from './usePostForm';

const PAUSED = 'Posting is paused. Resume it to publish.';
const isUnderWay = ({ state }: PostDetail) =>
  state === 'scheduled' || state === 'sending' || state === 'waiting_helper';

/** The keys belong to the text, or to what has keys of its own. */
const TYPING =
  'input:not([type=checkbox]), textarea, select, video, [contenteditable=true], [role=radiogroup], [role=combobox]';

const isMissing = (error: unknown) => error instanceof ApiError && error.status === 404;

interface FormHandle {
  /** False if it was not saved */
  save(): Promise<boolean>;
}
/** What was about to happen when the text was not saved yet */
interface Leaving {
  go(): void;
  /** Puts the address back, which takes a moment */
  stay?(): void;
  isStaying?: boolean;
}

/** The one place for a post. Opens over any page that has ?post= in its address. */
export function PostPanel() {
  const { postId, previousId, nextId, openPost, closePost } = usePostFromUrl();
  const [shownId, setShownId] = useState(postId);
  const [isDirty, setDirty] = useState(false);
  const [leaving, setLeaving] = useState<Leaving | null>(null);
  const form = useRef<FormHandle>(null);
  const content = useRef<HTMLDivElement>(null);
  const opener = useRef<Element | null>(null);
  const lastId = useRef(postId);
  useEffect(() => {
    if (shownId) lastId.current = shownId;
  }, [shownId]);

  // Back, or a link, changes the address without asking. Then the text stays until it is settled.
  if (postId !== shownId && !isDirty) {
    if (!shownId) opener.current = document.activeElement;
    setShownId(postId);
  } else if (postId !== shownId && !leaving) {
    setLeaving({ go: () => setShownId(postId), stay: () => openPost(shownId!) });
  } else if (postId === shownId && leaving?.isStaying) {
    setLeaving(null);
  }
  const stay = () => {
    leaving?.stay?.();
    // Else the address, which is still the other one, would ask again
    setLeaving(leaving?.stay ? { ...leaving, isStaying: true } : null);
  };
  const leave = (go: () => void) => (isDirty ? setLeaving({ go }) : go());

  useEffect(() => {
    if (!isDirty) return;
    const ask = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener('beforeunload', ask);
    return () => window.removeEventListener('beforeunload', ask);
  }, [isDirty]);

  const { data, error, refetch } = useQuery({
    queryKey: postKeys.detail(shownId ?? ''),
    queryFn: () => posts.get(shownId!),
    enabled: shownId !== null,
    staleTime: 0,
  });
  // So that the arrows do not wait
  const client = useQueryClient();
  useEffect(() => {
    if (!shownId) return;
    for (const id of [nextId, previousId]) {
      if (!id) continue;
      void client.prefetchQuery({
        queryKey: postKeys.detail(id),
        queryFn: () => posts.get(id),
        staleTime: 30_000,
      });
    }
  }, [client, shownId, nextId, previousId]);

  // Until it is out, its state changes without anybody doing something
  const { dataUpdatedAt } = useCounts();
  const canChange = data !== undefined && isUnderWay(data);
  useEffect(() => {
    if (canChange) void refetch();
  }, [canChange, dataUpdatedAt, refetch]);

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const target = event.target as Element;
    // Not for the windows that the panel opens
    if (!event.currentTarget.contains(target) || target.closest(TYPING)) return;
    if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey || event.repeat) return;
    const id = { ArrowLeft: previousId, ArrowRight: nextId }[event.key];
    if (!id) return;
    event.preventDefault();
    leave(() => openPost(id));
  };

  const arrow = (label: string, id: string | null, icon: ReactNode) => (
    <Button
      variant="ghost"
      size="icon"
      aria-label={label}
      disabled={!id}
      onClick={() => id && leave(() => openPost(id))}
      className="h-11 w-11 lg:h-9 lg:w-9"
    >
      {icon}
    </Button>
  );

  return (
    <Panel.Root open={shownId !== null} onOpenChange={(open) => !open && leave(closePost)}>
      <Panel.Portal>
        <SheetOverlay />
        <Panel.Content
          ref={content}
          tabIndex={-1}
          aria-describedby={undefined}
          onKeyDown={onKeyDown}
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            content.current?.focus();
          }}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            // The row of the last post, which is another one after the arrows
            const row = document.querySelector<HTMLElement>(
              `[data-post="${lastId.current}"] button`
            );
            (row ?? (opener.current as HTMLElement | null))?.focus?.();
            row?.scrollIntoView({ block: 'nearest' });
          }}
          onInteractOutside={(event) => {
            // Undo in a message is not a click beside the panel
            if ((event.target as Element | null)?.closest('[role=region]')) event.preventDefault();
          }}
          className="fixed inset-y-0 right-0 z-50 flex w-full flex-col border-l bg-card outline-none duration-200 data-[state=closed]:animate-out data-[state=open]:animate-in data-[state=closed]:slide-out-to-right data-[state=open]:slide-in-from-right motion-reduce:animate-none lg:w-[560px]"
        >
          <header className="flex items-center gap-1 border-b py-1.5 pl-4 pr-2">
            <Panel.Title className="mr-auto min-w-0 truncate text-base font-semibold">
              {data?.title ?? 'Post'}
            </Panel.Title>
            {(previousId || nextId) && (
              <>
                {arrow('Previous post', previousId, <ChevronLeft />)}
                {arrow('Next post', nextId, <ChevronRight />)}
              </>
            )}
            <Panel.Close asChild>
              <Button
                variant="ghost"
                size="icon"
                aria-label="Close"
                className="h-11 w-11 lg:h-9 lg:w-9"
              >
                <X />
              </Button>
            </Panel.Close>
          </header>
          {data && data.id === shownId && !isMissing(error) ? (
            <PostForm key={data.id} post={data} ref={form} onDirty={setDirty} onGone={closePost} />
          ) : (
            <div className="p-4">
              {error && shownId ? (
                <PostMissing id={shownId} error={error} onRetry={refetch} />
              ) : (
                <ListSkeleton kind="rows" count={4} />
              )}
            </div>
          )}
        </Panel.Content>
      </Panel.Portal>

      <AlertDialog
        open={leaving !== null && !leaving.isStaying}
        onOpenChange={(open) => !open && stay()}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Save your changes?</AlertDialogTitle>
            <AlertDialogDescription>
              You changed {data?.title ?? 'this post'} and did not save it.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter className="gap-2 sm:space-x-0">
            <Button variant="ghost" onClick={stay}>
              Keep editing
            </Button>
            <Button
              variant="outline"
              onClick={() => {
                setDirty(false);
                setLeaving(null);
                leaving?.go();
              }}
            >
              Do not save
            </Button>
            <Button
              onClick={() =>
                void form.current?.save().then((isSaved) => {
                  if (!isSaved) return stay();
                  setLeaving(null);
                  setDirty(false);
                  leaving?.go();
                })
              }
            >
              Save
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Panel.Root>
  );
}

interface PostFormProps {
  post: PostDetail;
  onDirty(isDirty: boolean): void;
  onGone(): void;
}

const PostForm = forwardRef<FormHandle, PostFormProps>(function PostForm(
  { post, onDirty, onGone },
  ref
) {
  const account = useAccount();
  const { data: counts } = useCounts();
  const actions = usePostActions();
  const form = usePostForm(post);
  const addImages = useAddImages((state) => state.open);
  const [open, setOpen] = useState<PostWindow | null>(null);
  const { isChanged, isSaving, save } = form;

  useImperativeHandle(ref, () => ({ save: async () => (await save()) !== null }));
  useEffect(() => onDirty(isChanged), [isChanged, onDirty]);
  useEffect(() => () => onDirty(false), [onDirty]);

  const isBusy = isSaving || actions.isBusy;
  const isPaused = Boolean(counts?.paused);
  const { state, problem } = post;
  const hasFile = post.fileList.length > 0;
  const hasTooManyTags = form.shown.tags.length > MAX_TAGS;
  const needsReconnect = problem?.fix === 'reconnect' && account.needsReconnect;

  /** The text is saved first, so that what goes out is what is on the screen. */
  const withSaved = (work: (saved: PostDetail) => unknown) => async () => {
    const saved = await save();
    if (saved) await work(saved);
  };
  const ask = (kind: PostWindow['kind']) =>
    withSaved((saved) => setOpen({ kind, ids: [saved.id], posts: [saved] }));

  interface Step {
    label: string;
    run(): unknown;
    off?: boolean;
  }
  const schedule: Step = {
    label: 'Schedule',
    run: ask('schedule'),
    off: !hasFile || hasTooManyTags,
  };
  const publish: Step = {
    label: `Publish to ${account.username} now`,
    run: ask('publish'),
    off: !hasFile || isPaused || hasTooManyTags,
  };
  const reject: Step = {
    label: 'Reject',
    run: withSaved(() => actions.reject([post.id])),
  };
  const steps: Step[] =
    state === 'review'
      ? [{ label: 'Approve', run: withSaved(() => actions.keep([post.id])) }, reject]
      : state === 'ready'
        ? [schedule, publish]
        : state === 'scheduled'
          ? [{ label: 'Change time', run: ask('change') }, publish]
          : state === 'trash'
            ? [{ label: 'Restore', run: () => actions.restore([post.id]) }]
            : state === 'failed' && problem?.fix !== 'answer'
              ? [
                  ...(needsReconnect
                    ? []
                    : [
                        {
                          label: isChanged ? 'Save and retry' : 'Retry',
                          run: withSaved((saved) => actions.retry([saved])),
                          off: !hasFile || isPaused || hasTooManyTags,
                        },
                      ]),
                  { ...schedule, label: 'Schedule' },
                ]
              : [];
  const more: MenuItem[] = [
    ...(state === 'ready' ? [{ label: 'Reject', onClick: () => void reject.run() }] : []),
    ...(state === 'scheduled'
      ? [
          {
            label: 'Unschedule',
            onClick: () => void withSaved(() => actions.unschedule([post.id]))(),
          },
        ]
      : []),
    ...(state === 'failed' && problem?.fix !== 'answer'
      ? [
          {
            label: 'Back to Ready',
            onClick: () => void withSaved(() => actions.toReady([post.id]))(),
          },
        ]
      : []),
    ...(state === 'published' && !post.inSales
      ? [{ label: 'Put up for sale', onClick: () => void ask('sell')() }]
      : []),
    ...(state === 'failed' || state === 'trash'
      ? [
          {
            label: 'Delete for good',
            danger: true,
            // Not saved first: what is deleted needs no text
            onClick: () => setOpen({ kind: 'delete', ids: [post.id], posts: [post] }),
          },
        ]
      : []),
  ];
  const canPublish = ['ready', 'scheduled', 'failed'].includes(state) && problem?.fix !== 'answer';
  const whyOff = !canPublish
    ? null
    : !hasFile
      ? 'It has no image, so it cannot go out.'
      : hasTooManyTags
        ? `It has more than ${MAX_TAGS} tags, so DeviantArt would refuse it.`
        : isPaused
          ? PAUSED
          : null;
  const hasFooter =
    steps.length + more.length > 0 || isChanged || post.url !== null || needsReconnect;

  return (
    <>
      <div className="flex-1 space-y-5 overflow-y-auto overscroll-contain p-4">
        <PostImages post={post} />
        <p className="text-sm font-medium [overflow-wrap:anywhere]">
          <StateText post={post} />
        </p>
        <ActionNotes actions={actions} />
        {state === 'waiting_helper' && (
          <p className="text-sm text-muted-foreground">
            It goes out from your own browser.{' '}
            <Link
              to="/settings/connections"
              className="text-foreground underline underline-offset-4"
            >
              See the browser helper
            </Link>
          </p>
        )}
        {problem?.field === 'file' && (
          <p className="text-sm">
            A file cannot be changed here. Add the image again in another format or size, then
            delete this post.{' '}
            <Button variant="link" className="h-auto p-0" onClick={() => addImages()}>
              Add images
            </Button>
          </p>
        )}

        {problem?.fix === 'answer' ? (
          <MayBeLive post={post} />
        ) : post.canEdit ? (
          <PostFields post={post} form={form} />
        ) : (
          <>
            <p className="text-sm text-muted-foreground">{post.cannotEditReason}</p>
            <PostText post={post} />
          </>
        )}
        <Dates post={post} />
      </div>

      {hasFooter && (
        <footer
          data-bottom-bar="panel"
          className="space-y-2 border-t p-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))]"
        >
          {form.conflict && (
            <div role="alert" className="flex flex-wrap items-center gap-2 text-sm">
              <span className="w-full sm:mr-auto sm:w-auto">
                It was changed elsewhere meanwhile.
              </span>
              <Button variant="outline" size="sm" onClick={form.reset}>
                Load it
              </Button>
              <Button variant="outline" size="sm" onClick={() => void save(true)}>
                Save mine
              </Button>
            </div>
          )}
          {form.error && (
            <p role="alert" className="text-sm text-danger">
              Not saved. {form.error}
            </p>
          )}
          {whyOff && <p className="text-sm text-muted-foreground">{whyOff}</p>}
          {/* Nothing else works before that is answered */}
          <div className={cn('flex flex-wrap items-center gap-2', form.conflict && 'hidden')}>
            {needsReconnect && <ReconnectButton />}
            {state === 'published' && post.url && (
              <Button asChild>
                <a href={post.url} target="_blank" rel="noopener noreferrer">
                  <ExternalLink />
                  View on DeviantArt
                </a>
              </Button>
            )}
            {steps.map(({ label, run, off }, index) => (
              <Button
                key={label}
                variant={index === 0 && !needsReconnect ? 'default' : 'outline'}
                disabled={isBusy || off || (isChanged && form.titleError !== null)}
                onClick={() => void run()}
              >
                {label}
              </Button>
            ))}
            {isChanged && (
              <>
                <Button
                  variant="outline"
                  disabled={isBusy || form.titleError !== null}
                  onClick={() => void save()}
                >
                  {isSaving ? 'Saving' : 'Save'}
                </Button>
                <Button variant="ghost" disabled={isBusy} onClick={form.reset}>
                  Cancel
                </Button>
              </>
            )}
            {steps.length === 0 && more.length === 1 ? (
              // A menu with one entry is only one more click
              <Button variant="outline" onClick={more[0].onClick}>
                {more[0].label}
              </Button>
            ) : (
              <span className="ml-auto">
                <MoreMenu items={more} label={`More for ${post.title}`} />
              </span>
            )}
          </div>
        </footer>
      )}
      <PostWindows
        open={open}
        actions={actions}
        onDone={(result, kind) => {
          if (kind === 'delete' && result.posts.length > 0) onGone();
        }}
        onClose={() => setOpen(null)}
      />
    </>
  );
});

/** "Added Sun 20 Dec · Approved Mon 21 Dec · Tried 3 times" */
function Dates({ post }: { post: PostDetail }) {
  const parts = [
    `Added ${formatServerDate(post.addedAt)}`,
    post.keptAt && `Approved ${formatServerDate(post.keptAt)}`,
    post.state !== 'published' &&
      post.tries > 0 &&
      (post.tries === 1 ? 'Tried once' : `Tried ${post.tries} times`),
    post.inSales && 'In Sales',
  ];
  return <p className="text-sm text-muted-foreground">{parts.filter(Boolean).join(' · ')}</p>;
}
