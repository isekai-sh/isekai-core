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

import { useState } from 'react';
import { notify } from '@/components/shared/notify';
import { Button, type ButtonProps } from '@/components/ui/button';
import { session } from '@/lib/api/session';
import { errorText } from '@/lib/request';
import { useAccount } from '@/stores/session';

/** Goes to DeviantArt and comes back to this page. */
export function ReconnectButton(props: Pick<ButtonProps, 'variant' | 'className'>) {
  const { id } = useAccount();
  const [isBusy, setBusy] = useState(false);

  const reconnect = async () => {
    setBusy(true);
    try {
      const { pathname, search } = window.location;
      const { url } = await session.start({
        intent: 'reconnect',
        accountId: id,
        returnTo: pathname + search,
      });
      window.location.assign(url);
    } catch (error) {
      notify(errorText(error), { tone: 'error' });
      setBusy(false);
    }
  };
  return (
    <Button {...props} disabled={isBusy} onClick={() => void reconnect()}>
      Reconnect DeviantArt
    </Button>
  );
}
