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
import { useSearchParams } from 'react-router-dom';
import { ExternalLink } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useLogin } from '@/hooks/useLogin';
import { leaveTo } from '@/lib/account-address';
import { loginError, needsSwitch } from '@/lib/login-errors';
import { pageAfterLogin } from '@/lib/return-to';

/**
 * Where a login ends that did not work. One that worked goes on to its page at once. Without an
 * account yet that is the login, which explains it. Else the person can go back to their page.
 */
export function Callback() {
  const [params] = useSearchParams();
  const code = params.get('error');
  const intent = params.get('intent');
  const accountId = params.get('accountId') ?? undefined;
  const isSecondLogin = intent === 'add' || (intent === 'reconnect' && !!accountId);
  const returnTo = pageAfterLogin(params);
  const { start, isStarting } = useLogin();

  useEffect(() => {
    document.title = 'Sign in · Isekai';
    if (!code) leaveTo('/');
    else if (!isSecondLogin) leaveTo(`/login?${params}`);
  }, [code, isSecondLogin, params]);
  if (!code || !isSecondLogin) return null;

  const { title, text } = loginError(code, params.get('name'));
  return (
    <div role="alert" className="w-full max-w-sm space-y-4 p-4">
      <h1 className="text-xl font-semibold [overflow-wrap:anywhere]">{title}</h1>
      <p className="text-sm text-muted-foreground [overflow-wrap:anywhere]">{text}</p>
      <div className="flex flex-col gap-2">
        {needsSwitch(code) && (
          <Button asChild size="lg">
            <a href="https://www.deviantart.com" target="_blank" rel="noreferrer">
              Open DeviantArt to switch
              <ExternalLink aria-hidden="true" />
            </a>
          </Button>
        )}
        <Button
          size="lg"
          variant={needsSwitch(code) ? 'outline' : 'default'}
          disabled={isStarting}
          onClick={() =>
            void start({
              intent: intent === 'add' ? 'add' : 'reconnect',
              accountId: intent === 'add' ? undefined : accountId,
              returnTo,
            })
          }
        >
          {needsSwitch(code) ? 'I switched, try again' : 'Try again'}
        </Button>
        <Button asChild size="lg" variant="ghost">
          <a href={returnTo}>Back to Isekai</a>
        </Button>
      </div>
    </div>
  );
}
