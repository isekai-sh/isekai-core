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

import { useQuery } from '@tanstack/react-query';
import { ErrorState } from '@/components/ErrorState';
import { ListSkeleton } from '@/components/shared/ListSkeleton';
import { connections } from '@/lib/api/keys';
import { connectionKeys } from '@/lib/query-keys';
import { AgentsSection } from './connections/AgentsSection';
import { ComfySection, HelperSection } from './connections/Sources';
import { UploadKeys } from './connections/UploadKeys';

/** How things outside Isekai reach it: ComfyUI, the browser helper and agents. */
export default function ConnectionsPage() {
  const { data, error, refetch } = useQuery({
    queryKey: connectionKeys.all,
    queryFn: connections.get,
    staleTime: 0,
    // Until the first image has arrived, someone is probably watching for it
    refetchInterval: (query) => (query.state.data?.lastImage ? 15_000 : 4_000),
  });

  return (
    <>
      {data ? (
        <>
          <ComfySection connections={data} />
          <HelperSection connections={data} />
          <AgentsSection connections={data} />
        </>
      ) : error ? (
        <ErrorState title="Connections could not be loaded" error={error} onRetry={refetch} />
      ) : (
        <ListSkeleton kind="rows" count={4} />
      )}
      <UploadKeys />
    </>
  );
}
