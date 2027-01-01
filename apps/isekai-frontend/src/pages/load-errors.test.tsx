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

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactElement } from 'react';
import userEvent from '@testing-library/user-event';
import { Route, Routes } from 'react-router-dom';
import { render, screen, waitFor } from '@/test-helpers/test-utils';
import { CurationWorkspace } from '@/components/CurationWorkspace';
import { GallerySelector } from '@/components/GallerySelector';
import { DescriptionTemplateSelector, TagTemplateSelector } from '@/components/TemplateSelector';
import { useAuthStore } from '@/stores/auth';
import { ApiKeys } from './ApiKeys';
import { AutomationDetail } from './AutomationDetail';
import { AutomationList } from './AutomationList';
import { Draft } from './Draft';
import { EditDeviation } from './EditDeviation';
import { ExclusivesQueue } from './ExclusivesQueue';
import { Galleries } from './Galleries';
import { GalleryDetail } from './GalleryDetail';
import { Generation } from './Generation';
import { Published } from './Published';
import { Review } from './Review';
import { Scheduled } from './Scheduled';
import { Settings } from './Settings';
import { SubscriptionQueue } from './SubscriptionQueue';
import { Templates } from './Templates';

// The server fails every request at first, and answers with empty lists later

const EMPTY = {
  deviations: [],
  galleries: [],
  results: [],
  templates: [],
  presets: [],
  apiKeys: [],
  automations: [],
  items: [],
  connections: [],
  recipes: [],
  runs: [],
  users: [],
  accounts: [],
  total: 0,
  hasMore: false,
  nextOffset: 0,
};
let isDown: boolean;
let notFound: boolean;
const answer = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', 'Retry-After': '10' },
  });
const fetchMock = vi.fn(async (_url: string) => {
  if (isDown) return answer(503, { message: 'The server is down' });
  return notFound ? answer(404, { error: 'Not found' }) : answer(200, EMPTY);
});

beforeEach(() => {
  isDown = true;
  notFound = false;
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

const at = (path: string, pattern: string, element: ReactElement) => {
  window.history.replaceState(null, '', path);
  return render(
    <Routes>
      <Route path={pattern} element={element} />
    </Routes>
  );
};
const noop = () => {};

describe('a list that cannot be loaded (H11)', () => {
  it.each<[string, ReactElement, string, RegExp, string?]>([
    ['Draft', <Draft />, 'Drafts could not be loaded', /No drafts yet/],
    ['Scheduled', <Scheduled />, 'Scheduled deviations could not be loaded', /No scheduled/],
    ['Published', <Published />, 'Published deviations could not be loaded', /No published/],
    ['Review', <Review />, 'Review could not be loaded', /No deviations to review/],
    ['Exclusives', <ExclusivesQueue />, 'The queue could not be loaded', /No items in queue/],
    [
      'Subscriptions',
      <SubscriptionQueue />,
      'Subscription jobs could not be loaded',
      /No subscription jobs yet/,
    ],
    ['API keys', <ApiKeys />, 'API keys could not be loaded', /No API keys yet/],
    ['Tags', <Templates />, 'Templates could not be loaded', /No tag templates/, '?tab=tags'],
    [
      'Descriptions',
      <Templates />,
      'Templates could not be loaded',
      /No description templates/,
      '?tab=descriptions',
    ],
    [
      'Prices',
      <Templates />,
      'Price presets could not be loaded',
      /No price presets/,
      '?tab=prices',
    ],
    ['Automations', <AutomationList />, 'Automations could not be loaded', /No workflows yet/],
    ['Generation', <Generation />, 'Generation could not be loaded', /Connect ComfyUI first/],
    ['Galleries', <Galleries />, 'Galleries could not be loaded', /No galleries yet/],
    [
      'Curation',
      <CurationWorkspace onExit={noop} />,
      'Drafts could not be loaded',
      /No drafts in this curation queue/,
    ],
  ])('%s shows the reason and Retry, not an empty list', async (_, page, title, empty, query) => {
    at(`/${query ?? ''}`, '/', page);

    expect(await screen.findByText(title)).toBeInTheDocument();
    expect(screen.getByText('The server is down')).toBeInTheDocument();
    expect(screen.queryByText(empty)).not.toBeInTheDocument();

    isDown = false;
    await userEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText(empty)).toBeInTheDocument();
    expect(screen.queryByText(title)).not.toBeInTheDocument();
  });

  it.each<[string, ReactElement, RegExp, RegExp]>([
    [
      'folders',
      <GallerySelector selectedGalleryIds={[]} onSelect={noop} />,
      /Select Folders/,
      /No gallery folders available/,
    ],
    ['tags', <TagTemplateSelector onSelect={noop} />, /Templates/, /No templates yet/],
    [
      'descriptions',
      <DescriptionTemplateSelector onSelect={noop} />,
      /Templates/,
      /No templates yet/,
    ],
  ])('the picker for %s does too', async (_, picker, trigger, empty) => {
    render(picker);
    await userEvent.click(screen.getByRole('button', { name: trigger }));

    expect(await screen.findByText('The server is down')).toBeInTheDocument();
    expect(screen.queryByText(empty)).not.toBeInTheDocument();

    isDown = false;
    await userEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText(empty)).toBeInTheDocument();
  });
});

describe('one item that cannot be loaded (H11)', () => {
  it.each<[string, string, ReactElement, string, RegExp]>([
    [
      'workflow',
      '/automation/:id',
      <AutomationDetail />,
      'This workflow could not be loaded',
      /Workflow Not Found/,
    ],
    [
      'deviation',
      '/deviations/:id',
      <EditDeviation />,
      'This deviation could not be loaded',
      /Deviation not found/,
    ],
  ])('a %s is missing only when the server says so', async (_, route, page, title, missing) => {
    at(route.replace(':id', '1'), route, page);

    expect(await screen.findByText(title)).toBeInTheDocument();
    expect(screen.queryByText(missing)).not.toBeInTheDocument();

    isDown = false;
    notFound = true;
    await userEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText(missing)).toBeInTheDocument();
  });

  it('a gallery is missing only when the folders are known', async () => {
    at('/galleries/1', '/galleries/:id', <GalleryDetail />);
    expect(await screen.findByText('This gallery could not be loaded')).toBeInTheDocument();

    isDown = false;
    await userEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText('Gallery not found')).toBeInTheDocument();
  });
});

describe('Settings of the instance (FL11)', () => {
  beforeEach(() => useAuthStore.setState({ isAdmin: true, isAuthenticated: true }));

  it('does not show Team Invites as off when they could not be loaded', async () => {
    at('/?tab=instance', '/', <Settings />);

    expect(await screen.findByText('This setting could not be loaded')).toBeInTheDocument();
    expect(screen.queryByRole('switch')).not.toBeInTheDocument();
    expect(screen.getByText('Account health could not be loaded')).toBeInTheDocument();
    expect(screen.getByText('Instance information could not be loaded')).toBeInTheDocument();
  });

  it('does not show an empty team when it could not be loaded', async () => {
    at('/?tab=team', '/', <Settings />);

    expect(await screen.findByText('Team members could not be loaded')).toBeInTheDocument();
    isDown = false;
    await userEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText('No team members found')).toBeInTheDocument();
  });
});

describe('the next page of a list', () => {
  let isInView: (() => void) | undefined;
  const Original = globalThis.IntersectionObserver;

  beforeEach(() => {
    globalThis.IntersectionObserver = class {
      constructor(callback: IntersectionObserverCallback) {
        isInView = () => callback([{ isIntersecting: true } as any], this as any);
      }
      // The end of the list stays in view, as with a short list
      observe() {
        queueMicrotask(() => isInView?.());
      }
      disconnect() {
        isInView = undefined;
      }
    } as any;
  });
  afterEach(() => {
    globalThis.IntersectionObserver = Original;
  });

  it('is asked for once, then on request', async () => {
    const draft = (id: string) => ({
      id,
      title: `Draft ${id}`,
      status: 'draft',
      tags: [],
      files: [],
    });
    let pageTwo = () => answer(503, { message: 'The server is down' });
    const urls: string[] = [];
    fetchMock.mockImplementation(async (url) => {
      if (!url.includes('/deviations?')) return answer(200, EMPTY);
      urls.push(url);
      return url.includes('page=2')
        ? pageTwo()
        : answer(200, { deviations: [draft('1')], total: 51 });
    });
    const pagesTwo = () => urls.filter((url) => url.includes('page=2')).length;
    at('/', '/', <Draft />);

    expect(await screen.findByText('The rest could not be loaded')).toBeInTheDocument();
    expect(screen.getByText('Draft 1')).toBeInTheDocument();
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(pagesTwo()).toBe(1);

    pageTwo = () => answer(200, { deviations: [draft('2')], total: 51 });
    await userEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(screen.getByText('Draft 2')).toBeInTheDocument());
  });
});
