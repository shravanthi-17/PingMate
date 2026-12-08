import { useCallback, useEffect, useState } from 'react';
import {
  AlertCircle,
  Bell,
  Loader2,
  LogOut,
  Menu,
  Upload,
  User as UserIcon,
  X,
} from 'lucide-react';
import { AuthProvider, useAuth } from './context/AuthContext';
import { apiRequest } from './lib/apiClient';
import { LandingPage } from './components/LandingPage';
import { AuthViews, type AuthScreenMode } from './components/AuthViews';
import { OnboardingWizard } from './components/OnboardingWizard';
import { OverviewDashboard } from './components/OverviewDashboard';
import { NoticesPage } from './components/NoticesPage';
import { TasksPage } from './components/TasksPage';
import { AcademicProgressPage } from './components/AcademicProgressPage';
import { FloatingMateDrawer, MatePage } from './components/MateAssistant';
import { ProfileSettingsPage } from './components/ProfileSettingsPage';
import { NoticeUploadModal } from './components/NoticeUploadModal';
import { CommunicationsPage } from './components/CommunicationsPage';
import { PublicAcknowledgePage } from './components/PublicAcknowledgePage';
import type {
  AcademicSemester,
  AcademicSubject,
  AppNotification,
  DashboardBriefing,
  SavedNotice,
  StudentProfile,
  StudentTask,
} from './types/pingmate';

type AppPage =
  | 'overview'
  | 'notices'
  | 'tasks'
  | 'progress'
  | 'communications'
  | 'mate'
  | 'profile';

const NAV_ITEMS: { id: AppPage; label: string }[] = [
  { id: 'overview', label: 'Overview' },
  { id: 'notices', label: 'Notices' },
  { id: 'tasks', label: 'My Tasks' },
  { id: 'progress', label: 'Academic Progress' },
  { id: 'communications', label: 'Communications' },
  { id: 'mate', label: 'Mate AI' },
  { id: 'profile', label: 'Profile' },
];

function AuthenticatedWorkspace() {
  const { logout } = useAuth();

  const [profile, setProfile] = useState<StudentProfile | null>(null);
  const [notices, setNotices] = useState<SavedNotice[]>([]);
  const [tasks, setTasks] = useState<StudentTask[]>([]);
  const [semesters, setSemesters] = useState<AcademicSemester[]>([]);
  const [subjects, setSubjects] = useState<AcademicSubject[]>([]);
  const [notifications, setNotifications] = useState<AppNotification[]>([]);

  const [bootLoading, setBootLoading] = useState(true);
  const [bootError, setBootError] = useState<string | null>(null);

  const [activePage, setActivePage] = useState<AppPage>('overview');
  const [selectedNoticeId, setSelectedNoticeId] = useState<number | null>(null);
  const [showUploadModal, setShowUploadModal] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [notificationsOpen, setNotificationsOpen] = useState(false);
  const [avatarMenuOpen, setAvatarMenuOpen] = useState(false);

  const [briefing, setBriefing] = useState<DashboardBriefing | null>(null);
  const [briefingLoading, setBriefingLoading] = useState(false);
  const [briefingError, setBriefingError] = useState<string | null>(null);

  const loadBriefing = useCallback(async (force = false) => {
    setBriefingLoading(true);
    setBriefingError(null);
    try {
      const res = await apiRequest<{ briefing: DashboardBriefing }>('/api/ai/briefing', {
        method: 'POST',
        body: { force },
      });
      setBriefing(res.briefing);
    } catch (err) {
      setBriefingError(err instanceof Error ? err.message : 'Unable to generate AI briefing.');
    } finally {
      setBriefingLoading(false);
    }
  }, []);

  const refreshAllData = useCallback(async () => {
    const [meRes, noticesRes, tasksRes, acadRes, notifRes] = await Promise.all([
      apiRequest<{ profile: StudentProfile }>('/api/me'),
      apiRequest<{ notices: SavedNotice[] }>('/api/notices'),
      apiRequest<{ tasks: StudentTask[] }>('/api/tasks'),
      apiRequest<{ semesters: AcademicSemester[]; subjects: AcademicSubject[] }>(
        '/api/academics',
      ),
      apiRequest<{ notifications: AppNotification[] }>('/api/notifications'),
    ]);

    if (!meRes?.profile) {
      throw new Error('Student profile response was incomplete.');
    }
    setProfile(meRes.profile);
    setNotices(Array.isArray(noticesRes?.notices) ? noticesRes.notices.filter(Boolean) : []);
    setTasks(Array.isArray(tasksRes?.tasks) ? tasksRes.tasks.filter(Boolean) : []);
    setSemesters(Array.isArray(acadRes?.semesters) ? acadRes.semesters.filter(Boolean) : []);
    setSubjects(Array.isArray(acadRes?.subjects) ? acadRes.subjects.filter(Boolean) : []);
    setNotifications(
      Array.isArray(notifRes?.notifications) ? notifRes.notifications.filter(Boolean) : [],
    );
    return meRes.profile;
  }, []);

  const bootstrap = useCallback(async () => {
    setBootLoading(true);
    setBootError(null);
    try {
      const loadedProfile = await refreshAllData();
      if (loadedProfile.onboardingCompleted) {
        void loadBriefing(false);
      }
    } catch (err) {
      setBootError(err instanceof Error ? err.message : 'Failed to load your workspace.');
    } finally {
      setBootLoading(false);
    }
  }, [refreshAllData, loadBriefing]);

  useEffect(() => {
    void bootstrap();
  }, [bootstrap]);

  const handleMarkNotificationViewed = async (notification: AppNotification) => {
    if (!notification.viewedAt) {
      const res = await apiRequest<{ viewedAt?: string }>(
        `/api/notifications/${notification.id}/view`,
        { method: 'POST' },
      );
      const ts = res?.viewedAt ?? new Date().toISOString();
      setNotifications((prev) =>
        prev.map((n) => (n.id === notification.id ? { ...n, viewedAt: n.viewedAt ?? ts } : n)),
      );
    }
    if (notification.relatedNoticeId) {
      setSelectedNoticeId(notification.relatedNoticeId);
      setActivePage('notices');
      setNotificationsOpen(false);
    }
  };

  const handleAcknowledgeFromNotification = async (notification: AppNotification) => {
    if (!notification.relatedNoticeId) return;
    await apiRequest(`/api/notices/${notification.relatedNoticeId}/acknowledge`, {
      method: 'POST',
      body: { acknowledged: true },
    });
    await refreshAllData();
  };

  const handleMarkAllNotificationsViewed = async () => {
    const res = await apiRequest<{ viewedAt?: string }>('/api/notifications/mark-all-viewed', {
      method: 'POST',
    });
    const ts = res?.viewedAt ?? new Date().toISOString();
    setNotifications((prev) => prev.map((n) => ({ ...n, viewedAt: n.viewedAt ?? ts })));
  };

  const handleDismissNotification = async (id: number) => {
    await apiRequest(`/api/notifications/${id}/dismiss`, { method: 'POST' });
    setNotifications((prev) => prev.filter((n) => n.id !== id));
  };

  const handleDismissAllNotifications = async () => {
    await apiRequest('/api/notifications/dismiss-all', { method: 'POST' });
    setNotifications([]);
  };

  const handleToggleTask = async (taskId: number, completed: boolean) => {
    const res = await apiRequest<{ task: StudentTask }>(`/api/tasks/${taskId}`, {
      method: 'PATCH',
      body: { completed },
    });
    setTasks((prev) => prev.map((t) => (t.id === taskId ? res.task : t)));
  };

  if (bootLoading) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#F5F3EB] text-[#181C19]">
        <div className="flex items-center gap-3 text-sm text-[#484F49]">
          <Loader2 className="h-5 w-5 animate-spin text-[#5D7559]" aria-hidden="true" />
          <span>Loading your private PingMate workspace...</span>
        </div>
      </div>
    );
  }

  if (bootError || !profile) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#F5F3EB] px-6 text-[#181C19]">
        <div className="max-w-md space-y-4 rounded-xl border border-[#DCD8CA] bg-[#FCFBF7] p-6 text-center">
          <AlertCircle className="mx-auto h-6 w-6 text-[#A8382C]" aria-hidden="true" />
          <h1 className="font-serif text-xl font-medium">Unable to load workspace</h1>
          <p className="text-sm text-[#484F49]">
            {bootError ?? 'We could not connect to your student profile.'}
          </p>
          <div className="flex justify-center gap-3">
            <button
              type="button"
              onClick={bootstrap}
              className="rounded-lg bg-[#F36F61] px-4 py-2 text-xs font-semibold text-white"
            >
              Retry
            </button>
            <button
              type="button"
              onClick={logout}
              className="rounded-lg border border-[#DCD8CA] px-4 py-2 text-xs font-medium"
            >
              Sign out
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (!profile.onboardingCompleted) {
    return (
      <OnboardingWizard
        initialProfile={profile}
        onComplete={async (updatedProfile) => {
          setProfile(updatedProfile);
          await refreshAllData();
          void loadBriefing(false);
        }}
      />
    );
  }

  const initials = (profile.fullName || profile.email || 'S')
    .split(/\s+/)
    .map((p) => p[0])
    .join('')
    .slice(0, 2)
    .toUpperCase();

  const unreadNotificationCount = notifications.filter((n) => !n.viewedAt).length;

  return (
    <div className="min-h-screen bg-[#F5F3EB] text-[#181C19]">
      {/* Responsive Top Navigation Bar */}
      <header className="sticky top-0 z-30 border-b border-[#DCD8CA] bg-[#F5F3EB]/95 backdrop-blur-xs">
        <div className="mx-auto flex max-w-6xl items-center justify-between gap-4 px-4 py-3.5 sm:px-6">
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(!mobileMenuOpen)}
              aria-label="Toggle navigation menu"
              className="rounded-lg border border-[#DCD8CA] p-2 text-[#181C19] lg:hidden"
            >
              {mobileMenuOpen ? (
                <X className="h-4 w-4" aria-hidden="true" />
              ) : (
                <Menu className="h-4 w-4" aria-hidden="true" />
              )}
            </button>

            <button
              type="button"
              onClick={() => setActivePage('overview')}
              className="font-serif text-xl font-semibold tracking-tight text-[#181C19] whitespace-nowrap shrink-0"
            >
              PingMate
            </button>
          </div>

          <nav aria-label="Main navigation" className="hidden items-center gap-5 text-sm font-medium lg:flex">
            {NAV_ITEMS.map((item) => {
              const isActive = activePage === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setActivePage(item.id)}
                  className={`whitespace-nowrap shrink-0 pb-0.5 transition-colors ${
                    isActive
                      ? 'border-b-2 border-[#181C19] text-[#181C19]'
                      : 'text-[#484F49] hover:text-[#181C19]'
                  }`}
                >
                  {item.label}
                </button>
              );
            })}
          </nav>

          <div className="flex items-center gap-2.5 shrink-0">
            {/* Notifications */}
            <div className="relative">
              <button
                type="button"
                onClick={() => {
                  setNotificationsOpen(!notificationsOpen);
                  setAvatarMenuOpen(false);
                }}
                aria-label="In-app notifications"
                className="relative rounded-lg border border-[#DCD8CA] bg-[#FCFBF7] p-2 text-[#181C19] hover:bg-[#ECE9DD]"
              >
                <Bell className="h-4 w-4" aria-hidden="true" />
                {unreadNotificationCount > 0 && (
                  <span className="absolute -top-1 -right-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-[#F36F61] px-1 text-[10px] font-bold text-white tabular-nums">
                    {unreadNotificationCount}
                  </span>
                )}
              </button>

              {notificationsOpen && (
                <div className="absolute right-0 mt-2 w-96 max-w-[calc(100vw-2rem)] rounded-xl border border-[#DCD8CA] bg-[#FCFBF7] p-4 shadow-lg">
                  <div className="flex items-center justify-between gap-2 border-b border-[#E7E3D7] pb-2">
                    <span className="text-xs font-semibold text-[#181C19]">
                      Notifications{unreadNotificationCount > 0 ? ` (${unreadNotificationCount} unread)` : ''}
                    </span>
                    <div className="flex items-center gap-3">
                      {unreadNotificationCount > 0 && (
                        <button
                          type="button"
                          onClick={() => void handleMarkAllNotificationsViewed()}
                          className="text-xs font-medium text-[#484F49] hover:text-[#181C19] hover:underline"
                        >
                          Mark all read
                        </button>
                      )}
                      {notifications.length > 0 && (
                        <button
                          type="button"
                          onClick={handleDismissAllNotifications}
                          className="text-xs font-medium text-[#5D7559] hover:underline"
                        >
                          Dismiss all
                        </button>
                      )}
                    </div>
                  </div>
                  {notifications.length === 0 ? (
                    <p className="py-6 text-center text-xs text-[#666D66]">
                      You are all caught up.
                    </p>
                  ) : (
                    <ul className="max-h-80 divide-y divide-[#E7E3D7] overflow-y-auto">
                      {notifications.map((n) => {
                        const isUnread = !n.viewedAt;
                        return (
                          <li
                            key={n.id}
                            className={`space-y-1.5 py-3 text-xs ${
                              isUnread ? 'bg-[#F5F3EB]/60 px-2 -mx-2 rounded-lg' : ''
                            }`}
                          >
                            <div className="flex items-start justify-between gap-2">
                              <div className="flex items-center gap-2">
                                {isUnread && (
                                  <span
                                    aria-label="Unread"
                                    className="h-2 w-2 shrink-0 rounded-full bg-[#F36F61]"
                                  />
                                )}
                                <p className="font-semibold text-[#181C19]">{n.title}</p>
                              </div>
                              <button
                                type="button"
                                onClick={() => handleDismissNotification(n.id)}
                                className="text-[#666D66] hover:text-[#181C19]"
                                aria-label="Dismiss notification"
                              >
                                <X className="h-3.5 w-3.5" aria-hidden="true" />
                              </button>
                            </div>
                            <p className="text-[#484F49]">{n.message}</p>
                            <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5 text-[11px] text-[#666D66] tabular-nums">
                              <span>
                                Delivered {n.deliveredAt.slice(0, 16).replace('T', ' ')} ·{' '}
                                {n.viewedAt ? 'Viewed' : 'Unread'}
                                {n.relatedNoticeId
                                  ? n.noticeAcknowledged
                                    ? ' · Acknowledged'
                                    : ' · Pending ack'
                                  : ''}
                              </span>
                              <div className="flex items-center gap-2.5">
                                {n.relatedNoticeId && (
                                  <button
                                    type="button"
                                    onClick={() => void handleMarkNotificationViewed(n)}
                                    className="font-semibold text-[#5D7559] hover:underline"
                                  >
                                    Open notice
                                  </button>
                                )}
                                {n.relatedNoticeId && !n.noticeAcknowledged && (
                                  <button
                                    type="button"
                                    onClick={() => void handleAcknowledgeFromNotification(n)}
                                    className="font-semibold text-[#F36F61] hover:underline"
                                  >
                                    Acknowledge
                                  </button>
                                )}
                              </div>
                            </div>
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </div>
              )}
            </div>

            {/* Prominent Upload Action */}
            <button
              type="button"
              onClick={() => setShowUploadModal(true)}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#F36F61] px-3.5 py-2 text-xs font-semibold text-white whitespace-nowrap shrink-0 hover:bg-[#E25B4D]"
            >
              <Upload className="h-3.5 w-3.5" aria-hidden="true" />
              <span className="hidden sm:inline">Upload Notice</span>
            </button>

            {/* Student Avatar Menu */}
            <div className="relative">
              <button
                type="button"
                onClick={() => {
                  setAvatarMenuOpen(!avatarMenuOpen);
                  setNotificationsOpen(false);
                }}
                aria-label="Student account menu"
                className="flex h-9 w-9 items-center justify-center rounded-full border border-[#879B83] bg-[#E5EBE3] text-xs font-semibold text-[#2F452D]"
              >
                {initials}
              </button>

              {avatarMenuOpen && (
                <div className="absolute right-0 mt-2 w-56 rounded-xl border border-[#DCD8CA] bg-[#FCFBF7] p-2 shadow-lg">
                  <div className="border-b border-[#E7E3D7] px-3 py-2">
                    <p className="truncate text-xs font-semibold text-[#181C19]">
                      {profile.fullName || 'Student'}
                    </p>
                    <p className="truncate text-[11px] text-[#666D66]">{profile.email}</p>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setActivePage('profile');
                      setAvatarMenuOpen(false);
                    }}
                    className="mt-1 flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-xs text-[#181C19] hover:bg-[#F5F3EB]"
                  >
                    <UserIcon className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Profile & Settings</span>
                  </button>
                  <button
                    type="button"
                    onClick={logout}
                    className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-xs text-[#7A352E] hover:bg-[#FDF1EF]"
                  >
                    <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Sign out</span>
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Mobile Drawer Nav */}
        {mobileMenuOpen && (
          <nav
            aria-label="Mobile navigation"
            className="border-t border-[#DCD8CA] bg-[#FCFBF7] px-4 py-3 lg:hidden"
          >
            <div className="grid grid-cols-2 gap-2">
              {NAV_ITEMS.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => {
                    setActivePage(item.id);
                    setMobileMenuOpen(false);
                  }}
                  className={`rounded-lg px-3 py-2 text-left text-sm font-medium ${
                    activePage === item.id
                      ? 'bg-[#E5EBE3] text-[#181C19]'
                      : 'text-[#484F49]'
                  }`}
                >
                  {item.label}
                </button>
              ))}
            </div>
          </nav>
        )}
      </header>

      <main className="mx-auto max-w-6xl px-4 py-8 sm:px-6 sm:py-10">
        {activePage === 'overview' && (
          <OverviewDashboard
            profile={profile}
            notices={notices}
            tasks={tasks}
            semesters={semesters}
            subjects={subjects}
            briefing={briefing}
            briefingLoading={briefingLoading}
            briefingError={briefingError}
            onRefreshBriefing={() => void loadBriefing(true)}
            onOpenUploadNotice={() => setShowUploadModal(true)}
            onNavigatePage={(page) => setActivePage(page)}
            onSelectNotice={(id) => {
              setSelectedNoticeId(id);
              setActivePage('notices');
            }}
            onToggleTaskComplete={handleToggleTask}
          />
        )}

        {activePage === 'notices' && (
          <NoticesPage
            notices={notices}
            selectedNoticeId={selectedNoticeId}
            onSelectNotice={setSelectedNoticeId}
            onOpenUpload={() => setShowUploadModal(true)}
            onNoticeUpdated={(updated) => {
              if (!updated) return;
              setNotices((prev) => prev.map((n) => (n.id === updated.id ? updated : n)));
            }}
            onNoticeDeleted={(id) => {
              setNotices((prev) => prev.filter((n) => n.id !== id));
              void refreshAllData();
            }}
            onTaskCreated={(task) => {
              if (!task) return;
              setTasks((prev) => [task, ...prev]);
            }}
            onRefreshNotices={async () => {
              await refreshAllData();
            }}
            onOpenCommunicationsPage={() => setActivePage('communications')}
          />
        )}

        {activePage === 'tasks' && (
          <TasksPage
            tasks={tasks}
            onTaskCreated={(task) => {
              if (!task) return;
              setTasks((prev) => [task, ...prev]);
            }}
            onTaskUpdated={(updated) => {
              if (!updated) return;
              setTasks((prev) => prev.map((t) => (t.id === updated.id ? updated : t)));
            }}
            onTaskDeleted={(id) => setTasks((prev) => prev.filter((t) => t.id !== id))}
            onOpenNotice={(noticeId) => {
              setSelectedNoticeId(noticeId);
              setActivePage('notices');
            }}
          />
        )}

        {activePage === 'progress' && (
          <AcademicProgressPage
            profile={profile}
            semesters={semesters}
            subjects={subjects}
            briefing={briefing}
            briefingLoading={briefingLoading}
            onRefreshBriefing={() => void loadBriefing(true)}
            onRecordsChanged={async () => {
              await refreshAllData();
            }}
          />
        )}

        {activePage === 'communications' && (
          <CommunicationsPage
            onOpenNotice={(noticeId) => {
              setSelectedNoticeId(noticeId);
              setActivePage('notices');
            }}
          />
        )}

        {activePage === 'mate' && <MatePage />}

        {activePage === 'profile' && (
          <ProfileSettingsPage
            profile={profile}
            onProfileUpdated={(updated) => setProfile(updated)}
            onLogout={logout}
          />
        )}
      </main>

      {showUploadModal && (
        <NoticeUploadModal
          onClose={() => setShowUploadModal(false)}
          onNoticeSaved={async (savedNotice) => {
            setShowUploadModal(false);
            await refreshAllData();
            setSelectedNoticeId(savedNotice.id);
            setActivePage('notices');
          }}
        />
      )}

      {activePage !== 'mate' && <FloatingMateDrawer />}
    </div>
  );
}

function extractAckTokenFromPath(pathname: string): string | null {
  const match = /^\/acknowledge\/([^/?#]+)\/?$/.exec(pathname);
  return match ? decodeURIComponent(match[1]) : null;
}

function PingMateRoot() {
  const { user, loading } = useAuth();
  const [unauthView, setUnauthView] = useState<'landing' | AuthScreenMode>('landing');
  const [ackToken, setAckToken] = useState<string | null>(() =>
    typeof window !== 'undefined' ? extractAckTokenFromPath(window.location.pathname) : null,
  );

  useEffect(() => {
    const onPopState = () => {
      setAckToken(extractAckTokenFromPath(window.location.pathname));
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  if (ackToken) {
    return (
      <PublicAcknowledgePage
        token={ackToken}
        onGoToApp={() => {
          window.history.pushState({}, '', '/');
          setAckToken(null);
        }}
      />
    );
  }

  if (loading) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#F5F3EB] text-[#181C19]">
        <Loader2 className="h-5 w-5 animate-spin text-[#5D7559]" aria-hidden="true" />
      </div>
    );
  }

  if (!user) {
    if (unauthView === 'landing') {
      return (
        <LandingPage
          onNavigateLogin={() => setUnauthView('login')}
          onNavigateSignup={() => setUnauthView('signup')}
        />
      );
    }
    return (
      <AuthViews
        mode={unauthView}
        onModeChange={(next) => setUnauthView(next)}
        onBackToLanding={() => setUnauthView('landing')}
      />
    );
  }

  return <AuthenticatedWorkspace />;
}

export default function App() {
  return (
    <AuthProvider>
      <PingMateRoot />
    </AuthProvider>
  );
}
