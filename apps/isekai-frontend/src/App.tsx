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

import { Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { AccountGate } from '@/components/frame/AccountGate';
import { Frame } from '@/components/frame/Frame';
import { AuthLayout } from '@/components/layouts/AuthLayout';
import { Toaster } from '@/components/ui/toaster';
import { useSessionRefresh } from '@/hooks/useSessionRefresh';
import { lazyPage } from '@/lib/lazy-page';
import { newAddress } from '@/lib/redirects';
import { Callback } from '@/pages/Callback';
import { Login } from '@/pages/Login';
import NotFoundPage from '@/pages/NotFoundPage';
// Loads the name and the logo
import '@/stores/whitelabel';

const HomePage = lazyPage(() => import('@/pages/home/HomePage'));
const ReviewPage = lazyPage(() => import('@/pages/review/ReviewPage'));
const PostsLayout = lazyPage(() => import('@/pages/posts/PostsLayout'));
const ReadyPage = lazyPage(() => import('@/pages/posts/ReadyPage'));
const ComingUpPage = lazyPage(() => import('@/pages/posts/coming/ComingUpPage'));
const PublishedPage = lazyPage(() => import('@/pages/posts/PublishedPage'));
const FailedPage = lazyPage(() => import('@/pages/posts/FailedPage'));
const TrashPage = lazyPage(() => import('@/pages/posts/TrashPage'));
const PostLinkPage = lazyPage(() => import('@/pages/posts/PostLinkPage'));
const AutomationsPage = lazyPage(() => import('@/pages/automations/AutomationsPage'));
const HistoryPage = lazyPage(() => import('@/pages/automations/HistoryPage'));
const AutomationPage = lazyPage(() => import('@/pages/automations/AutomationPage'));
const SalesPage = lazyPage(() => import('@/pages/sales/SalesPage'));
const FoldersPage = lazyPage(() => import('@/pages/folders/FoldersPage'));
const FolderPage = lazyPage(() => import('@/pages/folders/FolderPage'));
const GeneratePage = lazyPage(() => import('@/pages/generate/GeneratePage'));
const RequestsPage = lazyPage(() => import('@/pages/requests/RequestsPage'));
const SettingsLayout = lazyPage(() => import('@/pages/settings/SettingsLayout'));
const AccountsPage = lazyPage(() => import('@/pages/settings/AccountsPage'));
const ConnectionsPage = lazyPage(() => import('@/pages/settings/ConnectionsPage'));
const SavedPage = lazyPage(() => import('@/pages/settings/SavedPage'));
const PeoplePage = lazyPage(() => import('@/pages/settings/PeoplePage'));
const ServerPage = lazyPage(() => import('@/pages/settings/ServerPage'));

/** An address of an earlier version goes on to its page. Anything else is not found. */
function OldAddress() {
  const { pathname, search } = useLocation();
  const address = newAddress(pathname, search);
  return address ? <Navigate to={address} replace /> : <NotFoundPage />;
}

/** /posts is the first tab, with the search if there is one. */
function FirstTab() {
  return <Navigate to={{ pathname: '/posts/ready', search: useLocation().search }} replace />;
}

/** Every address is below the account of the tab, such as /@mira (see lib/account-address.ts). */
function App() {
  useSessionRefresh();

  return (
    <>
      <Routes>
        <Route path="/login" element={<Login />} />
        <Route element={<AuthLayout />}>
          <Route path="/callback" element={<Callback />} />
        </Route>

        <Route
          element={
            <AccountGate>
              <Frame />
            </AccountGate>
          }
        >
          <Route index element={<HomePage />} />
          <Route path="/review" element={<ReviewPage />} />
          <Route path="/posts" element={<PostsLayout />}>
            <Route index element={<FirstTab />} />
            <Route path="ready" element={<ReadyPage />} />
            <Route path="coming" element={<ComingUpPage />} />
            <Route path="published" element={<PublishedPage />} />
            <Route path="failed" element={<FailedPage />} />
            <Route path="trash" element={<TrashPage />} />
          </Route>
          <Route path="/post/:id" element={<PostLinkPage />} />
          <Route path="/automations" element={<AutomationsPage />} />
          <Route path="/automations/history" element={<HistoryPage />} />
          <Route path="/automations/new" element={<AutomationPage />} />
          <Route path="/automations/:id" element={<AutomationPage />} />
          <Route path="/sales" element={<SalesPage />} />
          <Route path="/folders" element={<FoldersPage />} />
          <Route path="/folders/:id" element={<FolderPage />} />
          <Route path="/generate" element={<GeneratePage />} />
          <Route path="/requests" element={<RequestsPage />} />
          <Route path="/settings" element={<SettingsLayout />}>
            <Route index element={<OldAddress />} />
            <Route path="accounts" element={<AccountsPage />} />
            <Route path="connections" element={<ConnectionsPage />} />
            <Route path="saved" element={<SavedPage />} />
            <Route path="people" element={<PeoplePage />} />
            <Route path="server" element={<ServerPage />} />
          </Route>
          <Route path="*" element={<OldAddress />} />
        </Route>
      </Routes>
      <Toaster />
    </>
  );
}

export default App;
