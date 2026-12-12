import { useEffect, useRef, useState } from 'react';
import { Button, Card } from '@brewery/ui';
import { checkPublication, RecipeRequestError,
  type PublicationCheck, type RecipeOverview } from '@brewery/communications/recipes';

type Props = { draft: RecipeOverview; unsaved: boolean; disabled: boolean; onReload: () => void };

export function RecipePublicationCheck({ draft, unsaved, disabled, onReload }: Props) {
  const controller = useRef<AbortController | null>(null);
  const [result, setResult] = useState<PublicationCheck | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<'conflict' | 'unavailable' | null>(null);

  useEffect(() => () => controller.current?.abort(), []);

  async function check() {
    controller.current?.abort();
    const request = new AbortController();
    controller.current = request;
    setBusy(true); setError(null); setResult(null);
    try {
      const report = await checkPublication(draft, request.signal);
      if (!request.signal.aborted) setResult(report);
    } catch (failure) {
      if (!request.signal.aborted) {
        const stale = failure instanceof RecipeRequestError && failure.code === 'conflict';
        setError(stale ? 'conflict' : 'unavailable');
      }
    } finally {
      if (!request.signal.aborted) setBusy(false);
    }
  }

  return <Card className="content-card recipe-form" aria-label="Recipe publication check" aria-busy={busy}>
    <h2>Publication check</h2>
    {unsaved && <p>Save your draft changes before checking.</p>}
    <Button variant="secondary" busy={busy} disabled={disabled || unsaved || busy || error === 'conflict'} onClick={() => void check()}>
      {busy ? 'Checking draft…' : 'Check draft for publication'}
    </Button>
    {!unsaved && !disabled && error === 'conflict' && <>
      <p role="alert">This draft changed elsewhere. Reload the draft before checking again.</p>
      <Button variant="secondary" onClick={onReload}>Reload saved draft</Button>
    </>}
    {!unsaved && !disabled && error === 'unavailable' && <p role="alert">The publication check could not be completed. Please retry.</p>}
    {!unsaved && !disabled && result && <>
      <p role="status">{result.checks_pass ? 'All draft checks passed.' : 'Complete these draft fields.'}</p>
      {!result.checks_pass && <ul>{result.issues.map((issue, index) =>
        <li key={`${issue.path}-${issue.code}-${index}`}>{issue.message}</li>)}</ul>}
    </>}
  </Card>;
}
