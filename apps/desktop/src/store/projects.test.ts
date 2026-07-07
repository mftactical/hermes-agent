import { beforeEach, describe, expect, it, vi } from 'vitest'

import { $sidebarAgentsGrouped } from '@/store/layout'

import {
  $activeProjectId,
  $projects,
  $projectScope,
  $projectsRpcAvailable,
  $projectTree,
  $worktreeRefreshToken,
  ALL_PROJECTS,
  archiveProject,
  createProject,
  enterProject,
  exitProjectScope,
  openProjectCreate,
  pickProjectFolder,
  projectIdForCwd,
  refreshProjects,
  refreshWorktrees,
  removeProjectFolder,
  setProjectPrimaryFolder
} from './projects'

vi.mock('@/i18n', () => ({
  translateNow: (key: string) => key
}))

vi.mock('@/store/notifications', () => ({
  notify: vi.fn()
}))

vi.mock('@/lib/desktop-fs', () => ({
  desktopDefaultCwd: vi.fn(),
  isDesktopFsRemoteMode: vi.fn(),
  selectDesktopPaths: vi.fn(),
  writeDesktopFileText: vi.fn()
}))

vi.mock('@/store/gateway', () => ({
  activeGateway: vi.fn(),
  ensureActiveGatewayOpen: vi.fn()
}))

const fs = await import('@/lib/desktop-fs')
const desktopDefaultCwd = vi.mocked(fs.desktopDefaultCwd)
const isDesktopFsRemoteMode = vi.mocked(fs.isDesktopFsRemoteMode)
const selectDesktopPaths = vi.mocked(fs.selectDesktopPaths)

const gw = await import('@/store/gateway')
const activeGateway = vi.mocked(gw.activeGateway)
const notifications = await import('@/store/notifications')
const notify = vi.mocked(notifications.notify)

describe('project scope', () => {
  beforeEach(() => {
    window.localStorage.clear()
    $projectScope.set(ALL_PROJECTS)
  })

  it('defaults to ALL_PROJECTS', () => {
    expect($projectScope.get()).toBe(ALL_PROJECTS)
  })

  it('enterProject scopes the sidebar to the project id', () => {
    // setActiveProject fires best-effort (no gateway in test → it rejects and is
    // swallowed); the synchronous scope change is what matters here.
    enterProject('p_123')
    expect($projectScope.get()).toBe('p_123')
  })

  it('exitProjectScope returns to the overview', () => {
    enterProject('p_123')
    exitProjectScope()
    expect($projectScope.get()).toBe(ALL_PROJECTS)
  })

  it('entering the synthetic No-project bucket still scopes (no active pin)', () => {
    enterProject('__no_project__')
    expect($projectScope.get()).toBe('__no_project__')
  })

  it('persists the scope to localStorage', () => {
    enterProject('p_abc')
    expect(window.localStorage.getItem('hermes.desktop.projectScope')).toBe('p_abc')
  })
})

describe('worktree refresh', () => {
  it('refreshWorktrees bumps the probe token so useRepoWorktreeMap refetches', () => {
    const before = $worktreeRefreshToken.get()
    refreshWorktrees()
    expect($worktreeRefreshToken.get()).toBe(before + 1)
  })
})

describe('projectIdForCwd', () => {
  beforeEach(() => {
    $projectTree.set([])
  })

  it('matches child paths under a Windows project folder', () => {
    $projectTree.set([
      {
        id: 'p_accounting',
        label: 'Accounting',
        path: 'C:\\accounting_software_mf',
        repos: [],
        sessionCount: 0
      }
    ])

    expect(projectIdForCwd('C:\\accounting_software_mf\\src')).toBe('p_accounting')
    expect(projectIdForCwd('C:\\accounting_software_mf_extra')).toBeNull()
  })
})

describe('pickProjectFolder', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('uses the remote-aware directory picker locally', async () => {
    isDesktopFsRemoteMode.mockReturnValue(false)
    selectDesktopPaths.mockResolvedValue(['/local/repo'])

    await expect(pickProjectFolder()).resolves.toBe('/local/repo')
    expect(selectDesktopPaths).toHaveBeenCalledWith({ defaultPath: undefined, directories: true, multiple: false })
  })

  it('seeds the picker with the backend cwd on a remote gateway', async () => {
    isDesktopFsRemoteMode.mockReturnValue(true)
    desktopDefaultCwd.mockResolvedValue({ branch: 'main', cwd: '/backend/work' })
    selectDesktopPaths.mockResolvedValue(['/backend/work/repo'])

    await expect(pickProjectFolder()).resolves.toBe('/backend/work/repo')
    expect(selectDesktopPaths).toHaveBeenCalledWith({
      defaultPath: '/backend/work',
      directories: true,
      multiple: false
    })
  })

  it('returns null when the picker is cancelled (empty selection)', async () => {
    isDesktopFsRemoteMode.mockReturnValue(false)
    selectDesktopPaths.mockResolvedValue([])

    await expect(pickProjectFolder()).resolves.toBeNull()
  })
})

describe('createProject', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    $sidebarAgentsGrouped.set(false)
    $activeProjectId.set(null)
    $projectsRpcAvailable.set(null)
  })

  it('creates the project and flips into the grouped view so a blank slate shows it', async () => {
    const created = { folders: [], id: 'p_new', name: 'Demo', primary_path: '/srv/demo' }

    const request = vi.fn(async (method: string) => {
      if (method === 'projects.create') {
        return { project: created }
      }

      // Reconcile (fire-and-forget) re-reads list + tree; echo the project back
      // so the optimistic state survives instead of being wiped to empty.
      return { active_id: 'p_new', projects: [created], scoped_session_ids: [] }
    })

    activeGateway.mockReturnValue({ connectionState: 'open', request } as never)

    const result = await createProject({ folders: ['/srv/demo'], name: 'Demo', use: true })

    expect(result).toEqual(created)
    expect(request).toHaveBeenCalledWith('projects.create', expect.objectContaining({ name: 'Demo' }))
    expect($sidebarAgentsGrouped.get()).toBe(true)
    expect($activeProjectId.get()).toBe('p_new')
  })

  it('marks the backend stale and surfaces a friendly error when projects.create is missing', async () => {
    activeGateway.mockReturnValue({
      connectionState: 'open',
      request: vi.fn().mockRejectedValue(new Error('unknown method: projects.create'))
    } as never)

    await expect(createProject({ folders: ['/srv/demo'], name: 'Demo' })).rejects.toThrow(
      'sidebar.projects.staleBackend'
    )
    expect($projectsRpcAvailable.get()).toBe(false)
  })
})

describe('project management actions', () => {
  const project = {
    archived: false,
    board_slug: null,
    color: null,
    created_at: 0,
    description: null,
    folders: [
      { added_at: 0, is_primary: true, label: null, path: '/srv/demo' },
      { added_at: 1, is_primary: false, label: null, path: '/srv/extra' }
    ],
    icon: null,
    id: 'p_demo',
    name: 'Demo',
    primary_path: '/srv/demo',
    slug: 'demo'
  }

  beforeEach(() => {
    vi.clearAllMocks()
    $activeProjectId.set('p_demo')
    $projects.set([project])
    $projectTree.set([{ id: 'p_demo', label: 'Demo', path: '/srv/demo', repos: [], sessionCount: 0 }])
  })

  it('sets a project folder as primary through the gateway', async () => {
    const request = vi.fn(async (method: string) => {
      if (method === 'projects.tree') {
        return { active_id: 'p_demo', projects: $projectTree.get(), scoped_session_ids: [] }
      }

      return { active_id: 'p_demo', project, projects: $projects.get() }
    })

    activeGateway.mockReturnValue({ connectionState: 'open', request } as never)

    await setProjectPrimaryFolder('p_demo', '/srv/extra')

    expect(request).toHaveBeenCalledWith('projects.set_primary', { id: 'p_demo', path: '/srv/extra' })
    expect($projects.get()[0].primary_path).toBe('/srv/extra')
    expect($projects.get()[0].folders.find(folder => folder.path === '/srv/extra')?.is_primary).toBe(true)
    expect($projectTree.get()[0].path).toBe('/srv/extra')
  })

  it('removes a project folder and promotes the next folder when primary was removed', async () => {
    const request = vi.fn(async (method: string) => {
      if (method === 'projects.tree') {
        return { active_id: 'p_demo', projects: $projectTree.get(), scoped_session_ids: [] }
      }

      return { active_id: 'p_demo', project, projects: $projects.get() }
    })

    activeGateway.mockReturnValue({ connectionState: 'open', request } as never)

    await removeProjectFolder('p_demo', '/srv/demo')

    expect(request).toHaveBeenCalledWith('projects.remove_folder', { id: 'p_demo', path: '/srv/demo' })
    expect($projects.get()[0].folders.map(folder => folder.path)).toEqual(['/srv/extra'])
    expect($projects.get()[0].primary_path).toBe('/srv/extra')
    expect($projectTree.get()[0].path).toBe('/srv/extra')
  })

  it('archives a project through the gateway and removes it from the visible tree', async () => {
    const archived = { ...project, archived: true }

    const request = vi.fn(async (method: string) => {
      if (method === 'projects.archive') {
        return { active_id: null, projects: [archived] }
      }

      return { active_id: null, projects: [], scoped_session_ids: [] }
    })

    activeGateway.mockReturnValue({ connectionState: 'open', request } as never)

    await archiveProject('p_demo')

    expect(request).toHaveBeenCalledWith('projects.archive', { id: 'p_demo' })
    expect($projects.get()[0].archived).toBe(true)
    expect($projectTree.get()).toEqual([])
    expect($activeProjectId.get()).toBeNull()
  })
})

describe('projects RPC capability', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    $projectsRpcAvailable.set(null)
  })

  it('marks the backend stale when projects.list is missing', async () => {
    activeGateway.mockReturnValue({
      connectionState: 'open',
      request: vi.fn().mockRejectedValue(new Error('unknown method: projects.list'))
    } as never)

    await refreshProjects()

    expect($projectsRpcAvailable.get()).toBe(false)
  })

  it('blocks opening the create dialog once the backend is known stale', () => {
    $projectsRpcAvailable.set(false)

    openProjectCreate()

    expect(notify).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'warning', message: 'sidebar.projects.staleBackend' })
    )
  })
})
