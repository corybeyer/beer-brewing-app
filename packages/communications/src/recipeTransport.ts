export interface FieldIssue { path: string; code: string; message: string }
export class RecipeRequestError extends Error {
  constructor(public code: string, message: string, public issues: FieldIssue[] = []) { super(message); }
}
export const endpoint = '/api/v1/recipe-drafts';
export const object = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
export const nullableText = (value: unknown) => value === null || typeof value === 'string';
export const positiveInteger = (value: unknown) => Number.isSafeInteger(value) && Number(value) > 0;
export const isFieldIssue = (issue: unknown): issue is FieldIssue =>
  object(issue) && typeof issue.path === 'string' && typeof issue.code === 'string' && typeof issue.message === 'string';

export async function request(path: string, signal: AbortSignal, method = 'GET', payload?: unknown): Promise<unknown> {
  try {
    const response = await fetch(path, { method, signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]),
      cache: 'no-store', credentials: 'same-origin', headers: { Accept: 'application/json',
        ...(payload === undefined ? {} : { 'Content-Type': 'application/json' }) },
      body: payload === undefined ? undefined : JSON.stringify(payload) });
    const value: unknown = await response.json();
    if (!response.ok) {
      if (object(value) && object(value.error) && typeof value.error.code === 'string' && typeof value.error.message === 'string') {
        const issues = Array.isArray(value.error.issues) ? value.error.issues.filter(isFieldIssue) : [];
        throw new RecipeRequestError(value.error.code, value.error.message, issues);
      }
      throw new RecipeRequestError('unavailable', 'Recipe storage is unavailable. Please retry.');
    }
    if (response.status !== 200 && response.status !== 201) throw new RecipeRequestError('invalid_response', 'The recipe service returned an unexpected response.');
    return value;
  } catch (error) {
    if (signal.aborted || error instanceof RecipeRequestError) throw error;
    throw new RecipeRequestError('unavailable', 'The request could not be completed. Your entered values are still here. Please retry.');
  }
}
