import { useEffect, useState } from 'react'
import { api } from './api'
import { deviceSubscription, disconnectDevicePush } from './device-push'
import { Failure } from './components'
import { useMutation, useQuery, type Access } from './project-hooks'
import { workspaceFor } from './workspace-routing'
import './notifications.css'

type Inbox = { unread: number; hasMore: boolean; items: {
  id: string; message: string; href: string | null; createdAt: string; readAt: string | null
}[] }

export default function NotificationBell({ access, workspaces }: { access: Access; workspaces: string[] }) {
  const [opened, setOpened] = useState(() => new URLSearchParams(location.search).get('notifications') === '1')
  const [revision, refresh] = useState(0)
  const [page, setPage] = useState(1)
  const [pushEnabled, setPushEnabled] = useState(false)
  const [feedback, setFeedback] = useState<string>()
  const [busy, setBusy] = useState(false)
  const result = useQuery<Inbox>(access, '/notifications?page=' + page, revision, { keepDataOnRefresh: true })
  const config = useQuery<{ publicKey: string | null }>(access, opened ? '/notifications/push/config' : undefined)
  const mutation = useMutation(access)
  useEffect(() => {
    const timer = window.setInterval(() => refresh(value => value + 1), 10_000)
    return () => window.clearInterval(timer)
  }, [])
  useEffect(() => {
    let active = true
    if (opened) void deviceSubscription().then(current => { if (active) setPushEnabled(!!current) }).catch(() => undefined)
    return () => { active = false }
  }, [opened])

  async function togglePush() {
    setFeedback(undefined)
    setBusy(true)
    try {
      if (pushEnabled) {
        await disconnectDevicePush(access.session)
        setPushEnabled(false)
        return
      }
      const key = config?.data?.publicKey
      if (!key || !window.isSecureContext || !('Notification' in window) || !('PushManager' in window)) {
        setFeedback('Device alerts are unavailable in this browser or deployment.')
        return
      }
      const permission = await Notification.requestPermission()
      if (permission !== 'granted') { setFeedback('Device alert permission was denied.'); return }
      await navigator.serviceWorker.register('/rebuild-push.js')
      const registration = await navigator.serviceWorker.ready
      const base64 = key.replace(/-/g, '+').replace(/_/g, '/')
      const applicationServerKey = Uint8Array.from(atob(base64), letter => letter.charCodeAt(0))
      const current = await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey })
      try {
        await api('/notifications/push/subscriptions', access.session, { method: 'POST', body: JSON.stringify(current) })
      } catch (error) {
        await current.unsubscribe()
        throw error
      }
      setPushEnabled(true)
    } catch (error) {
      setFeedback(error instanceof Error ? error.message : 'Device alerts could not be updated.')
    } finally {
      setBusy(false)
    }
  }

  return <div className="notification-control">
    <button type="button" aria-expanded={opened} aria-controls="rebuild-notifications" onClick={() => setOpened(!opened)}>
      <span aria-hidden="true" className="notification-icon" /> Notifications {result?.data?.unread ? <span className="notification-count">{result.data.unread}</span> : null}
    </button>
    {opened && <section id="rebuild-notifications" className="notification-panel" aria-label="Notifications">
      <header><h2>Notifications</h2><button onClick={() => setOpened(false)}>Close</button></header>
      <Failure error={result?.error ?? mutation.error} />
      <div className="notification-actions">
        <button disabled={mutation.busy || !result?.data?.unread} onClick={() =>
          void mutation.submit('/notifications/read-all', 'PATCH', undefined, () => refresh(value => value + 1))}>Mark all as read</button>
        <button disabled={busy || (!config?.data?.publicKey && !pushEnabled)} onClick={() => void togglePush()}>
          {pushEnabled ? 'Turn off device alerts' : 'Enable device alerts'}
        </button>
      </div>
      {feedback && <p role="status">{feedback}</p>}
      {config?.data && !config.data.publicKey && <small>Device alerts are unavailable on this deployment.</small>}
      {!result && <p role="status">Loading notifications…</p>}
      {result?.data?.items.length === 0 && <p>No notifications yet.</p>}
      <ul>{result?.data?.items.map(row => <li key={row.id} data-unread={!row.readAt}>
        {row.href && workspaces.includes(workspaceFor(row.href.split('?')[0])?.key ?? '')
          ? <a href={row.href}>{row.message}</a> : <span>{row.message}</span>}
        <small><time dateTime={row.createdAt}>{new Date(row.createdAt).toLocaleString()}</time>{!row.readAt ? ' · Unread' : ''}</small>
        {!row.readAt && <button disabled={mutation.busy} onClick={() => void mutation.submit(
          '/notifications/' + row.id + '/read', 'PATCH', undefined, () => refresh(value => value + 1))}>Mark as read</button>}
      </li>)}</ul>
      {page > 1 && <button onClick={() => setPage(page - 1)}>Newer</button>}
      {result?.data?.hasMore && <button onClick={() => setPage(page + 1)}>Older</button>}
    </section>}
  </div>
}
