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

import { useSearchParams } from 'react-router-dom';
import { AlertCircle } from 'lucide-react';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { useLogin } from '@/hooks/useLogin';
import { loginError } from '@/lib/login-errors';
import { pageAfterLogin } from '@/lib/return-to';
import { useSessionStore } from '@/stores/session';
import { useWhitelabelStore } from '@/stores/whitelabel';

export function LoginForm() {
  const [params] = useSearchParams();
  const code = params.get('error');
  const error = code && loginError(code, params.get('name'));
  const returnTo = pageAfterLogin(params);
  // Somebody can come here by a bookmark, or with a login that failed beside a good one
  const isSignedIn = useSessionStore((state) => state.accounts.length > 0);
  const productName = useWhitelabelStore((state) => state.config?.productName) || 'Isekai';
  const { start, isStarting } = useLogin();

  return (
    <div className="flex flex-col gap-4">
      {error && (
        <Alert variant={code === 'session_expired' ? 'default' : 'destructive'} className="bg-card">
          <AlertCircle className="h-4 w-4" />
          <AlertTitle className="leading-snug">{error.title}</AlertTitle>
          <AlertDescription className="text-foreground">{error.text}</AlertDescription>
        </Alert>
      )}
      <Card>
        <CardContent className="space-y-4 p-6">
          <h1 className="text-lg font-semibold">Sign in to {productName}</h1>
          <p className="text-sm text-muted-foreground">
            Store, review, schedule and publish your DeviantArt posts. Nothing is published unless
            you or an automation you turned on says so.
          </p>
          <Button
            className="w-full"
            size="lg"
            disabled={isStarting}
            onClick={() => void start({ intent: 'sign_in', returnTo })}
          >
            <img src="/deviantart.svg" alt="" className="h-5 w-5" />
            {isStarting ? 'Opening DeviantArt…' : 'Continue with DeviantArt'}
          </Button>
          {isSignedIn && (
            <Button asChild variant="outline" className="w-full">
              <a href={returnTo}>Back to {productName}</a>
            </Button>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
