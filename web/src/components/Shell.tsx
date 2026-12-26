import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { api, qs, type ListResult } from '../lib/api';
import { useAuth } from '../lib/auth';
import { CommandPalette } from './CommandPalette';
import { Avatar, relativeTime } from './ui';
import { Icon, sectionIcon, screenIcon } from './Icon';
import { LayoutEditor } from './LayoutEditor';
import { HelpDesk } from './HelpDesk';
import { ApprovalsButton, ApprovalsDrawer, useWaitingApprovals } from './ApprovalsBell';
import { NavigationProvider, type BackTarget, type NavigationApi } from './Navigation';

interface Notification {
  id: string;
  type: string;
  title: string;
  body: string | null;
  link: string | null;
  isRead: boolean;
  createdAt: string;
}

export function Shell() {
  const { me, signOut } = useAuth();
  // The company's logo beside the wordmark (2026-11-19), so it is plain whose
  // G-CORE this is. Fetched with the bearer token; none set draws nothing.
  const logoPath = me?.company?.logoPath ?? null;
  const [logoUrl, setLogoUrl] = useState<string | null>(null);
  // Someone outside the company (2026-11-29): the shell draws only what their one screen needs.
  const outsider = !!me?.user.isExternal;
  const outsiderRef = useRef(outsider);
  outsiderRef.current = outsider;
  useEffect(() => {
    if (!logoPath) {
      setLogoUrl(null);
      return;
    }
    let live = true;
    let made: string | null = null;
    api
      .getBlob('/company/logo')
      .then((blob) => {
        if (!live) return;
        made = URL.createObjectURL(blob);
        setLogoUrl(made);
      })
      .catch(() => live && setLogoUrl(null));
    return () => {
      live = false;
      if (made) URL.revokeObjectURL(made);
    };
  }, [logoPath]);
  const location = useLocation();
  const navigate = useNavigate();
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [notifications, setNotifications] = useState<Notification[]>([]);
  const [unread, setUnread] = useState(me?.unread ?? 0);
  // What waits on the viewer's decision: its own icon beside the bell, read
  // live off the approval queue (an outside login has no queue to read).
  const [approvalsOpen, setApprovalsOpen] = useState(false);
  const waiting = useWaitingApprovals(!outsider);

  /*
    Collapsed to an icon rail, remembered per viewer.
    
    localStorage is the right home: it is a preference, not a record, and it
    failing is not worth an error. Read once, in the initialiser, so the
    sidebar never renders wide and then snaps narrow.
  */
  const [railed, setRailed] = useState(() => {
    try {
      return localStorage.getItem('gcore_nav_railed') === '1';
    } catch {
      return false;
    }
  });

  useEffect(() => {
    try {
      localStorage.setItem('gcore_nav_railed', railed ? '1' : '0');
    } catch {
      /* a preference that cannot be saved is still a preference */
    }
  }, [railed]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        if (outsiderRef.current) return;
        setPaletteOpen(true);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  /** Escape closes the notification drawer, as it does every other overlay. */
  useEffect(() => {
    if (!drawerOpen && !approvalsOpen) return;
    const close = () => {
      setDrawerOpen(false);
      setApprovalsOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close();
    };
    const onClick = (e: MouseEvent) => {
      const el = e.target as HTMLElement;
      if (!el.closest('.drawer') && !el.closest('.bell')) close();
    };
    window.addEventListener('keydown', onKey);
    document.addEventListener('mousedown', onClick);
    return () => {
      window.removeEventListener('keydown', onKey);
      document.removeEventListener('mousedown', onClick);
    };
  }, [drawerOpen, approvalsOpen]);

  /*
    The drawer pages through every notification, not only the newest 20
    (help ticket GT-HT-2026-0013: older unread ones could not be reached).
    "Unread" lists only those; "Load more" asks for the next page. The poll
    refreshes what is already shown (as many rows as were loaded), so a
    minute's tick never throws away the pages someone opened.
  */
  const NOTIF_PAGE = 20;
  const [notifView, setNotifView] = useState<'all' | 'unread'>('all');
  const [notifTotal, setNotifTotal] = useState(0);
  const [notifLoading, setNotifLoading] = useState(false);
  const shownRef = useRef(NOTIF_PAGE);
  const viewRef = useRef(notifView);
  viewRef.current = notifView;

  async function loadNotifications(view = viewRef.current, count = shownRef.current) {
    try {
      const res = await api.get<ListResult<Notification> & { unread: number }>(
        `/notifications${qs({ pageSize: count > 200 ? 1 : count, unread: view === 'unread' ? 'true' : undefined })}`,
      );
      if (view !== viewRef.current) return;
      // Past 200 shown (the API's page limit) only the counts are refreshed.
      if (count <= 200) setNotifications(res.rows);
      setNotifTotal(res.total);
      setUnread(res.unread);
    } catch {
      /* the bell is not worth an error banner */
    }
  }

  async function loadMoreNotifications() {
    setNotifLoading(true);
    try {
      const view = viewRef.current;
      const page = Math.floor(notifications.length / NOTIF_PAGE) + 1;
      const res = await api.get<ListResult<Notification> & { unread: number }>(
        `/notifications${qs({ pageSize: NOTIF_PAGE, page, unread: view === 'unread' ? 'true' : undefined })}`,
      );
      if (view !== viewRef.current) return;
      setNotifications((list) => {
        const seen = new Set(list.map((n) => n.id));
        const next = [...list, ...res.rows.filter((n) => !seen.has(n.id))];
        shownRef.current = Math.max(NOTIF_PAGE, next.length);
        return next;
      });
      setNotifTotal(res.total);
      setUnread(res.unread);
    } catch {
      /* the bell is not worth an error banner */
    } finally {
      setNotifLoading(false);
    }
  }

  function switchNotifView(view: 'all' | 'unread') {
    if (view === notifView) return;
    viewRef.current = view;
    setNotifView(view);
    shownRef.current = NOTIF_PAGE;
    setNotifications([]);
    void loadNotifications(view, NOTIF_PAGE);
  }

  useEffect(() => {
    void loadNotifications();
    const timer = setInterval(() => void loadNotifications(), 60_000);
    return () => clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function openNotification(n: Notification) {
    setDrawerOpen(false);
    if (!n.isRead) {
      setUnread((u) => Math.max(0, u - 1));
      setNotifications((list) => list.map((x) => (x.id === n.id ? { ...x, isRead: true } : x)));
      try {
        await api.post(`/notifications/${n.id}/read`);
      } catch {
        /* the navigation matters more than the read receipt */
      }
    }
    if (n.link) navigate(n.link);
  }

  // The active module drives the sidebar — the shell shows one division's
  // menu at a time rather than every screen in the business at once.
  const activeModule =
    me?.menu.find((m) =>
      m.submodules.some((s) => location.pathname === s.path || location.pathname.startsWith(`${s.path}/`)),
    ) ?? null;

  /**
   * Exactly one menu entry is highlighted: the one whose path matches the URL
   * most specifically.
   *
   * A module's dashboard sits at the module root — /g-hr, /g-chain — so a plain
   * prefix test lights it up on every screen in that module. Longest match
   * wins, and where two entries share a path (Employees and Employee Pay Rates)
   * the first one does, so a single entry is ever active.
   */
  // Both are permission-driven: menuFor() only returns a module this person
  // can open, so the absence of an entry is the absence of the button.
  const insights = me?.menu.find((m) => m.key === 'insights');
  const admin = me?.menu.find((m) => m.key === 'admin');

  const activeSub = (() => {
    if (!activeModule) return null;
    let best: { key: string; length: number; path: string; label: string } | null = null;
    for (const sub of activeModule.submodules) {
      const matches =
        location.pathname === sub.path || location.pathname.startsWith(`${sub.path}/`);
      if (matches && (!best || sub.path.length > best.length)) {
        best = { key: sub.key, length: sub.path.length, path: sub.path, label: sub.label };
      }
    }
    return best;
  })();
  const activeKey = activeSub?.key ?? null;

  /*
    Anywhere deeper than the menu entry it belongs to — a record, a new form —
    gets one way back to that entry's list. Drawn here, once, so every screen
    has it and no screen draws its own.
  */
  const backTo =
    activeSub && location.pathname.startsWith(`${activeSub.path}/`) ? activeSub : null;

  /*
    A page may name a better way back than its menu entry's list — an editor
    goes back to its record, a progress report to its project — through
    `useBackLink` (components/Navigation.tsx). The latest one set wins.
  */
  const [backOverrides, setBackOverrides] = useState<{ owner: string; target: BackTarget }[]>([]);
  /* Pages holding unsaved changes (`useUnsavedChanges`), and the link a person
     clicked while one did — held until they choose to leave or stay. */
  const dirtyOwners = useRef(new Set<string>());
  const [pendingHref, setPendingHref] = useState<string | null>(null);

  const navApi = useMemo<NavigationApi>(
    () => ({
      setBack: (owner, target) =>
        setBackOverrides((list) => {
          const rest = list.filter((o) => o.owner !== owner);
          return target ? [...rest, { owner, target }] : rest;
        }),
      setDirty: (owner, dirty) => {
        if (dirty) dirtyOwners.current.add(owner);
        else dirtyOwners.current.delete(owner);
      },
    }),
    [],
  );

  // A link clicked anywhere in the app while a page holds unsaved changes is
  // stopped before the router sees it (capture phase, on the document) and
  // asked about in the leave bar. New tabs, downloads and hash links pass.
  useEffect(() => {
    const onClick = (e: MouseEvent) => {
      if (dirtyOwners.current.size === 0) return;
      if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      const anchor = (e.target as Element | null)?.closest?.('a[href]') as HTMLAnchorElement | null;
      if (!anchor || anchor.target === '_blank' || anchor.hasAttribute('download')) return;
      const href = anchor.getAttribute('href') ?? '';
      if (!href.startsWith('/') || href.startsWith('//')) return;
      if (href === location.pathname + location.search) return;
      e.preventDefault();
      e.stopPropagation();
      setPendingHref(href);
    };
    document.addEventListener('click', onClick, true);
    return () => document.removeEventListener('click', onClick, true);
  }, [location.pathname, location.search]);

  // Moving on by any other way (a save that navigates) drops the question.
  useEffect(() => {
    setPendingHref(null);
  }, [location.pathname]);

  const back = backOverrides.length ? backOverrides[backOverrides.length - 1].target : backTo ? { to: backTo.path, label: backTo.label } : null;
  const backLink = back && (
    <div className="back-row">
      <Link className="btn btn-sm back-link" to={back.to}>
        ← Back to {back.label}
      </Link>
    </div>
  );


  /**
   * The sidebar, cut into the headings the registry declares.
   *
   * G-OPS carries twenty-three screens spanning sales, delivery and
   * aftermarket. Flat, nothing told you which was which. Order comes from the
   * registry, not from sorting — the registry order is the order somebody
   * works in — and a module that declares no groups (Insights, with six
   * entries) falls through to a single unlabelled run, exactly as before.
   */
  const navGroups = (() => {
    if (!activeModule) return [];
    const out: { name: string | null; items: typeof activeModule.submodules }[] = [];
    for (const sub of activeModule.submodules) {
      if (sub.hidden) continue;
      const name = sub.group ?? null;
      // Merged by name rather than by adjacency. G-OPS lists Costing after the
      // delivery screens, which as a run-length grouping produced a second
      // "Sales" heading further down the menu. A group appears once, where its
      // first member appears, and no future registry ordering can split it.
      const existing = out.find((g) => g.name === name);
      if (existing) existing.items.push(sub);
      else out.push({ name, items: [sub] });
    }
    // One heading over the whole list is a label, not a grouping.
    return out.length === 1 ? [{ name: null, items: out[0].items }] : out;
  })();

  /**
   * Two levels of menu, not one list of twenty-three.
   *
   * The sidebar carries the module's SECTIONS — Sales, Delivery, Aftermarket —
   * and the section you are in opens its screens on a second line across the
   * top. Twenty-three entries down the left was the whole menu shouting at
   * once; this shows you four choices, and then six.
   *
   * A module that declares no sections (Insights, six entries) keeps the flat
   * sidebar and grows no second line — two levels over six items would be
   * ceremony.
   */
  const sectioned = navGroups.length > 1 && navGroups.every((g) => g.name);

  const activeGroup = sectioned
    ? // A hidden screen (a project register) lists in no group, so its page
      // opens the section it is declared under rather than the first one.
      (navGroups.find((g) => g.items.some((s) => s.key === activeKey)) ??
      navGroups.find((g) => g.name === activeModule?.submodules.find((s) => s.key === activeKey)?.group) ??
      navGroups[0])
    : null;

  /** Where a section's name points: its first screen. A group is made around its first member, so it always has one. */
  const sectionTarget = (group: (typeof navGroups)[number]) => group.items[0].path;

  /*
    Daylight everywhere except the launcher. The launcher is the product's
    identity — black, neon, the animated marks — and was explicitly to be
    kept; every screen you reach FROM it is a working surface, and a working
    surface is easier to read in daylight.
  */
  const day = location.pathname !== '/';

  /*
    The theme goes on <html>, not on the shell div.

    On the shell it cannot reach <body>, so the page behind a short sidebar
    stayed black while everything in front of it turned white — and a selector
    written `[data-theme] .shell` never matches the .shell that carries the
    attribute in the first place.
  */
  useEffect(() => {
    const root = document.documentElement;
    if (day) root.setAttribute('data-theme', 'day');
    else root.removeAttribute('data-theme');
    return () => root.removeAttribute('data-theme');
  }, [day]);

  return (
    <div className="shell">
      {/* First in the tab order, and the only way past a 23-item menu without
          twenty-three presses of Tab. */}
      <a className="skip-link" href="#content">
        Skip to content
      </a>

      <header className="topbar">
        <Link to="/" className="topbar-brand">
          G-CORE
          {logoUrl && <img className="topbar-logo" src={logoUrl} alt={me?.company?.name ?? 'Company logo'} />}
        </Link>
        {activeModule && (
          <span className="badge" style={{ letterSpacing: '0.06em' }}>
            {activeModule.label}
          </span>
        )}

        <div className="topbar-spacer" />

        {/* Insights and Admin live up here rather than on the launcher grid:
            they are places you go occasionally, and giving them equal weight to
            the four divisions somebody works in every day would misrepresent
            how the business is shaped. Each appears only if the menu says this
            person may open it. */}
        {insights && (
          <Link
            to="/insights"
            className={`topbar-link${location.pathname.startsWith('/insights') ? ' active' : ''}`}
          >
            Insights
          </Link>
        )}
        {admin && (
          <Link
            to={admin.submodules[0]?.path ?? '/admin/users'}
            className={`topbar-link${location.pathname.startsWith('/admin') ? ' active' : ''}`}
          >
            Admin
          </Link>
        )}

        {/* An outside login has one screen: nothing to search, and no ticket to raise. */}
        {!outsider && (
          <button className="search-trigger" onClick={() => setPaletteOpen(true)}>
            <Icon name="search" size={16} />
            <span className="label">Search everything</span>
            <div style={{ flex: 1 }} />
            <span className="kbd">Ctrl K</span>
          </button>
        )}

        <span id="layout-launch" className="layout-launch" />

        {!outsider && (
          <ApprovalsButton
            count={waiting.rows.length}
            open={approvalsOpen}
            onToggle={() => {
              setDrawerOpen(false);
              setApprovalsOpen((o) => {
                // Opening it reads the queue again: the list is never a minute old.
                if (!o) waiting.reload();
                return !o;
              });
            }}
          />
        )}

        <button
          className="bell"
          onClick={() => {
            setApprovalsOpen(false);
            setDrawerOpen((d) => !d);
          }}
          aria-expanded={drawerOpen}
          aria-label={unread > 0 ? `Notifications, ${unread} unread` : 'Notifications'}
        >
          <Icon name="bell" size={20} />
          {unread > 0 && (
            <span className="bell-dot" aria-hidden="true">
              {unread > 99 ? '99+' : unread}
            </span>
          )}
        </button>

        <button className="avatar-btn" onClick={() => navigate('/account')} title={me?.user.name}>
          <Avatar name={me?.user.name ?? '?'} photoId={me?.user.photoPath} />
        </button>

        {!outsider && <HelpDesk />}

        <button className="btn btn-ghost btn-sm" onClick={signOut}>
          Sign out
        </button>
      </header>

      {approvalsOpen && (
        <ApprovalsDrawer
          rows={waiting.rows}
          loaded={waiting.loaded}
          onOpen={(row) => {
            setApprovalsOpen(false);
            navigate(row.link ?? '/my-work');
          }}
          onSeeAll={() => {
            setApprovalsOpen(false);
            navigate('/my-work');
          }}
        />
      )}

      {drawerOpen && (
        <div className="drawer">
          <div className="modal-head">
            <h3>Notifications</h3>
            <button
              className="btn btn-ghost btn-sm"
              onClick={async () => {
                await api.post('/notifications/read-all');
                await loadNotifications();
              }}
            >
              Mark all read
            </button>
          </div>
          <div className="notif-bar">
            <div className="scope-switch" role="group" aria-label="Show">
              <button
                type="button"
                className={notifView === 'all' ? 'active' : ''}
                aria-pressed={notifView === 'all'}
                onClick={() => switchNotifView('all')}
              >
                All
              </button>
              <button
                type="button"
                className={notifView === 'unread' ? 'active' : ''}
                aria-pressed={notifView === 'unread'}
                onClick={() => switchNotifView('unread')}
              >
                Unread{unread > 0 ? ` (${unread})` : ''}
              </button>
            </div>
            <span className="notif-count">
              {notifications.length} of {notifTotal}
            </span>
          </div>
          {notifications.length === 0 ? (
            <div className="empty" style={{ padding: 'var(--s-7)' }}>
              {notifView === 'unread' ? 'Nothing unread' : 'Nothing yet'}
            </div>
          ) : (
            notifications.map((n) => (
              // A notification is the fastest route to a document waiting on
              // you, and it was reachable by mouse only.
              <button
                type="button"
                key={n.id}
                className={`notif${n.isRead ? '' : ' unread'}`}
                onClick={() => void openNotification(n)}
              >
                <div className="title">
                  {!n.isRead && <span className="visually-hidden">Unread: </span>}
                  {n.title}
                </div>
                <div className="meta">
                  {n.body ? `${n.body} · ` : ''}
                  {relativeTime(n.createdAt)}
                </div>
              </button>
            ))
          )}
          {notifications.length < notifTotal && (
            <div className="notif-more">
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                disabled={notifLoading}
                onClick={() => void loadMoreNotifications()}
              >
                {notifLoading ? 'Loading…' : `Load more (${notifTotal - notifications.length} older)`}
              </button>
            </div>
          )}
        </div>
      )}

      {/*
        The bars under the top bar. One sticky wrapper rather than two, so the
        second one does not have to know how tall the first one is.

        On a wide screen the sections live in the sidebar, so only the screen
        line shows here. On a narrow screen the sidebar is gone, so the section
        line appears too and the pair replaces it entirely — a service engineer
        on a tablet can still reach every screen without the launcher or Ctrl+K.
      */}
      {activeModule && (
        <div className="nav-bars">
          <nav className="module-strip" aria-label={`${activeModule.label} sections`}>
            {sectioned
              ? navGroups.map((group) => {
                  const active = group === activeGroup;
                  return (
                    <Link
                      key={group.name}
                      to={sectionTarget(group)}
                      className={`strip-item${active ? ' active' : ''}`}
                      aria-current={active ? 'true' : undefined}
                    >
                      {group.name}
                    </Link>
                  );
                })
              : activeModule.submodules.filter((sub) => !sub.hidden).map((sub) => {
                  const active = sub.key === activeKey;
                  return (
                    <Link
                      key={sub.key}
                      to={sub.path}
                      className={`strip-item${active ? ' active' : ''}`}
                      aria-current={active ? 'page' : undefined}
                    >
                      {sub.label}
                    </Link>
                  );
                })}
          </nav>

        </div>
      )}

      <div className="shell-body">
        {activeModule && (
          <nav
            className={`sidebar${sectioned ? ' sidebar-sections' : ''}${railed ? ' railed' : ''}`}
            aria-label={sectioned ? `${activeModule.label} sections` : `${activeModule.label} menu`}
          >
            <div className="sidebar-head">
              <span className="sidebar-title">{activeModule.label}</span>
              {/*
                aria-expanded describes the nav, not the button, so a screen
                reader is told what the control does rather than what it is.
              */}
              <button
                type="button"
                className="rail-toggle"
                onClick={() => setRailed((r) => !r)}
                aria-expanded={!railed}
                aria-label={railed ? 'Expand the menu' : 'Collapse the menu to icons'}
                title={railed ? 'Expand the menu' : 'Collapse the menu to icons'}
              >
                <Icon name="panel" size={16} />
              </button>
            </div>

            {/*
              Sections, not screens. Picking one opens its screens on the second
              line at the top; the left stays four or five choices long however
              many screens the module has behind them.
            */}
            {sectioned
              ? navGroups.map((group) => {
                  const active = group === activeGroup;
                  const screens = group.items.length;
                  return (
                    <Link
                      key={group.name}
                      to={sectionTarget(group)}
                      className={`nav-item${active ? ' active' : ''}`}
                      aria-current={active ? 'true' : undefined}
                      // The title is the only name a railed item has on screen,
                      // and aria-label is the only one it has to a reader.
                      title={group.name ?? ''}
                      aria-label={railed ? `${group.name} — ${screens} screen${screens === 1 ? '' : 's'}` : undefined}
                    >
                      <Icon name={sectionIcon(group.name)} size={17} />
                      <span className="nav-label">{group.name}</span>
                      {/* No count of screens beside the name (2026-11-18, the owner's call). */}
                    </Link>
                  );
                })
              : navGroups.map((group, i) => (
              <div key={group.name ?? `g${i}`}>
                {group.name && <div className="nav-group">{group.name}</div>}
                {group.items.map((sub) => {
                  const active = sub.key === activeKey;
                  return (
                    <Link
                      key={sub.key}
                      to={sub.path}
                      className={`nav-item${active ? ' active' : ''}`}
                      // Announces the current page to a screen reader, which
                      // the magenta bar only ever said to people who can see it.
                      aria-current={active ? 'page' : undefined}
                      // The label is the tooltip when the rail is collapsed to icons.
                      title={sub.label}
                    >
                      <Icon name={screenIcon(activeModule?.key, sub.key)} size={17} />
                      <span className="nav-label">{sub.label}</span>
                    </Link>
                  );
                })}
              </div>
                ))}
          </nav>
        )}

        {/*
          The second line sits in the SAME column as the page, not above the
          whole shell — so it starts level with the sidebar rather than pushing
          it down. Sections on the left, that section's screens across the top
          of the page they belong to.
        */}
        <div className="content-col">
          {/* The second line: the screens inside the section you are in. */}
        {sectioned && activeGroup && (
          <nav className="sub-nav" aria-label={`${activeGroup.name} menu`}>
            {activeGroup.items.map((sub) => {
              const active = sub.key === activeKey;
              return (
                <Link
                  key={sub.key}
                  to={sub.path}
                  className={`sub-nav-item${active ? ' active' : ''}`}
                  aria-current={active ? 'page' : undefined}
                >
                  {sub.label}
                </Link>
              );
            })}
          </nav>
        )}

          {/*
            data-route is what scopes a layout edit to the screen it was made
            on. Without it a nudge to "the second card in the first panel"
            would follow you onto every other page that happens to have one.
          */}
          <main className="content" id="content" tabIndex={-1} data-route={location.pathname}>
            <NavigationProvider value={navApi}>
              {backLink}
              <Outlet />
            </NavigationProvider>
          </main>
          {pendingHref && (
            <div className="leave-bar" role="alertdialog" aria-label="Unsaved changes">
              <span>You have changes that are not saved.</span>
              <button
                type="button"
                className="btn btn-sm btn-danger"
                onClick={() => {
                  const to = pendingHref;
                  dirtyOwners.current.clear();
                  setPendingHref(null);
                  navigate(to);
                }}
              >
                Leave without saving
              </button>
              <button type="button" className="btn btn-sm" autoFocus onClick={() => setPendingHref(null)}>
                Keep editing
              </button>
            </div>
          )}

          <LayoutEditor />
        </div>
      </div>

      {paletteOpen && <CommandPalette onClose={() => setPaletteOpen(false)} />}
    </div>
  );
}
