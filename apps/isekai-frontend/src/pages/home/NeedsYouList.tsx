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

import { Fragment, useState, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { AlertCircle, CircleHelp, Inbox, type LucideIcon } from 'lucide-react';
import { Link } from 'react-router-dom';
import {
  MAX_IDS_IN_QUERY,
  type AgentRequestRow,
  type NeedsYou,
  type PostDetail,
  type PostRow,
} from '@isekai/shared/api';
import { MayBeLiveDialog } from '@/components/post/MayBeLiveDialog';
import { ConfirmPublic } from '@/components/shared/ConfirmPublic';
import { notify } from '@/components/shared/notify';
import { PostPicture } from '@/components/shared/PostPicture';
import { RefusedList } from '@/components/shared/RefusedList';
import { TimeText } from '@/components/shared/TimeText';
import { Button } from '@/components/ui/button';
import { usePostActions } from '@/hooks/usePostActions';
import { usePostFromUrl } from '@/hooks/usePostFromUrl';
import { usePublishBlock } from '@/hooks/usePublishBlock';
import { agentRequests } from '@/lib/api/agents';
import { posts } from '@/lib/api/posts';
import { refreshPosts } from '@/lib/query-keys';
import { errorText } from '@/lib/request';
import { cn } from '@/lib/utils';
import { useAccount } from '@/stores/session';
import { FixButton } from '@/pages/posts/coming/RunRow';

/** Of each kind. The rest is on its own page. */
const MAX_OF_A_KIND = 3;
const REST: Partial<Record<NeedsYou['type'], string>> = {
  may_be_live: '/posts/failed',
  failed: '/posts/failed',
  request: '/requests',
  automation: '/automations',
  generator_paused: '/generate',
  comfy_silent: '/generate',
};

/** Only the first button of the page is filled. */
type Emphasis = 'default' | 'outline';

const keyOf = (item: NeedsYou): string => {
  switch (item.type) {
    case 'may_be_live':
      return item.post.id;
    case 'request':
      return item.request.id;
    case 'failed':
      return item.group;
    case 'automation':
    case 'generator_paused':
    case 'comfy_silent':
      return item.id;
    default:
      return item.type;
  }
};

export function NeedsYouList({ items }: { items: NeedsYou[] }) {
  const kinds = new Map<NeedsYou['type'], NeedsYou[]>();
  for (const item of items) kinds.set(item.type, [...(kinds.get(item.type) ?? []), item]);

  let isFirst = true;
  return (
    <div className="divide-y rounded-lg border bg-card">
      {[...kinds].map(([type, ofKind]) => (
        <Fragment key={type}>
          {ofKind.slice(0, MAX_OF_A_KIND).map((item) => {
            const emphasis: Emphasis = isFirst ? 'default' : 'outline';
            isFirst = false;
            return <Need key={keyOf(item)} item={item} emphasis={emphasis} />;
          })}
          {ofKind.length > MAX_OF_A_KIND && REST[type] && (
            <Link
              to={REST[type]}
              className="flex min-h-11 items-center px-4 text-muted-foreground hover:text-foreground sm:pl-12"
            >
              and {ofKind.length - MAX_OF_A_KIND} more
            </Link>
          )}
        </Fragment>
      ))}
    </div>
  );
}

function Need({ item, emphasis }: { item: NeedsYou; emphasis: Emphasis }) {
  switch (item.type) {
    case 'may_be_live':
      return <MayBeLive post={item.post} emphasis={emphasis} />;
    case 'request':
      return <PublishRequest request={item.request} emphasis={emphasis} />;
    case 'failed':
      return <FailedGroup group={item} emphasis={emphasis} />;
    case 'automation':
      return (
        <NeedRow
          title={item.name}
          text={item.block.text}
          actions={<FixButton block={item.block} automationId={item.id} variant={emphasis} />}
        />
      );
    case 'sales_failed':
      return (
        <NeedRow
          title={item.count === 1 ? '1 sale was not listed' : `${item.count} sales were not listed`}
          text="The price is not set on DeviantArt."
          actions={<LinkButton to="/sales" label="See" variant={emphasis} />}
        />
      );
    case 'generator_paused':
      return (
        <NeedRow
          title={`${item.name} makes no images`}
          text={`Paused: ${item.reason}`}
          actions={<LinkButton to="/generate" label="See" variant={emphasis} />}
        />
      );
    case 'comfy_silent':
      return (
        <NeedRow
          title={`${item.name} does not answer`}
          text={
            <>
              ComfyUI server, not reached since <TimeText at={item.since} isInText />
            </>
          }
          actions={<LinkButton to="/generate" label="See" variant={emphasis} />}
        />
      );
    case 'review':
      return (
        <NeedRow
          icon={Inbox}
          tone="none"
          title={
            item.count === 1
              ? '1 image to review'
              : `${item.count.toLocaleString('en-US')} images to review`
          }
          actions={<LinkButton to="/review" label="Start" variant={emphasis} />}
        />
      );
    case 'reconnect':
      // The banner on every page asks for it
      return null;
  }
}

function LinkButton({ to, label, variant }: { to: string; label: string; variant: Emphasis }) {
  return (
    <Button size="sm" variant={variant} asChild>
      <Link to={to}>{label}</Link>
    </Button>
  );
}

/** What is wrong, and the button for it. On a narrow screen the buttons are below, full width. */
function NeedRow({
  icon: Icon = AlertCircle,
  tone = 'danger',
  title,
  text,
  pictures = [],
  actions,
}: {
  icon?: LucideIcon;
  tone?: 'danger' | 'question' | 'none';
  title: ReactNode;
  text?: ReactNode;
  pictures?: PostRow[];
  actions: ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-center gap-3 px-4 py-3 sm:flex-nowrap">
      <div className="flex min-w-0 flex-1 gap-3">
        <Icon
          aria-hidden="true"
          className={cn(
            'mt-0.5 h-5 w-5 shrink-0',
            tone === 'danger'
              ? 'text-danger'
              : tone === 'question'
                ? 'text-info'
                : 'text-muted-foreground'
          )}
        />
        <div className="min-w-0 self-center [overflow-wrap:anywhere]">
          <p className="font-medium">{title}</p>
          {text && <p className="text-second text-muted-foreground">{text}</p>}
        </div>
      </div>
      {pictures.length > 0 && (
        <div className="flex gap-1">
          {pictures.slice(0, 4).map((post, index) => (
            <PostPicture
              key={post.id}
              post={post}
              className={cn('h-10 w-10 rounded text-xs', index > 1 && 'hidden sm:flex')}
            />
          ))}
        </div>
      )}
      <div className="flex w-full gap-2 sm:w-auto [&>*]:flex-1 sm:[&>*]:flex-none">{actions}</div>
    </div>
  );
}

function MayBeLive({ post, emphasis }: { post: PostRow; emphasis: Emphasis }) {
  const [detail, setDetail] = useState<PostDetail | null>(null);
  const [isBusy, setBusy] = useState(false);
  const check = async () => {
    setBusy(true);
    try {
      setDetail(await posts.get(post.id));
    } catch (error) {
      notify(errorText(error), { tone: 'error' });
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <NeedRow
        icon={CircleHelp}
        tone="question"
        title={`${post.title} may already be live`}
        text="DeviantArt never answered. Look before it is sent again."
        pictures={[post]}
        actions={
          <Button size="sm" variant={emphasis} disabled={isBusy} onClick={() => void check()}>
            Check
          </Button>
        }
      />
      {detail && <MayBeLiveDialog post={detail} onClose={() => setDetail(null)} />}
    </>
  );
}

const FIX_LABEL = {
  title: 'Fix title',
  tags: 'Fix tags',
  description: 'Fix description',
  file: 'Fix file',
};

function FailedGroup({
  group,
  emphasis,
}: {
  group: Extract<NeedsYou, { type: 'failed' }>;
  emphasis: Emphasis;
}) {
  const { ids, sample, text, fix, field } = group;
  const { openPost } = usePostFromUrl();
  const actions = usePostActions();
  const block = usePublishBlock();
  const isOne = ids.length === 1;
  const canRetry = fix === 'retry';

  const retry = async () => {
    try {
      // The group has only some of its posts
      const rows: PostRow[] = [];
      for (let start = 0; start < ids.length; start += MAX_IDS_IN_QUERY) {
        rows.push(...(await posts.byIds(ids.slice(start, start + MAX_IDS_IN_QUERY))).items);
      }
      await actions.retry(rows.filter(({ state }) => state === 'failed'));
    } catch (error) {
      notify(errorText(error), { tone: 'error' });
    }
  };

  return (
    <div>
      <NeedRow
        title={isOne && sample[0] ? `${sample[0].title} failed` : `${ids.length} posts failed`}
        text={
          <>
            {text}
            {canRetry && block && `. ${block}`}
          </>
        }
        pictures={sample}
        actions={
          <>
            {canRetry && (
              <Button
                size="sm"
                variant={emphasis}
                disabled={actions.isBusy || block !== undefined}
                onClick={() => void retry()}
              >
                {isOne ? 'Retry' : 'Retry all'}
              </Button>
            )}
            {fix === 'edit' && isOne && (
              <Button size="sm" variant={emphasis} onClick={() => openPost(ids[0])}>
                {field ? FIX_LABEL[field] : 'Fix it'}
              </Button>
            )}
            {!(fix === 'edit' && isOne) && (
              <LinkButton
                to="/posts/failed"
                label="See"
                variant={canRetry ? 'outline' : emphasis}
              />
            )}
          </>
        }
      />
      {actions.refused.length > 0 && (
        <div className="px-4">
          <RefusedList refused={actions.refused} onClose={actions.clearRefused} />
        </div>
      )}
    </div>
  );
}

function PublishRequest({ request, emphasis }: { request: AgentRequestRow; emphasis: Emphasis }) {
  const account = useAccount();
  const queryClient = useQueryClient();
  const block = usePublishBlock();
  const [isAsking, setAsking] = useState(false);
  const [isBusy, setBusy] = useState(false);
  const { agentName, posts: wanted, expiresAt, text } = request;
  const number = wanted.length === 1 ? '1 post' : `${wanted.length} posts`;

  const approve = async () => {
    await agentRequests.approve(request.id);
    notify(`${number} of ${agentName} ${wanted.length === 1 ? 'goes' : 'go'} out now`, {
      link: { to: '/posts/coming', label: 'Show' },
    });
    await refreshPosts(queryClient);
  };
  const refuse = async () => {
    setBusy(true);
    try {
      await agentRequests.refuse(request.id);
      notify(`Refused. Nothing of ${agentName} was published.`);
    } catch (error) {
      notify(errorText(error), { tone: 'error' });
    } finally {
      setBusy(false);
      await refreshPosts(queryClient);
    }
  };

  return (
    <>
      <NeedRow
        icon={CircleHelp}
        tone="question"
        title={`${agentName} wants to publish ${number} now`}
        text={
          block ?? (
            <>
              {text ? `${text} ` : ''}Answer before <TimeText at={expiresAt} isInText />
            </>
          )
        }
        pictures={wanted}
        actions={
          <>
            <Button
              size="sm"
              variant={emphasis}
              disabled={isBusy || block !== undefined}
              onClick={() => setAsking(true)}
            >
              Publish to {account.username}
            </Button>
            <Button size="sm" variant="outline" disabled={isBusy} onClick={() => void refuse()}>
              Refuse
            </Button>
          </>
        }
      />
      <ConfirmPublic
        open={isAsking}
        title={`Publish ${number} of ${agentName} now?`}
        account={account}
        posts={wanted}
        confirmLabel={`Publish to ${account.username}`}
        onConfirm={approve}
        onClose={() => setAsking(false)}
      />
    </>
  );
}
