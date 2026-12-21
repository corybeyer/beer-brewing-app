import { useEffect, useState } from 'react';
import { Badge, Button, Card } from '@brewery/ui';
import { newCreationId, RecipeRequestError, type StepList } from '@brewery/communications/recipes';
import {
  brewTimeline, type BatchRecord, type BrewCommand, type BrewRequest, type Timeline,
} from '@brewery/communications/batches';
import { BrewJournal } from './BrewJournal';
import { clocks, describe, timeText } from './brewClocks';

interface Props { row: BatchRecord; source: StepList; disabled: boolean; onBusy: (busy: boolean) => void }
interface Pending { request: BrewRequest; saved?: () => void }

export function BrewDashboard({ row, source, disabled, onBusy }: Props) {
  const { plan } = row;
  const [log, setLog] = useState<Timeline>();
  const [now, setNow] = useState(0);
  const [attempt, setAttempt] = useState(0);
  const [loading, setLoading] = useState(true);
  const [failure, setFailure] = useState('');
  const [retry, setRetry] = useState<Pending>();
  const [message, setMessage] = useState('');

  useEffect(() => {
    const read = new AbortController();
    setLoading(true);
    brewTimeline(plan.creation_id, read.signal).then(data => {
      if (!read.signal.aborted) {
        setNow(Date.parse(data.server_time));
        setLog(data);
        setFailure('');
      }
    }).catch(() => { if (!read.signal.aborted) setFailure('Brew log unavailable. Refresh before recording actions.'); })
      .finally(() => { if (!read.signal.aborted) setLoading(false); });
    return () => read.abort();
  }, [plan.creation_id, attempt]);

  useEffect(() => {
    if (!log || log.completed_at || failure) return;
    const base = Date.parse(log.server_time) - performance.now();
    const tick = window.setInterval(() => setNow(base + performance.now()), 1000);
    return () => window.clearInterval(tick);
  }, [log, failure]);

  useEffect(() => {
    if (!log || log.completed_at || failure) return;
    const refresh = () => { if (!document.hidden && !disabled && !retry) setAttempt(n => n + 1); };
    document.addEventListener('visibilitychange', refresh);
    return () => document.removeEventListener('visibilitychange', refresh);
  }, [log, failure, disabled, retry]);

  async function submit(pending: Pending) {
    onBusy(true);
    setMessage('');
    try {
      const data = await brewTimeline(plan.creation_id, new AbortController().signal, pending.request);
      setNow(Date.parse(data.server_time));
      setLog(data);
      setFailure('');
      setRetry(undefined);
      pending.saved?.();
      setMessage('Saved to the brew log.');
    } catch (error) {
      if (error instanceof RecipeRequestError && error.code === 'conflict') {
        setRetry(undefined);
        setFailure('This session changed elsewhere. Refresh the brew log and review the latest actions.');
      } else if (error instanceof RecipeRequestError && error.code === 'validation_error') {
        setRetry(undefined);
        setMessage(error.issues.map(issue => issue.message).join(' ') || 'Review this action.');
      } else {
        setRetry(pending);
        setFailure('Save unconfirmed. Retry the same action to check whether it was saved.');
      }
    } finally { onBusy(false); }
  }

  function record(command: BrewCommand, saved?: () => void) {
    if (!log || loading || failure || disabled || log.completed_at) return;
    void submit({ request: { command, event_id: newCreationId(), expected_count: log.events.length, confirmed: true }, saved });
  }

  const events = log?.events ?? [];
  const { times, done } = clocks(events);
  const closed = !!(row.completed_at || log?.completed_at);
  const blocked = disabled || loading || !!failure || closed;
  const title = (id: string) => source.steps.find(s => s.id === id)?.title ?? id;
  const active = source.steps.filter(s => times.has(s.id) && !times.get(s.id)?.finished);
  const remaining = source.steps.filter(s => !times.has(s.id));
  const finished = source.steps.filter(s => times.get(s.id)?.finished);
  const at = log?.completed_at ? Date.parse(log.completed_at) : now;

  return <section className="editor-form" aria-label="Brew dashboard">
    <div className="editor-actions">
      {log && !closed && <Button variant="secondary" onClick={() => document.getElementById('manual-readings')?.focus()}>Log reading or note</Button>}
      {log && <Button variant="secondary" onClick={() => document.getElementById('brew-log')?.focus()}>View log</Button>}
      <Button variant="secondary" disabled={disabled || loading || !!retry} onClick={() => setAttempt(n => n + 1)}>Refresh brew log</Button>
      {retry && <Button disabled={disabled} onClick={() => void submit(retry)}>Retry same action</Button>}
    </div>
    {loading && <p role="status">Loading brew log…</p>}
    {failure && <p role="alert">{failure}</p>}
    {message && <p role="status">{message}</p>}
    {log && <>
      <h2>{closed ? 'Session summary' : 'Brew steps'} · {finished.length} of {source.steps.length} finished</h2>
      {log.completed_at && !row.completed_at && <p role="alert">Session closed on another device. Return to the batch list.</p>}
      {!closed && <p>Confirm each start when it happens. A timer ending only raises a reminder on this screen.</p>}
      {!closed && !failure && remaining.some(s => s.anchor_step_id && times.has(s.anchor_step_id)) &&
        <Card className="content-card"><h3>Upcoming reminders</h3><ul>
          {remaining.flatMap(step => {
            const anchor = step.anchor_step_id && times.get(step.anchor_step_id);
            if (!anchor) return [];
            const due = anchor.start + (step.timing?.offset_seconds ?? 0) * 1000;
            return [{ step, seconds: Math.ceil((due - (anchor.paused ?? at)) / 1000), paused: !!anchor.paused }];
          }).sort((a, b) => a.seconds - b.seconds).map(({ step, seconds, paused }) =>
            <li key={step.id}>{step.title} · {seconds <= 0 ? 'Due' : (paused ? 'Paused · ' : 'In ') + timeText(seconds)}</li>)}
        </ul></Card>}
      {[...active, ...remaining, ...finished].map(step => {
        const id = step.id;
        const clock = times.get(id);
        const paused = !!clock?.paused;
        const running = clock && !clock.finished && !closed;
        const elapsed = clock ? Math.max(0, Math.floor(((clock.finished ?? clock.paused ?? at) - clock.start) / 1000)) : 0;
        const duration = step.timing?.duration_seconds;
        const anchor = step.anchor_step_id ? times.get(step.anchor_step_id) : undefined;
        const until = anchor ? Math.ceil((anchor.start + (step.timing?.offset_seconds ?? 0) * 1000 - (anchor.paused ?? at)) / 1000) : 0;
        const waits = step.dependencies.filter(dep => !times.get(dep)?.finished);
        const items: BrewCommand[] = [];
        plan.preparation?.portions.forEach((item, index) => {
          if (item.step_id === id) items.push({ action: 'addition', step_id: id, item_index: index });
        });
        plan.preparation?.transfers.forEach((item, index) => {
          if (item.step_id === id) items.push({ action: 'transfer', step_id: id, item_index: index });
        });
        const pending = items.filter(item => 'item_index' in item && !done.has(item.action + item.item_index));
        return <Card key={id} className="content-card editor-form">
          <h3>{step.title}</h3>
          <p>{step.instructions}</p>
          {clock && <p><Badge tone={running && !paused ? 'positive' : 'neutral'}>
            {clock.finished ? 'Finished' : closed ? 'Unfinished' : paused ? 'Paused' : 'In progress'}</Badge></p>}
          {clock && !failure && <p>Elapsed {timeText(elapsed)}{duration != null && ' · Remaining ' + timeText(Math.max(0, duration - elapsed))}</p>}
          {running && duration != null && elapsed >= duration && !failure && <strong role="status">Timer ended · Review {step.title}</strong>}
          {!clock && !closed && <>
            {duration != null && <p>Planned duration {timeText(duration)}</p>}
            {!!waits.length && <p>Finish first · {waits.map(title).join(', ')}</p>}
            {step.anchor_step_id && !failure && <p>{!anchor ? 'Waiting for ' + title(step.anchor_step_id) + ' to start' :
              until > 0 ? (anchor.paused ? 'Anchor paused · ' : 'Due in ') + timeText(until) : <strong role="status">Due now · {step.title}</strong>}</p>}
            <Button disabled={blocked || !!waits.length || !!step.anchor_step_id && (!anchor || until > 0)}
              onClick={() => record({ action: 'start_step', step_id: id })}>Confirm start of {step.title}</Button>
          </>}
          {items.map((item, index) => {
            const outstanding = pending.includes(item);
            const label = describe(item, plan, source);
            return outstanding && running ? <Button key={index} variant="secondary" disabled={blocked || paused}
              onClick={() => record(item)}>Confirm {item.action} · {label}</Button> :
              <p key={index}>{outstanding ? 'Planned' : 'Confirmed'} · {label}</p>;
          })}
          {running && <div className="editor-actions">
            <Button variant="secondary" disabled={blocked} onClick={() => record({ action: paused ? 'resume' : 'pause', step_id: id })}>
              {paused ? 'Resume' : 'Pause'} {step.title}</Button>
            <Button disabled={blocked || paused || !!pending.length} onClick={() => record({ action: 'finish_step', step_id: id })}>
              Confirm finish of {step.title}</Button>
          </div>}
        </Card>;
      })}
      {!closed && <BrewJournal plan={plan} disabled={blocked} record={record} />}
      <Card className="content-card"><h2 id="brew-log" tabIndex={-1}>Brew log</h2>
        {!events.length && <p>No steps or measurements recorded yet.</p>}
        <ol>{[...events].reverse().map(event => <li key={event.event_id}>
          <time dateTime={event.recorded_at}>{new Date(event.recorded_at).toLocaleString()}</time>
          {'step_id' in event && ' · ' + title(event.step_id)}
          {'item_index' in event && ' · Confirmed ' + event.action}
          {' · ' + describe(event, plan, source)}
        </li>)}</ol>
      </Card>
    </>}
  </section>;
}
