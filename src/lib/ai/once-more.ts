import { GenerationFailedError } from '@/lib/utils/errors';
import { failureFields } from './failure';

/**
 * One more try when the provider failed in a way that might not happen twice:
 * a server error, or no status at all (a dropped connection). Not a 4xx, which
 * would fail the same way again, nor once the caller has gone. A failed
 * generation costs the reader nothing, so the retry is ours to pay.
 */
export async function runOnceMore<T>(run: () => Promise<T>, signal?: AbortSignal): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (!(error instanceof GenerationFailedError) || signal?.aborted) throw error;
    const { status } = failureFields(error.cause);
    if (status !== undefined && status < 500) throw error;
    return run();
  }
}
