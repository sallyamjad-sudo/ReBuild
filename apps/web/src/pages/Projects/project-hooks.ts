import { useEffect, useRef, useState } from 'react'
import { api, ApiError, type Session } from './api'

export type Access = { session: Session; expire: () => void }
type QueryResult<T> = {
  path: string
  session: Session
  revision: number
  data?: T
  error?: unknown
}

export function useQuery<T>(
  access: Access,
  path: string | undefined,
  revision = 0,
  {
    keepDataOnRefresh = false,
    retainDataOnTransientError = false,
    decode,
  }: { keepDataOnRefresh?: boolean; retainDataOnTransientError?: boolean; decode?: (payload: unknown) => T } = {},
) {
  const { session, expire } = access
  const [result, setResult] = useState<QueryResult<T>>()
  useEffect(() => {
    if (!path) return
    const abort = new AbortController()
    api<T>(path, session, { signal: abort.signal })
      .then((data) => (decode ? decode(data) : data))
      .then(
        (data) => {
          if (!abort.signal.aborted)
            setResult({ path, session, revision, data })
        },
        (error: unknown) => {
          if (abort.signal.aborted) return
          if (error instanceof ApiError && error.status === 401) expire()
          else setResult(previous => ({
            path, session, revision, error,
            data: retainDataOnTransientError && (!(error instanceof ApiError) || error.status >= 500) &&
              previous?.path === path && previous.session === session ? previous.data : undefined,
          }))
        },
      )
    return () => abort.abort()
  }, [revision, path, session, expire, decode, retainDataOnTransientError])
  if (result?.path !== path || result?.session !== session) return undefined
  if (
    result.revision === revision ||
    (keepDataOnRefresh && result.data !== undefined)
  ) {
    return result
  }
}

export function useMutation(access: Access) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<unknown>()
  const pending = useRef(false)
  async function submit<T>(
    path: string,
    method: string,
    body: unknown,
    onSuccess: (data: T) => void,
  ) {
    if (pending.current) return
    pending.current = true
    setBusy(true)
    setError(undefined)
    try {
      const data = await api<T>(path, access.session, {
        method,
        body: body === undefined ? undefined : JSON.stringify(body),
      })
      onSuccess(data)
    } catch (failure) {
      if (failure instanceof ApiError && failure.status === 401) access.expire()
      else setError(failure)
    } finally {
      setBusy(false)
      pending.current = false
    }
  }
  return { busy, error, submit }
}
