import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft } from 'lucide-react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import type { AutomationRow } from '@isekai/shared/api';
import { automationProblems } from '@isekai/shared/automation-text';
import { ErrorState } from '@/components/ErrorState';
import { EmptyState } from '@/components/shared/EmptyState';
import { ListSkeleton } from '@/components/shared/ListSkeleton';
import { notify } from '@/components/shared/notify';
import { PageHeader } from '@/components/shared/PageHeader';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { automations } from '@/lib/api/automations';
import { livePolling } from '@/lib/query-client';
import { automationKeys } from '@/lib/query-keys';
import { ApiError, errorText } from '@/lib/request';
import { AudienceFields } from './AudienceFields';
import { AutomationMenu } from './AutomationMenu';
import { AutomationStatus, LastRun, Notice } from './AutomationStatus';
import { Problem } from './Choice';
import { MoreFields } from './MoreFields';
import { ScheduleFields } from './ScheduleFields';
import { isSame, newSettings, settingsOf, suggestName, type Settings } from './settings';
import { showAutomation, stateText, useAutomationActions } from './useAutomationActions';
import { useLeaveGuard } from './useLeaveGuard';
import { WhatWillHappen } from './WhatWillHappen';

/** One page to make and to change an automation. */
export default function AutomationPage() {
  const { id } = useParams();
  // Another automation is another form
  return id === undefined ? <AutomationForm key="new" /> : <SavedAutomation key={id} id={id} />;
}

function SavedAutomation({ id }: { id: string }) {
  const query = useQuery({
    queryKey: automationKeys.detail(id),
    queryFn: () => automations.get(id),
    ...livePolling,
  });
  const isGone = query.error instanceof ApiError && query.error.status === 404;
  if (query.data && !isGone) return <AutomationForm current={query.data} />;

  return (
    <>
      <PageHeader title="Automation" />
      {query.isPending ? (
        <ListSkeleton kind="rows" count={5} />
      ) : isGone ? (
        <EmptyState
          title="This automation was deleted"
          action={
            <Button asChild variant="outline">
              <Link to="/automations">All automations</Link>
            </Button>
          }
        />
      ) : (
        <ErrorState
          title="This automation could not be loaded"
          error={query.error}
          onRetry={query.refetch}
          isRetrying={query.isFetching}
        />
      )}
    </>
  );
}

/** @param current the automation as the server has it now. Left out for a new one. */
function AutomationForm({ current }: { current?: AutomationRow }) {
  const client = useQueryClient();
  const navigate = useNavigate();
  const actions = useAutomationActions();
  const form = useRef<HTMLFormElement>(null);
  /** What the form started from. */
  const [base, setBase] = useState(current);
  const [settings, setSettings] = useState<Settings>(() =>
    current ? settingsOf(current) : newSettings()
  );
  const [refused, setRefused] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [elsewhere, setElsewhere] = useState<AutomationRow | null>(null);
  const [wasTried, setTried] = useState(false);
  const [isSaving, setSaving] = useState(false);
  const [isDone, setDone] = useState(false);

  const start = base ? settingsOf(base) : newSettings();
  const hasChanges = !isSame(settings, start);
  const guard = useLeaveGuard(hasChanges && !isDone);

  // News from the server replaces a form nobody has touched. It never replaces what is typed (M5).
  useEffect(() => {
    if (!current || current.version === base?.version || hasChanges || isSaving) return;
    setBase(current);
    setSettings(settingsOf(current));
  }, [current, base, hasChanges, isSaving]);

  const name = settings.name.trim() || suggestName(settings);
  const problems = {
    ...automationProblems({ ...settings, name, on: true }, base),
    ...refused,
  };
  // Until somebody tries to save, only a time that is no time is wrong
  const shown = wasTried
    ? problems
    : Object.fromEntries(
        Object.entries(problems).filter(([path]) => {
          const [, line, index] = /^schedule\.(\d+)\.times\.(\d+)$/.exec(path) ?? [];
          return index && settings.schedule[Number(line)].times![Number(index)] !== '';
        })
      );

  const change = (changes: Partial<Settings>) => {
    setSettings((before) => ({ ...before, ...changes }));
    setRefused({});
    setError(null);
  };
  const showFirstProblem = () =>
    setTimeout(() => {
      const field = form.current?.querySelector<HTMLElement>(
        '[aria-invalid="true"], [role="alert"]'
      );
      field?.scrollIntoView({ block: 'center' });
      field?.focus?.();
    });

  async function save(on: boolean, version = base?.version) {
    setTried(true);
    setError(null);
    setElsewhere(null);
    if (Object.keys(automationProblems({ ...settings, name, on }, base)).length > 0) {
      showFirstProblem();
      return;
    }
    setSaving(true);
    try {
      const input = { ...settings, name, on };
      const saved = base
        ? await automations.save(base.id, { ...input, version: version! })
        : await automations.create(input);
      setDone(true);
      showAutomation(client, saved);
      notify(`${saved.name} is saved and ${stateText(saved)}`);
      navigate('/automations');
    } catch (reason) {
      // Everything that was entered stays (M7)
      setSaving(false);
      const body = reason instanceof ApiError ? reason.body : undefined;
      if (reason instanceof ApiError && reason.code === 'changed' && body?.automation) {
        setElsewhere(body.automation as AutomationRow);
      } else if (reason instanceof ApiError && Object.keys(reason.fields).length > 0) {
        setRefused(reason.fields);
        showFirstProblem();
      }
      setError(errorText(reason));
    }
  }

  const load = (row: AutomationRow) => {
    setBase(row);
    setSettings(settingsOf(row));
    setElsewhere(null);
    setRefused({});
    setError(null);
    setTried(false);
    client.setQueryData(automationKeys.detail(row.id), row);
  };
  /** The switch works by itself. Changes in the form stay, and are still not saved. */
  const switchTo = async (on: boolean) => {
    const saved = await actions.setOn(current!, on);
    // If somebody changed more than that, saving has to say so
    if (saved && base && isSame(settingsOf(saved), settingsOf(base))) setBase(saved);
  };

  const isOn = current?.on ?? false;
  const submit = (event: FormEvent) => {
    event.preventDefault();
    void save(true);
  };

  return (
    <>
      <Link
        to="/automations"
        className="mb-2 inline-flex min-h-11 items-center gap-1 text-sm text-muted-foreground hover:text-foreground sm:min-h-0"
      >
        <ArrowLeft className="h-4 w-4" /> Automations
      </Link>
      {/* A long name without spaces breaks too */}
      <div className="[overflow-wrap:anywhere]">
        <PageHeader
          title={current ? current.name : 'New automation'}
          action={
            current && (
              <div className="flex items-center gap-2">
                <label className="flex min-h-11 items-center gap-2 text-sm">
                  <Switch
                    aria-label={`${current.name} is ${isOn ? 'on' : 'off'}`}
                    checked={isOn}
                    disabled={actions.busyId === current.id || isSaving}
                    onCheckedChange={(on) => void switchTo(on)}
                  />
                  {isOn ? 'On' : 'Off'}
                </label>
                <AutomationMenu
                  automation={current}
                  actions={actions}
                  onDeleted={() => navigate('/automations')}
                />
              </div>
            )
          }
        />
      </div>
      {current && (
        <div className="mb-6 space-y-2">
          {isOn && <AutomationStatus automation={current} />}
          <LastRun automation={current} />
          {current.notice && (
            <Notice text={current.notice} onDismiss={() => void actions.dismissNotice(current)} />
          )}
        </div>
      )}

      <form ref={form} onSubmit={submit} noValidate>
        {/* On a phone, what will happen comes right after the times */}
        <div className="grid items-start gap-x-6 gap-y-4 lg:grid-cols-[minmax(0,1fr)_380px] lg:grid-rows-[auto_1fr]">
          <div className="min-w-0 space-y-4">
            <ScheduleFields
              value={settings.schedule}
              onChange={(schedule) => change({ schedule })}
              problems={shown}
            />
            <AudienceFields value={settings} onChange={change} problems={shown} />
          </div>
          <div className="min-w-0 lg:col-start-2 lg:row-span-2 lg:row-start-1">
            <WhatWillHappen settings={settings} id={current?.id} saved={base && settingsOf(base)} />
          </div>
          <div className="min-w-0 space-y-4">
            <div className="border-t">
              <MoreFields value={settings} onChange={change} problems={shown} />
            </div>
            <div className="space-y-2 border-t pt-4">
              <label htmlFor="automation-name" className="text-sm font-medium">
                Name
              </label>
              <Input
                id="automation-name"
                value={settings.name}
                placeholder={suggestName(settings)}
                maxLength={100}
                aria-invalid={Boolean(shown.name) || undefined}
                onChange={(event) => change({ name: event.target.value })}
                onKeyDown={(event) => event.key === 'Enter' && event.preventDefault()}
                className="h-11 max-w-md sm:h-9"
              />
              <Problem>{shown.name}</Problem>
            </div>
          </div>
        </div>

        <div className="sticky bottom-16 z-10 -mx-4 mt-6 space-y-2 border-t bg-background px-4 py-3 lg:bottom-0">
          {elsewhere ? (
            <div role="alert" className="flex flex-wrap items-center gap-2 text-sm">
              <p>Changed elsewhere in the meantime. Nothing was overwritten.</p>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-11 sm:h-8"
                onClick={() => load(elsewhere)}
              >
                Load it
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-11 sm:h-8"
                onClick={() => {
                  setBase(elsewhere);
                  void save(elsewhere.on, elsewhere.version);
                }}
              >
                Save mine
              </Button>
            </div>
          ) : (
            error && <Problem>{error}</Problem>
          )}
          <div className="flex flex-wrap justify-end gap-2">
            <Button
              type="button"
              variant="ghost"
              disabled={isSaving}
              onClick={() => guard.leave('/automations')}
              className="h-11 sm:h-9"
            >
              Cancel
            </Button>
            <Button
              type={isOn ? 'submit' : 'button'}
              variant={isOn ? 'default' : 'outline'}
              disabled={isSaving}
              onClick={isOn ? undefined : () => void save(false)}
              className="h-11 sm:h-9"
            >
              Save
            </Button>
            {!isOn && (
              <Button type="submit" disabled={isSaving} className="h-11 sm:h-9">
                Save and turn on
              </Button>
            )}
          </div>
        </div>
      </form>
      {guard.dialog}
    </>
  );
}
