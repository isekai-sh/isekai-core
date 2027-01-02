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

import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { aPostDetail, inMinutes } from '@/fixtures/rows';
import type { AccountData } from '@/fixtures/world';
import { signInToFakeApi } from '@/test-helpers/fake-api';
import { expectReasonAndRetry, renderAt, startOutage } from '@/test-helpers/outage';
import { useFrame } from '@/stores/frame';
import ReviewPage from './ReviewPage';

const TILE = /^Reject (?!all)/;
const tiles = () => screen.getAllByRole('button', { name: TILE });
const titles = () => tiles().map((tile) => tile.getAttribute('data-review-tile'));
const press = (key: string, options = {}, target: Element = document.body) =>
  fireEvent.keyDown(target, { key, ...options });
/** In steps, as React only renders at the end of each act */
async function wait(ms: number) {
  for (let left = ms; left > 0; left -= 250) {
    await act(() => vi.advanceTimersByTimeAsync(Math.min(left, 250)));
  }
}
/** Longer than a second press of the same button takes */
const aMoment = () => wait(1_000);

let user: ReturnType<typeof userEvent.setup>;

/** Images with the titles "Image 1" (the newest) and so on */
function addImages(data: AccountData, count: number, changes = {}) {
  data.posts = Array.from({ length: count }, (_, index) =>
    aPostDetail({
      id: `r${index + 1}`,
      title: `Image ${index + 1}`,
      state: 'review',
      lookedAt: false,
      keptAt: null,
      addedAt: inMinutes(-index - 1, new Date()),
      ...changes,
    })
  );
}
const arrive = (data: AccountData, id: string) =>
  data.posts.push(
    aPostDetail({
      id,
      title: id,
      state: 'review',
      lookedAt: false,
      keptAt: null,
      addedAt: new Date().toISOString(),
    })
  );

async function openReview(count: number, address = '/review?view=grid') {
  const fake = signInToFakeApi();
  addImages(fake.data, count);
  const view = renderAt(address, '/review', <ReviewPage />);
  await screen.findByRole('toolbar', { name: 'Decide' });
  await aMoment();
  const writes = () => fake.sent.filter(({ method }) => method !== 'GET');
  const states = (state: string) =>
    fake.data.posts.filter((post) => post.state === state).map(({ id }) => id);
  return { ...fake, ...view, writes, states };
}

beforeEach(() => {
  localStorage.clear();
  vi.useFakeTimers({ shouldAdvanceTime: true });
  user = userEvent.setup({ advanceTimers: (ms) => vi.advanceTimersByTime(ms) });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('Review, grid', () => {
  it('settles 200 images with 40 rejects in at most 60 actions', async () => {
    const { states } = await openReview(200);
    // Every fifth image is bad
    const isBad = (id: string) => Number(id.slice(1)) % 5 === 0;
    let actions = 0;
    while (states('review').length > 0) {
      for (const tile of tiles()) {
        if (!isBad(tile.getAttribute('data-review-tile')!)) continue;
        fireEvent.click(tile);
        actions++;
      }
      press('Enter');
      actions++;
      await aMoment();
    }
    expect(states('ready')).toHaveLength(160);
    expect(states('trash')).toHaveLength(40);
    expect(states('trash').every(isBad)).toBe(true);
    expect(actions).toBeLessThanOrEqual(60);
    expect(screen.getByText('Nothing to review.')).toBeInTheDocument();
  });

  it('says what the button will do, and one Undo brings the whole set back with its marks', async () => {
    const { states } = await openReview(60);
    expect(screen.getByRole('button', { name: /^Approve all 24/ })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Reject Image 2' }));
    await user.click(screen.getByRole('button', { name: /^Approve 23, reject 1/ }));
    await aMoment();
    expect(states('trash')).toEqual(['r2']);
    expect(screen.getByText('23 approved, 1 rejected')).toBeInTheDocument();
    expect(titles()[0]).toBe('r25');

    press('z');
    await aMoment();
    expect(states('review')).toHaveLength(60);
    expect(titles()[0]).toBe('r1');
    expect(screen.getByRole('button', { name: 'Reject Image 2' })).toHaveAttribute(
      'aria-pressed',
      'true'
    );
  });

  it('a second press right away does not approve images that nobody has seen', async () => {
    const { states } = await openReview(60);
    const button = screen.getByRole('button', { name: /^Approve all/ });
    fireEvent.click(button);
    await wait(100);
    fireEvent.click(screen.getByRole('button', { name: /^Approve all/ }));
    await wait(100);
    expect(states('ready')).toHaveLength(24);
    // But whoever marks something has seen them
    fireEvent.click(tiles()[0]);
    fireEvent.click(screen.getByRole('button', { name: /^Approve 23/ }));
    await wait(100);
    expect(states('ready')).toHaveLength(47);
  });

  it('leaves refused images on the screen with the reason', async () => {
    const { api, data, states } = await openReview(40);
    const handle = api.handle;
    api.handle = (request) => {
      if (request.url !== '/posts/keep') return handle(request);
      const ids = request.body.ids.filter((id: string) => id !== 'r3');
      const answer = handle({ ...request, body: { ...request.body, ids } }) as any;
      answer.body.refused.push({ id: 'r3', title: 'Image 3', reason: 'An agent is editing it' });
      return answer;
    };
    press('Enter');
    await aMoment();
    expect(states('ready')).toHaveLength(23);
    expect(titles()[0]).toBe('r3');
    expect(screen.getByText('An agent is editing it')).toBeInTheDocument();
    expect(data.posts.find(({ id }) => id === 'r3')!.state).toBe('review');
  });

  it('puts everything back when the server does not answer', async () => {
    const { api, states } = await openReview(40);
    await user.click(screen.getByRole('button', { name: 'Reject Image 1' }));
    api.world.scenario = 'failing';
    press('Enter');
    await aMoment();
    expect(states('review')).toHaveLength(40);
    expect(titles()).toHaveLength(24);
    expect(new Set(titles())).toEqual(new Set(Array.from({ length: 24 }, (_, i) => `r${i + 1}`)));
    expect(screen.getByRole('button', { name: 'Reject Image 1' })).toHaveAttribute(
      'aria-pressed',
      'true'
    );
    expect(screen.getByText('Nothing was changed')).toBeInTheDocument();
    // One reason, and not on each of the 24 tiles
    expect(screen.getAllByText(/^24 images were not changed: /)).toHaveLength(1);
    expect(screen.getAllByRole('alert')).toHaveLength(1);
  });

  it('shows what the check of a generator found, and the size of a post', async () => {
    const fake = signInToFakeApi();
    addImages(fake.data, 1, { files: 3, check: { passed: false, reasons: ['Six fingers'] } });
    renderAt('/review?view=grid', '/review', <ReviewPage />);
    expect(await screen.findByText('Six fingers')).toBeInTheDocument();
    expect(screen.getByText('3 files')).toBeInTheDocument();
  });

  it('looks closer without changing anything, and can mark there', async () => {
    const { writes } = await openReview(30);
    press(' ');
    const window = await screen.findByRole('dialog', { name: 'Image 1' });
    fireEvent.keyDown(window, { key: 'ArrowRight' });
    fireEvent.keyDown(screen.getByRole('dialog', { name: 'Image 2' }), { key: 'x' });
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(screen.getByRole('button', { name: 'Reject Image 2' })).toHaveAttribute(
      'aria-pressed',
      'true'
    );
    expect(writes()).toEqual([]);
  });
});

describe('the place on the page', () => {
  it('is the top again when other images are shown, and stays while marking', async () => {
    await openReview(60);
    const scroll = vi.spyOn(HTMLElement.prototype, 'scrollIntoView');
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ top: -900 } as any);
    fireEvent.click(tiles()[3]);
    expect(scroll).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: /^Approve 23/ }));
    expect(scroll).toHaveBeenCalledTimes(1);
    vi.mocked(HTMLElement.prototype.getBoundingClientRect).mockRestore();
  });
});

describe('keys (C3)', () => {
  it.each([
    ['Escape', {}],
    ['Backspace', {}],
    ['a', { ctrlKey: true }],
    ['x', { ctrlKey: true }],
    ['a', { metaKey: true }],
    ['Enter', { altKey: true }],
    ['x', { shiftKey: true }],
    ['Enter', { repeat: true }],
    ['a', { repeat: true }],
    ['x', { repeat: true }],
  ])('%s with %o decides and marks nothing', async (key, options) => {
    const { writes } = await openReview(30);
    press(key, options);
    await aMoment();
    expect(writes()).toEqual([]);
    expect(tiles().every((tile) => tile.getAttribute('aria-pressed') === 'false')).toBe(true);
  });

  it('do nothing while typing, and Enter on a button only presses that button', async () => {
    const { writes } = await openReview(30);
    press('a', {}, screen.getByRole('textbox', { name: 'Add a tag' }));
    press('Enter', {}, screen.getByRole('button', { name: 'One by one' }));
    await aMoment();
    expect(writes()).toEqual([]);
  });

  it('do nothing while a window is open', async () => {
    const { writes } = await openReview(30);
    press('?', { shiftKey: true });
    await screen.findByRole('dialog', { name: 'Keys in Review' });
    press('Enter');
    press('a');
    await aMoment();
    expect(writes()).toEqual([]);
  });

  it('are not lost while a request runs: decisions wait for their turn', async () => {
    const { writes, states } = await openReview(30, '/review?view=one');
    const fetchNow = globalThis.fetch;
    let go = () => {};
    const held = new Promise<void>((resolve) => {
      go = resolve;
    });
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      if (init?.method === 'POST') await held;
      return fetchNow(url, init);
    });
    press('ArrowRight');
    await aMoment();
    // The next one is there already
    expect(screen.getByRole('heading', { level: 2 })).toHaveTextContent('Image 2');
    press('ArrowRight');
    await aMoment();
    press('ArrowLeft');
    await aMoment();
    expect(screen.getByRole('heading', { level: 2 })).toHaveTextContent('Image 4');
    expect(writes()).toHaveLength(0);
    // Takes back the last one, whose request has not even left
    press('z');
    go();
    await aMoment();
    expect(states('ready')).toEqual(['r1', 'r2']);
    expect(states('trash')).toEqual([]);
    expect(screen.getByRole('heading', { level: 2 })).toHaveTextContent('Image 3');
  });

  it('mark images of the next set while the last one is still being saved', async () => {
    const { states } = await openReview(60);
    const fetchNow = globalThis.fetch;
    let go = () => {};
    const held = new Promise<void>((resolve) => {
      go = resolve;
    });
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      if (init?.method === 'POST') await held;
      return fetchNow(url, init);
    });
    press('Enter');
    await aMoment();
    press('x');
    press('ArrowRight');
    press('x');
    go();
    await aMoment();
    press('Enter');
    await aMoment();
    expect(states('trash')).toEqual(['r25', 'r26']);
  });

  it('arrows move and decide nothing', async () => {
    const { writes } = await openReview(30);
    press('ArrowRight');
    press('ArrowRight');
    expect(document.activeElement).toHaveAttribute('data-review-tile', 'r3');
    press('ArrowLeft');
    press('x');
    expect(screen.getByRole('button', { name: 'Reject Image 2' })).toHaveAttribute(
      'aria-pressed',
      'true'
    );
    expect(writes()).toEqual([]);
  });
});

describe('new images (O1)', () => {
  it('fill an empty page by themselves within 10 seconds', async () => {
    const fake = signInToFakeApi();
    fake.data.posts = [];
    renderAt('/review?view=grid', '/review', <ReviewPage />);
    await screen.findByText('Nothing to review.');
    arrive(fake.data, 'fresh');
    await wait(10_500);
    expect(screen.getByRole('button', { name: 'Reject fresh' })).toBeInTheDocument();
  });

  it('are announced while an image is focused, and do not move it', async () => {
    const { data } = await openReview(60);
    press('ArrowRight');
    press('ArrowRight');
    press('x');
    arrive(data, 'fresh');
    await wait(10_500);
    expect(screen.getByRole('button', { name: '1 new, show it' })).toBeInTheDocument();
    expect(titles().indexOf('r3')).toBe(2);
    expect(titles()).not.toContain('fresh');
    // Nor later, as something is marked
    await wait(20_000);
    expect(titles()).not.toContain('fresh');

    fireEvent.click(screen.getByRole('button', { name: '1 new, show it' }));
    expect(titles()[0]).toBe('fresh');
    expect(screen.getByRole('button', { name: 'Reject Image 3' })).toHaveAttribute(
      'aria-pressed',
      'true'
    );
  });

  it('move to the front when nobody does anything, around the focused image', async () => {
    const { data } = await openReview(60);
    press('ArrowRight');
    press('ArrowRight');
    arrive(data, 'fresh');
    await wait(16_000);
    expect(titles()[0]).toBe('fresh');
    expect(titles()[2]).toBe('r3');
    expect(titles()).toHaveLength(24);
  });

  it('are noticed when another image is approved at the same moment', async () => {
    const { data } = await openReview(60, '/review?view=one');
    arrive(data, 'fresh');
    press('a');
    await wait(10_500);
    expect(screen.getByRole('heading', { level: 2 })).toHaveTextContent('Image 2');
    expect(screen.getByRole('button', { name: '1 new, show it' })).toBeInTheDocument();
  });

  it('are there at once when the page is opened again', async () => {
    const { data, unmount } = await openReview(30);
    unmount();
    arrive(data, 'fresh');
    renderAt('/review?view=grid', '/review', <ReviewPage />);
    await screen.findByRole('toolbar', { name: 'Decide' });
    expect(titles()[0]).toBe('fresh');
  });

  it('only one page is read again, however many are loaded', async () => {
    const { data, sent } = await openReview(300);
    for (let index = 0; index < 5; index++) {
      press('Enter');
      await aMoment();
    }
    const before = sent.length;
    arrive(data, 'fresh');
    await wait(10_500);
    const lists = sent.slice(before).filter(({ url }) => url.startsWith('/posts?'));
    expect(lists.length).toBeLessThanOrEqual(2);
  });
});

describe('Tag what I approve (M1, M2)', () => {
  it('goes with Approve in one request, without spaces or doubles, and stays', async () => {
    const { writes, data } = await openReview(40);
    await user.type(
      screen.getByRole('textbox', { name: 'Add a tag' }),
      ' forest , Forest, fog{Enter}'
    );
    fireEvent.click(screen.getByRole('button', { name: 'Reject Image 1' }));
    fireEvent.click(screen.getByRole('button', { name: /^Approve 23/ }));
    await aMoment();
    const keep = writes().filter(({ url }) => url === '/posts/keep');
    expect(keep).toHaveLength(1);
    expect(keep[0].body.addTags.map((tag: string) => tag.toLowerCase())).toEqual(['forest', 'fog']);
    expect(data.posts.find(({ id }) => id === 'r2')!.tags).toEqual(
      expect.arrayContaining(['fantasy', 'night', 'fog'])
    );
    expect(data.posts.find(({ id }) => id === 'r1')!.tags).toEqual(['fantasy', 'night']);
    expect(screen.getByRole('button', { name: 'Remove fog' })).toBeInTheDocument();
  });

  it('is not sent any more once it is taken off', async () => {
    localStorage.setItem('isekai:account-mira:tag-what-i-keep', '["old"]');
    const { writes } = await openReview(30);
    await user.click(screen.getByRole('button', { name: 'Remove old' }));
    fireEvent.click(screen.getByRole('button', { name: /^Approve all/ }));
    await aMoment();
    expect(writes()[0].body).not.toHaveProperty('addTags');
  });
});

describe('Review, one image', () => {
  const shown = () => screen.getByRole('heading', { level: 2 }).textContent;
  const title = () => screen.getByLabelText('Title');
  let original: typeof window.matchMedia;
  const setWidth = (isWide: boolean) => {
    window.matchMedia = (query) => ({ ...original(query), matches: isWide });
  };
  beforeEach(() => {
    original = window.matchMedia;
    setWidth(true);
  });
  afterEach(() => {
    window.matchMedia = original;
  });

  it('is what opens, with the title, two answers and nothing to fill in', async () => {
    await openReview(30, '/review');
    expect(shown()).toBe('Image 1');
    const answers = within(screen.getByRole('toolbar', { name: 'Decide' }));
    expect(answers.getAllByRole('button').map(({ textContent }) => textContent)).toEqual([
      'Reject ←',
      'Approve →',
    ]);
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
    expect(useFrame.getState().isFull).toBe(true);
  });

  it('gives the room back to the grid, and remembers the choice', async () => {
    const { unmount } = await openReview(30, '/review');
    press('g');
    expect(tiles()).toHaveLength(24);
    expect(useFrame.getState().isFull).toBe(false);
    unmount();
    renderAt('/review', '/review', <ReviewPage />);
    await screen.findByRole('group', { name: 'Images to judge' });
  });

  it('approves, rejects and undoes, always with the next image', async () => {
    const { states } = await openReview(30, '/review');
    press('ArrowRight');
    await aMoment();
    expect(shown()).toBe('Image 2');
    press('ArrowLeft');
    await aMoment();
    expect(shown()).toBe('Image 3');
    expect(states('ready')).toEqual(['r1']);
    expect(states('trash')).toEqual(['r2']);
    press('z');
    await aMoment();
    expect(shown()).toBe('Image 2');
    await user.click(screen.getByRole('button', { name: 'Undo' }));
    await aMoment();
    expect(shown()).toBe('Image 1');
    expect(states('review')).toHaveLength(30);
  });

  it('brings an image back when Approve was refused', async () => {
    const { api } = await openReview(30, '/review');
    api.world.scenario = 'failing';
    press('a');
    await aMoment();
    expect(shown()).toBe('Image 1');
    expect(screen.getByText(/^Not changed: Something went wrong/)).toBeInTheDocument();
  });

  it('says what the check found and which tags Approve adds', async () => {
    localStorage.setItem('isekai:account-mira:tag-what-i-keep', '["forest"]');
    const { data, writes } = await openReview(2, '/review');
    expect(screen.getByText('Approve adds forest')).toBeInTheDocument();
    press('a');
    await aMoment();
    expect(writes()[0].body.addTags).toEqual(['forest']);
    expect(data.posts[0].tags).toContain('forest');
  });

  it('saves text before Approve and never blocks it (M23)', async () => {
    const { data, writes } = await openReview(30, '/review');
    press('e');
    await user.clear(title());
    await user.type(title(), 'Better name');
    await user.click(screen.getByRole('button', { name: /^Approve/ }));
    await aMoment();
    expect(writes().map(({ method, url }) => `${method} ${url}`)).toEqual([
      'PATCH /posts/r1',
      'POST /posts/keep',
    ]);
    expect(data.posts.find(({ id }) => id === 'r1')).toMatchObject({
      title: 'Better name',
      state: 'ready',
    });
  });

  it('keeps the image and the text when the text cannot be saved', async () => {
    const { api, states } = await openReview(30, '/review');
    const handle = api.handle;
    api.handle = (request) =>
      request.method === 'PATCH'
        ? { status: 500, body: { message: 'The disk is full' }, delayMs: 0 }
        : handle(request);
    press('e');
    await user.type(title(), '!');
    await user.click(screen.getByRole('button', { name: /^Approve/ }));
    await aMoment();
    expect(title()).toHaveValue('Image 1!');
    expect(screen.getByText(/The disk is full/)).toBeInTheDocument();
    expect(states('ready')).toEqual([]);

    api.handle = handle;
    press('a');
    await aMoment();
    expect(states('ready')).toEqual(['r1']);
  });

  it('a text that was changed elsewhere meanwhile is kept, apart from the changed field', async () => {
    const { data } = await openReview(30, '/review');
    press('e');
    await screen.findByRole('textbox', { name: 'Description' });
    Object.assign(data.posts[0], { description: 'By an agent', version: '9' });
    await user.type(title(), '!');
    await user.tab();
    await aMoment();
    expect(data.posts[0]).toMatchObject({ title: 'Image 1!', description: 'By an agent' });
  });

  it('goes on past 24 images, and loads more', async () => {
    const { states } = await openReview(100, '/review');
    for (let index = 0; index < 60; index++) {
      press('ArrowRight');
      await wait(300);
    }
    expect(shown()).toBe('Image 61');
    expect(states('ready')).toHaveLength(60);
  });

  it('shows the large picture over the small one', async () => {
    const fake = signInToFakeApi();
    addImages(fake.data, 1);
    renderAt('/review', '/review', <ReviewPage />);
    await screen.findByRole('heading', { level: 2, name: 'Image 1' });
    const sources = [...document.querySelectorAll('[data-testid="swipe-card"] img')].map((image) =>
      image.getAttribute('src')
    );
    const { picture, largePicture } = fake.data.posts[0];
    expect(sources).toEqual([picture, largePicture]);
  });

  describe('on a phone', () => {
    beforeEach(() => setWidth(false));

    /** A finger from the middle, so many pixels to the right */
    async function swipe(x: number, { y = 0, from = 200, pointerType = 'touch' } = {}) {
      const card = screen.getByTestId('swipe-card');
      const at = (clientX: number, clientY: number) => ({
        pointerId: 1,
        isPrimary: true,
        pointerType,
        clientX,
        clientY,
      });
      firePointer(card, 'pointerdown', at(from, 300));
      firePointer(card, 'pointermove', at(from + x / 2, 300 + y / 2));
      firePointer(card, 'pointermove', at(from + x, 300 + y));
      await wait(500);
      firePointer(card, 'pointerup', at(from + x, 300 + y));
      await aMoment();
    }

    it('approves with a swipe to the right and rejects with one to the left', async () => {
      const { states } = await openReview(30, '/review');
      await swipe(600);
      expect(shown()).toBe('Image 2');
      await swipe(-600, { from: 700 });
      expect(shown()).toBe('Image 3');
      expect(states('ready')).toEqual(['r1']);
      expect(states('trash')).toEqual(['r2']);
    });

    it.each([
      ['a short one', 30, {}],
      ['one up or down', 60, { y: 400 }],
      ['one from the edge, which goes back', 600, { from: 5 }],
      ['a mouse', 600, { pointerType: 'mouse' }],
    ])('%s decides nothing', async (_, x, options) => {
      const { writes } = await openReview(30, '/review');
      await swipe(x, options);
      expect(shown()).toBe('Image 1');
      expect(writes()).toEqual([]);
    });
  });
});

/** jsdom has no PointerEvent, and the one of Testing Library loses the position. */
function firePointer(target: Element, type: string, values: object) {
  const event = new MouseEvent(type, { bubbles: true, ...values });
  for (const [name, value] of Object.entries(values)) {
    if (!(name in event)) Object.defineProperty(event, name, { value });
  }
  fireEvent(target, event);
}

describe('Not looked at yet', () => {
  it('shows only such Ready images and marks them as looked at', async () => {
    const fake = signInToFakeApi();
    addImages(fake.data, 3);
    Object.assign(fake.data.posts[0], { state: 'ready', lookedAt: false });
    Object.assign(fake.data.posts[1], { state: 'ready', lookedAt: true });
    renderAt('/review?view=grid&set=unchecked', '/review', <ReviewPage />);
    await screen.findByRole('toolbar', { name: 'Decide' });
    await aMoment();
    expect(titles()).toEqual(['r1']);
    press('Enter');
    await aMoment();
    expect(fake.data.posts[0]).toMatchObject({ state: 'ready', lookedAt: true });
    expect(screen.getByText('You have looked at every Ready image.')).toBeInTheDocument();
    press('z');
    await aMoment();
    expect(fake.data.posts[0].lookedAt).toBe(false);
  });
});

describe('when something cannot be loaded', () => {
  it('says so and offers Retry, and does not look empty', async () => {
    const outage = startOutage({ items: [], next: null, total: 0 });
    signInToFakeApiSessionOnly();
    renderAt('/review', '/review', <ReviewPage />);
    await expectReasonAndRetry(outage, 'Images could not be loaded', /Nothing to review/);
  });

  it('the images stay when only a refresh failed', async () => {
    const { api } = await openReview(30);
    api.world.scenario = 'failing';
    window.dispatchEvent(new Event('visibilitychange'));
    fireEvent.click(tiles()[0]);
    await wait(10_500);
    expect(
      within(screen.getByRole('group', { name: 'Images to judge' })).getAllByRole('button').length
    ).toBeGreaterThan(24);
  });
});

/** The session without its fake server, for a test with its own one */
function signInToFakeApiSessionOnly() {
  const own = globalThis.fetch;
  signInToFakeApi();
  vi.stubGlobal('fetch', own);
}
