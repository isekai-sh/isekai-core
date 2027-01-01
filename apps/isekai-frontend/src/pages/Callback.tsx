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

import { useEffect } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { takeRememberedPage } from '@/lib/return-to';
import { leaveTo } from '@/lib/account-address';
import { useSessionStore } from '@/stores/session';

export function Callback() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const load = useSessionStore((state) => state.load);

  useEffect(() => {
    const error = searchParams.get('error');
    if (error) {
      navigate('/login?error=' + encodeURIComponent(error));
      return;
    }

    // Then continue where the login interrupted
    let isCurrent = true;
    void load().then(() => {
      if (isCurrent) leaveTo(takeRememberedPage());
    });
    return () => {
      isCurrent = false;
    };
  }, [searchParams, navigate, load]);

  return (
    <div className="flex flex-col items-center justify-center gap-4">
      <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-primary"></div>
      <p className="text-muted-foreground">Connecting to DeviantArt...</p>
    </div>
  );
}
