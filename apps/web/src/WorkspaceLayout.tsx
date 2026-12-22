import { useEffect, useState } from 'react'
import type { ReactNode } from 'react'
import { projects } from './data'
import { workspacePages, workspacePath } from './workspaceRoutes'
import { Brand, Icon } from './ui'

type WorkspaceLayoutProps = {
  module: string
  children: ReactNode
  onLogout: () => void
}

export default function WorkspaceLayout({ module, children, onLogout }: WorkspaceLayoutProps) {
  const [mobileNav, setMobileNav] = useState(false)
  const [notifications, setNotifications] = useState(false)
  const [profile, setProfile] = useState(false)
  const label = workspacePages.find(([path]) => path === module)?.[1] ?? 'Workspace'

  function closeOverlays() {
    setMobileNav(false)
    setNotifications(false)
    setProfile(false)
  }

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') closeOverlays()
    }

    window.addEventListener('hashchange', closeOverlays)
    window.addEventListener('keydown', onKeyDown)
    return () => {
      window.removeEventListener('hashchange', closeOverlays)
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [])

  return (
    <div className="app-shell">
      <a
        className="skip-link"
        href="#main-content"
        onClick={(event) => {
          event.preventDefault()
          document.getElementById('main-content')?.focus()
        }}
      >
        Skip to content
      </a>
      {mobileNav && (
        <button className="scrim" aria-label="Close navigation" onClick={() => setMobileNav(false)} />
      )}
      <aside className={'sidebar ' + (mobileNav ? 'open' : '')} id="workspace-navigation">
        <Brand />
        <nav className="sidebar-content" aria-label="Workspace navigation">
          {workspacePages.map(([path, title, icon]) => (
            <a
              key={path}
              href={'#/' + path}
              onClick={() => setMobileNav(false)}
              aria-current={module === path ? 'page' : undefined}
            >
              <Icon name={icon} />
              <span>{title}</span>
              {module === path && <span className="active-dot" aria-hidden="true" />}
            </a>
          ))}
        </nav>
        <div className="sidebar-bottom">
          <div className="workspace-mark">
            <Icon name="building" size={18} />
          </div>
          <div>
            <strong>ReBuild Workspace</strong>
            <small>Construction Operations</small>
          </div>
        </div>
      </aside>
      <div className="workspace">
        <header className="topbar">
          <div className="breadcrumb">
            <button
              className="icon-button menu-button"
              aria-label="Toggle navigation"
              aria-controls="workspace-navigation"
              aria-expanded={mobileNav}
              onClick={() => setMobileNav(!mobileNav)}
            >
              <Icon name="menu" />
            </button>
            <span>Workspace</span>
            <Icon name="chevron" size={14} />
            <strong>{label}</strong>
          </div>
          <div className="top-actions">
            <div className="popover-wrap">
              <button
                className="icon-button notice-button"
                aria-label="Notifications"
                aria-expanded={notifications}
                onClick={() => {
                  setNotifications(!notifications)
                  setProfile(false)
                }}
              >
                <Icon name="bell" />
                <i />
              </button>
              {notifications && (
                <div className="popover">
                  <strong>Notifications</strong>
                  <a href={'#' + workspacePath('/predictive/anomalies')} onClick={closeOverlays}>
                    Review the stock-issue spike at {projects[0]} <Icon name="chevron" size={14} />
                  </a>
                  <a href={'#' + workspacePath('/procurement/orders')} onClick={closeOverlays}>
                    View pending purchase orders <Icon name="chevron" size={14} />
                  </a>
                </div>
              )}
            </div>
            <div className="top-divider" />
            <div className="popover-wrap">
              <button
                className="profile-button"
                aria-label="Account menu"
                aria-expanded={profile}
                onClick={() => {
                  setProfile(!profile)
                  setNotifications(false)
                }}
              >
                <span className="avatar">JA</span>
                <span className="profile-text">
                  <strong>Jana A.</strong>
                  <small>Project Manager</small>
                </span>
                <Icon name="down" size={14} />
              </button>
              {profile && (
                <div className="popover">
                  <button onClick={onLogout}>
                    <Icon name="logout" size={17} /> Log out
                  </button>
                </div>
              )}
            </div>
          </div>
        </header>
        <main id="main-content" tabIndex={-1} className="main">
          <p className="demo-note">
            Demo workspace. Projects, suppliers, prices, and operating records are fictional.
          </p>
          {children}
        </main>
      </div>
    </div>
  )
}
