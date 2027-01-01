# Prompt: Add Frontend Page

**Purpose:** Guide for adding a new page to the Isekai Core frontend

---

## Prerequisites

Before starting, ensure you have:

- [ ] API endpoint exists (if fetching data)
- [ ] Frontend dev server running (`pnpm dev`)
- [ ] shadcn/ui components installed
- [ ] React Router configured

---

## Step 1: Define Requirements

**Questions to Answer:**

1. What is the page's purpose?
2. What data does it display?
3. What user interactions are needed?
4. Is authentication required?
5. What is the route path?

**Example:**

```
Purpose: Display list of user's automations
Data: automations from /api/automations
Interactions: Create, edit, delete automations
Auth: Required
Path: /automations
```

---

## Step 2: Create the page

`apps/isekai-frontend/src/pages/<area>/<Name>Page.tsx`, default export. Use `PageHeader` for the
title (it also names the browser tab), `ListSkeleton` while loading, `ErrorState` with Retry when
loading failed and `EmptyState` with the button that fills the page. Reuse the components listed in
`.context/ui/components.md`.

## Step 3: Add the route

In `apps/isekai-frontend/src/App.tsx`, inside the route of `AccountGate` and `Frame`, with a lazy
import. Paths are written without the account (`/my-page`).

## Step 4: Add the API calls

One file per area in `apps/isekai-frontend/src/lib/api/`, on `request` from `lib/request.ts`, with
types from `@isekai/shared/api`, and a fake in `src/fixtures/fake/` for `dev:fake`.

What the shared pieces do:

- `request` (`lib/request.ts`) stops after 30 seconds for a read and 60 for a change (`timeoutMs`
  for slower work), repeats reads up to twice, and never repeats a change. Do not set `retry` on a
  query. A 401 leads to the login if the session really ended.
- `errorText(error)` is the text to show for any error.
- `<ErrorState title error onRetry />` stands in for a list that could not be loaded. Check for it
  before the empty state: `isLoading ? spinner : !data ? <ErrorState/> : empty ? ... : list`.
  `compact` is for a popover or a dialog.
- `<LoadMore {...query} />` loads the next page of an infinite query.
- `...livePolling` (`lib/query-client.ts`) in a query refreshes on open, on focus and every 10
  seconds while the tab is visible.
- A key used in more than one file belongs in `lib/query-keys.ts`. One key, one shape of data.
- The layouts catch rendering errors of a page, so the menu stays.

---

## Step 5: Add Navigation Link

**File:** `apps/isekai-frontend/src/components/app-sidebar.tsx`

```tsx
import { MyIcon } from 'lucide-react';

const navItems = [
  // ... existing items ...
  {
    title: 'My Page',
    href: '/my-page',
    icon: MyIcon,
  },
];
```

---

## Step 6: Add Tests

**Location:** `apps/isekai-frontend/src/pages/MyPage.test.tsx`

```tsx
import { describe, it, expect, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MyPage } from './MyPage';
import { myEndpoint } from '@/lib/api';

vi.mock('@/lib/api');

describe('MyPage', () => {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });

  it('should display loading state', () => {
    vi.mocked(myEndpoint.getAll).mockReturnValue(new Promise(() => {}));

    render(
      <QueryClientProvider client={queryClient}>
        <MyPage />
      </QueryClientProvider>
    );

    expect(screen.getByRole('status')).toBeInTheDocument();
  });

  it('should display items', async () => {
    vi.mocked(myEndpoint.getAll).mockResolvedValue({
      items: [
        { id: '1', name: 'Item 1', createdAt: new Date().toISOString() },
        { id: '2', name: 'Item 2', createdAt: new Date().toISOString() },
      ],
    });

    render(
      <QueryClientProvider client={queryClient}>
        <MyPage />
      </QueryClientProvider>
    );

    await waitFor(() => {
      expect(screen.getByText('Item 1')).toBeInTheDocument();
      expect(screen.getByText('Item 2')).toBeInTheDocument();
    });
  });

  it('should display empty state', async () => {
    vi.mocked(myEndpoint.getAll).mockResolvedValue({ items: [] });

    render(
      <QueryClientProvider client={queryClient}>
        <MyPage />
      </QueryClientProvider>
    );

    await waitFor(() => {
      expect(screen.getByText('No items yet')).toBeInTheDocument();
    });
  });
});
```

---

## Step 7: Test Locally

```bash
# Start dev server
pnpm dev

# Navigate to http://localhost:3000/my-page
# Test interactions (create, edit, delete)

# Run tests
pnpm --filter isekai-frontend test
```

---

## Checklist

- [ ] Page component created with AGPL license header
- [ ] TanStack Query hooks for data fetching
- [ ] Loading and error states handled
- [ ] Empty state displayed when no data
- [ ] Route added to App.tsx
- [ ] Navigation link added to sidebar
- [ ] API client methods added
- [ ] Tests written
- [ ] TypeScript compiles without errors
- [ ] Responsive design (test on mobile)

---

## Common Pitfalls

1. **Missing Loading State**
   - ❌ Render data immediately (flashing)
   - ✅ Show loading spinner while fetching

2. **No Error Handling**
   - ❌ Page crashes on API error
   - ✅ Display error message with retry button

3. **Forgot Cache Invalidation**
   - ❌ Stale data after mutation
   - ✅ `queryClient.invalidateQueries()` after mutations

4. **Direct API Calls**
   - ❌ `fetch("/api/my-endpoint")` in component
   - ✅ Use the API client of the area in `lib/api/`

5. **Missing Empty State**
   - ❌ Blank page when no data
   - ✅ Show helpful message with CTA

---

## Related Documentation

- `.context/ui/components.md` - Component patterns
- `.context/ui/state-management.md` - TanStack Query usage
- `.context/testing.md` - Test strategies
