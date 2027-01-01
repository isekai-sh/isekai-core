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
import type { Connections, HelperState } from '@isekai/shared/api';
import { Link } from 'react-router-dom';
import { PostPicture } from '@/components/shared/PostPicture';
import { TimeText } from '@/components/shared/TimeText';
import { Button } from '@/components/ui/button';
import { useAccount } from '@/stores/session';
import { CopyField } from '../CopyField';
import { Section } from '../Section';
import { serverAddress } from './address';
import { NewKeyDialog } from './UploadKeys';

const ExternalLink = ({ href, children }: { href: string; children: string }) => (
  <a href={href} target="_blank" rel="noreferrer" className="underline">
    {children}
  </a>
);

/** Images from ComfyUI: what to enter there, and the proof that it arrived. */
export function ComfySection({ connections }: { connections: Connections }) {
  const [isCreating, setCreating] = useState(false);
  const { lastImage } = connections;
  // What was there when the page opened, so that a new arrival is recognised
  const before = useRef(lastImage?.post.id ?? null);
  const [received, setReceived] = useState(false);
  useEffect(() => {
    if (lastImage && lastImage.post.id !== before.current) setReceived(true);
  }, [lastImage]);

  return (
    <Section
      title="Send images from ComfyUI"
      text="What you generate appears in Review by itself."
      action={
        <Button variant="outline" className="min-h-11 lg:min-h-9" onClick={() => setCreating(true)}>
          Create a key for ComfyUI
        </Button>
      }
    >
      <ol className="list-decimal space-y-1 pl-5 text-sm">
        <li>
          In ComfyUI, install{' '}
          <ExternalLink href="https://github.com/isekai-sh/isekai-comfy-node">
            Isekai Comfy Node
          </ExternalLink>{' '}
          and add the node "Isekai Upload" after your image.
        </li>
        <li>
          Enter the address below as <code className="font-mono">api_url</code> and your upload key
          as <code className="font-mono">api_key</code>.
        </li>
        <li>Run it once. The image shows up here.</li>
      </ol>
      <CopyField label="Address" value={serverAddress(connections)} copyLabel="Copy address" />
      <div role="status" className="flex flex-wrap items-center gap-3 rounded-md border p-3">
        {lastImage ? (
          <>
            <PostPicture post={lastImage.post} className="h-14 w-14 shrink-0 rounded" />
            <p className="min-w-0 flex-1 basis-40 text-sm">
              <span className="font-medium">{received ? 'Received' : 'Last image received'}</span>
              {': '}
              <Link to={`/post/${lastImage.post.id}`} className="break-words underline">
                {lastImage.post.title}
              </Link>
              <span className="block text-muted-foreground">
                <TimeText at={lastImage.at} />
              </span>
            </p>
          </>
        ) : (
          <p className="text-sm text-muted-foreground">Waiting for the first image...</p>
        )}
      </div>
      {isCreating && <NewKeyDialog name="ComfyUI" onClose={() => setCreating(false)} />}
    </Section>
  );
}

function helperText({ state, lastSeenAt }: HelperState) {
  if (state === 'never' || !lastSeenAt) return <>Never connected</>;
  if (state === 'connected') {
    return (
      <>
        Connected. Last asked for work <TimeText at={lastSeenAt} />
      </>
    );
  }
  return (
    <>
      Not connected. Last seen <TimeText at={lastSeenAt} />
    </>
  );
}

/** The browser extension that does on DeviantArt what its API cannot. */
export function HelperSection({ connections }: { connections: Connections }) {
  const { username } = useAccount();
  const [isCreating, setCreating] = useState(false);
  const { helper } = connections;
  const isConnected = helper.state === 'connected';

  return (
    <Section
      title="Browser helper"
      text={`Needed for sales and for posts to subscribers. It works for ${username}, signed in to DeviantArt in the same browser.`}
      action={
        <Button variant="outline" className="min-h-11 lg:min-h-9" onClick={() => setCreating(true)}>
          Create a key for the helper
        </Button>
      }
    >
      <p className="flex items-center gap-2 text-sm font-medium">
        <span
          aria-hidden="true"
          className={`h-2.5 w-2.5 shrink-0 rounded-full ${isConnected ? 'bg-primary' : 'bg-amber-400'}`}
        />
        <span>{helperText(helper)}</span>
      </p>
      <details className="text-sm" open={helper.state === 'never'}>
        <summary className="cursor-pointer py-2 font-medium">How to install it</summary>
        <div className="space-y-3 pt-1">
          <ol className="list-decimal space-y-1 pl-5">
            <li>
              Download the latest release of the{' '}
              <ExternalLink href="https://github.com/isekai-sh/isekai-chrome-extension/releases/latest">
                Isekai Chrome Extension
              </ExternalLink>{' '}
              and unpack it into a folder you keep.
            </li>
            <li>
              Open <code className="font-mono">chrome://extensions</code>, switch on Developer mode,
              choose "Load unpacked" and select that folder.
            </li>
            <li>In its settings, enter the address below and an upload key, then press Start.</li>
          </ol>
          <CopyField label="API URL" value={serverAddress(connections)} copyLabel="Copy address" />
        </div>
      </details>
      {isCreating && <NewKeyDialog name="Browser helper" onClose={() => setCreating(false)} />}
    </Section>
  );
}
