import React, { useEffect, useState } from 'react';
import {
  Activity, AlertTriangle, BookOpen, CheckCircle2, Database, FileText, Gamepad2,
  GitBranch, HelpCircle, History, Layers, LayoutDashboard, LogOut, RotateCcw,
  Bell, LifeBuoy, Send, Settings, Shield, Trash2, UploadCloud, Users
} from 'lucide-react';
import { apiRequest, getStoredToken, setStoredToken } from './api/client';

type NavKey =
  | 'overview' | 'curriculum' | 'categories' | 'stages' | 'units' | 'parts'
  | 'lessons' | 'questions' | 'games' | 'validation' | 'publishing'
  | 'versions' | 'rollback' | 'sync' | 'keys' | 'learners' | 'community_ops' | 'users' | 'settings' | 'audit';

const NAV_ITEMS: Array<{ key: NavKey; label: string; icon: React.ComponentType<{ className?: string }> }> = [
  { key: 'overview', label: 'Dashboard Overview', icon: LayoutDashboard },
  { key: 'curriculum', label: 'Curriculum Tree', icon: Layers },
  { key: 'categories', label: 'Category Management', icon: Database },
  { key: 'stages', label: 'Stage Management', icon: Layers },
  { key: 'units', label: 'Unit Management', icon: BookOpen },
  { key: 'parts', label: 'Part Management', icon: FileText },
  { key: 'lessons', label: '16-Section Lesson Editor', icon: FileText },
  { key: 'questions', label: 'Question Bank', icon: HelpCircle },
  { key: 'games', label: 'Game Content', icon: Gamepad2 },
  { key: 'validation', label: 'Content Validation', icon: AlertTriangle },
  { key: 'publishing', label: 'Publishing', icon: UploadCloud },
  { key: 'versions', label: 'Version History', icon: GitBranch },
  { key: 'rollback', label: 'Rollback', icon: RotateCcw },
  { key: 'sync', label: 'Sync Monitoring', icon: Activity },
  { key: 'learners', label: 'Learners & Access', icon: Users },
  { key: 'community_ops', label: 'Notifications & Support', icon: Bell },
  { key: 'keys', label: 'App Unlock Keys', icon: Shield },
  { key: 'users', label: 'Users & Admins', icon: Users },
  { key: 'settings', label: 'System Settings', icon: Settings },
  { key: 'audit', label: 'Audit Logs', icon: Shield },
];

const QUESTION_TYPES = ['MCQ', 'MULTI_SELECT', 'TRUE_FALSE', 'MATCHING', 'FILL_BLANK', 'SCENARIO', 'APPLICATION'];

export default function App() {
  const [user, setUser] = useState<{ id: string; email: string; name: string; role: string } | null>(null);
  const [authMode, setAuthMode] = useState<'login' | 'bootstrap'>('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [name, setName] = useState('');
  const [authError, setAuthError] = useState('');

  const [activeNav, setActiveNav] = useState<NavKey>('overview');
  const [toast, setToast] = useState('');

  // Shared live state
  const [stats, setStats] = useState<any>(null);
  const [curriculumTree, setCurriculumTree] = useState<any[]>([]);
  const [categories, setCategories] = useState<any[]>([]);
  const [stages, setStages] = useState<any[]>([]);
  const [units, setUnits] = useState<any[]>([]);
  const [parts, setParts] = useState<any[]>([]);
  const [lessons, setLessons] = useState<any[]>([]);
  const [questions, setQuestions] = useState<any[]>([]);
  const [games, setGames] = useState<any[]>([]);
  const [validation, setValidation] = useState<any>(null);
  const [versions, setVersions] = useState<any[]>([]);
  const [syncLogs, setSyncLogs] = useState<any[]>([]);
  const [usersList, setUsersList] = useState<any[]>([]);
  const [learnersList, setLearnersList] = useState<any[]>([]);
  const [learnerSearch, setLearnerSearch] = useState('');
  const [broadcasts, setBroadcasts] = useState<any[]>([]);
  const [supportTickets, setSupportTickets] = useState<any[]>([]);
  const [communityPosts, setCommunityPosts] = useState<any[]>([]);
  const [bcastTitle, setBcastTitle] = useState('');
  const [bcastBody, setBcastBody] = useState('');
  const [settings, setSettings] = useState<Record<string, any>>({});
  const [auditLogs, setAuditLogs] = useState<any[]>([]);

  // Form states
  const [itemId, setItemId] = useState('');
  const [itemName, setItemName] = useState('');
  const [itemDesc, setItemDesc] = useState('');
  const [itemParent, setItemParent] = useState('');
  const [selectedLesson, setSelectedLesson] = useState<any>(null);
  const [lessonPreview, setLessonPreview] = useState(false);
  const [lessonRevs, setLessonRevs] = useState<any[]>([]);
  const [qForm, setQForm] = useState({
    category_id: '', unit_id: '', part_id: '', question_type: 'MCQ',
    question_text: '', optionsText: 'Option A\nOption B\nOption C\nOption D',
    correctAnswerText: '0', explanation: '', difficulty: 'medium', source_reference: '',
  });
  const [releaseNotes, setReleaseNotes] = useState('');
  const [otaAnnouncement, setOtaAnnouncement] = useState('');
  const [keyRecipient, setKeyRecipient] = useState('');
  const [keyTier, setKeyTier] = useState<'I' | 'A' | 'IA' | 'IAC'>('IAC');
  const [issuedKeys, setIssuedKeys] = useState<Array<{ id: string; recipient: string; tier: string; code: string; createdAt: string }>>(() => {
    try { return JSON.parse(localStorage.getItem('pl_sync_issued_keys') || '[]'); } catch { return []; }
  });

  const computeReceiptChecksum = (raw: string) => {
    let h = 2166136261;
    for (let i = 0; i < raw.length; i++) {
      h ^= raw.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return (h >>> 0).toString(36).toUpperCase().padStart(6, '0').slice(0, 6);
  };

  const handleGenerateAppKey = () => {
    const raw = `PL1-${keyTier}-LIFE`;
    const code = `${raw}-${computeReceiptChecksum(raw)}`;
    const tierLabel = keyTier === 'IAC' ? 'Complete (All + Complimentary)' : keyTier === 'IA' ? 'Intermediate + Advanced' : keyTier === 'A' ? 'Advanced Only' : 'Intermediate Only';
    const entry = {
      id: `key_${Date.now()}`,
      recipient: keyRecipient.trim() || 'Student',
      tier: tierLabel,
      code,
      createdAt: new Date().toLocaleString(),
    };
    const next = [entry, ...issuedKeys].slice(0, 100);
    setIssuedKeys(next);
    try { localStorage.setItem('pl_sync_issued_keys', JSON.stringify(next)); } catch {}
    try { navigator.clipboard.writeText(code); } catch {}
    setKeyRecipient('');
    notify(`Generated & copied key: ${code}`);
  };
  const [minAppVersion, setMinAppVersion] = useState('2.0.0');
  const [compareFrom, setCompareFrom] = useState('');
  const [compareTo, setCompareTo] = useState('');
  const [compareDiff, setCompareDiff] = useState<any>(null);

  const notify = (msg: string) => {
    setToast(msg);
    setTimeout(() => setToast(''), 3500);
  };

  useEffect(() => {
    if (getStoredToken()) {
      apiRequest<{ user: any }>('/auth/me')
        .then((r) => setUser(r.user))
        .catch(() => setStoredToken(''));
    }
  }, []);

  const refreshSection = async (nav: NavKey) => {
    try {
      if (nav === 'overview') setStats(await apiRequest('/dashboard/stats'));
      if (nav === 'curriculum') {
        const res = await apiRequest('/curriculum');
        setCurriculumTree(res.tree || []);
      }
      if (nav === 'categories' || nav === 'stages' || nav === 'units' || nav === 'parts' || nav === 'lessons' || nav === 'questions' || nav === 'games') {
        const [c, s, u, p] = await Promise.all([
          apiRequest('/categories'), apiRequest('/stages'), apiRequest('/units'), apiRequest('/parts'),
        ]);
        setCategories(c.items || []); setStages(s.items || []); setUnits(u.items || []); setParts(p.items || []);
      }
      if (nav === 'lessons') setLessons((await apiRequest('/lessons')).items || []);
      if (nav === 'questions') setQuestions((await apiRequest('/questions')).items || []);
      if (nav === 'games') setGames((await apiRequest('/games')).items || []);
      if (nav === 'validation' || nav === 'publishing') setValidation(await apiRequest('/validation/run'));
      if (nav === 'versions' || nav === 'rollback' || nav === 'publishing') setVersions((await apiRequest('/versions')).versions || []);
      if (nav === 'sync') setSyncLogs((await apiRequest('/sync/logs')).logs || []);
      if (nav === 'learners') setLearnersList((await apiRequest('/admin/learners')).learners || []);
      if (nav === 'community_ops') {
        const [b, t, p] = await Promise.all([
          apiRequest('/admin/community/notifications/broadcasts'),
          apiRequest('/admin/community/support'),
          apiRequest('/admin/community/posts'),
        ]);
        setBroadcasts(b.broadcasts || []);
        setSupportTickets(t.tickets || []);
        setCommunityPosts(p.posts || []);
      }
      if (nav === 'users') setUsersList((await apiRequest('/auth/users')).users || []);
      if (nav === 'settings') setSettings((await apiRequest('/settings')).settings || {});
      if (nav === 'audit') setAuditLogs((await apiRequest('/audit-logs')).logs || []);
    } catch (e: any) {
      notify(e.message || 'Failed to load section data');
    }
  };

  useEffect(() => {
    if (user) refreshSection(activeNav);
  }, [user, activeNav]);

  const handleAuth = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthError('');
    try {
      const endpoint = authMode === 'login' ? '/auth/login' : '/auth/bootstrap';
      const payload = authMode === 'login' ? { email, password } : { email, password, name };
      const res = await apiRequest<{ user: any; token: string }>(endpoint, { method: 'POST', body: payload });
      setStoredToken(res.token);
      setUser(res.user);
    } catch (err: any) {
      setAuthError(err.message);
    }
  };

  const createHierarchyItem = async (table: 'categories' | 'stages' | 'units' | 'parts') => {
    try {
      await apiRequest(`/${table}`, {
        method: 'POST',
        body: {
          ...(itemId.trim() ? { id: itemId.trim() } : {}),
          name: itemName.trim(),
          description: itemDesc.trim(),
          ...(table !== 'categories' ? { parent_id: itemParent } : {}),
        },
      });
      setItemId(''); setItemName(''); setItemDesc('');
      notify(`Created ${table.slice(0, -1)}`);
      refreshSection(activeNav);
    } catch (e: any) {
      notify(e.message);
    }
  };

  const startNewLesson = async () => {
    const tmpl = await apiRequest<{ sections: Array<{ title: string; content: string }> }>('/lessons/template');
    setSelectedLesson({
      isNew: true, title: '', category_id: categories[0]?.id || '', stage_id: stages[0]?.id || '',
      unit_id: units[0]?.id || '', part_id: parts[0]?.id || '', status: 'draft', sections: tmpl.sections,
    });
    setLessonRevs([]);
  };

  const saveLesson = async (statusOverride?: string) => {
    if (!selectedLesson) return;
    try {
      const payload = { ...selectedLesson, status: statusOverride || selectedLesson.status };
      if (selectedLesson.isNew) {
        const created = await apiRequest('/lessons', { method: 'POST', body: payload });
        setSelectedLesson({ ...created, isNew: false });
      } else {
        const updated = await apiRequest(`/lessons/${selectedLesson.id}`, { method: 'PUT', body: payload });
        setSelectedLesson({ ...selectedLesson, ...updated });
      }
      notify(`Lesson saved (${statusOverride || selectedLesson.status})`);
      refreshSection('lessons');
    } catch (e: any) {
      notify(e.message);
    }
  };

  const createQuestion = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const options = qForm.optionsText.split('\n').map((s) => s.trim()).filter(Boolean);
      let correct_answer: unknown = qForm.correctAnswerText;
      if (qForm.question_type === 'MCQ' || qForm.question_type === 'SCENARIO' || qForm.question_type === 'APPLICATION') {
        correct_answer = parseInt(qForm.correctAnswerText, 10);
      } else if (qForm.question_type === 'TRUE_FALSE') {
        correct_answer = qForm.correctAnswerText.toLowerCase() === 'true';
      } else if (qForm.question_type === 'MULTI_SELECT') {
        correct_answer = qForm.correctAnswerText.split(',').map((n) => parseInt(n.trim(), 10));
      }
      await apiRequest('/questions', {
        method: 'POST',
        body: {
          category_id: qForm.category_id, unit_id: qForm.unit_id, part_id: qForm.part_id,
          question_type: qForm.question_type, question_text: qForm.question_text,
          options, correct_answer, explanation: qForm.explanation,
          difficulty: qForm.difficulty, source_reference: qForm.source_reference, status: 'draft',
        },
      });
      notify('Question added to bank');
      setQForm({ ...qForm, question_text: '', explanation: '' });
      refreshSection('questions');
    } catch (err: any) {
      notify(err.message);
    }
  };

  const handlePushGitHubOta = async () => {
    try {
      const res = await apiRequest('/publish/github-ota', { method: 'POST', body: { announcement: otaAnnouncement } });
      notify(`Pushed OTA v${res.version} to ${res.repo} (${res.filePath})`);
      setOtaAnnouncement('');
    } catch (err: any) { notify(`Error: ${err.message}`); }
  };

  const handlePublish = async () => {
    try {
      const res = await apiRequest('/publish', { method: 'POST', body: { minAppVersion, releaseNotes } });
      notify(`Published release v${res.version} (${res.resourceCount} resources)`);
      setReleaseNotes('');
      refreshSection('publishing');
    } catch (e: any) {
      notify(e.message);
    }
  };

  const handleRollback = async (targetVersion: string) => {
    try {
      const res = await apiRequest('/rollback', { method: 'POST', body: { targetVersion, notes: `Rolled back to ${targetVersion} from Admin Dashboard` } });
      notify(`Rolled back to v${targetVersion} as new active release v${res.version}`);
      refreshSection('rollback');
    } catch (e: any) {
      notify(e.message);
    }
  };

  if (!user) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-950 p-4">
        <form onSubmit={handleAuth} className="w-full max-w-md bg-slate-900 border border-slate-800 rounded-2xl p-6 space-y-4 shadow-2xl">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-gradient-to-br from-violet-600 to-cyan-600 flex items-center justify-center font-bold text-white">Ψ</div>
            <div>
              <h1 className="text-lg font-bold text-white">Psycholexicon Sync</h1>
              <p className="text-xs text-slate-400">Centralized Content Synchronization Admin</p>
            </div>
          </div>
          <div className="flex gap-2 bg-slate-950 p-1 rounded-lg text-xs">
            <button type="button" onClick={() => setAuthMode('login')} className={`flex-1 py-1.5 rounded-md font-semibold ${authMode === 'login' ? 'bg-violet-600 text-white' : 'text-slate-400'}`}>Admin Sign In</button>
            <button type="button" onClick={() => setAuthMode('bootstrap')} className={`flex-1 py-1.5 rounded-md font-semibold ${authMode === 'bootstrap' ? 'bg-violet-600 text-white' : 'text-slate-400'}`}>First-Time Bootstrap</button>
          </div>
          {authMode === 'bootstrap' && (
            <input required placeholder="Full Name" value={name} onChange={(e) => setName(e.target.value)} className="w-full px-3 py-2 rounded-lg bg-slate-950 border border-slate-800 text-sm text-white" />
          )}
          <input required type="email" placeholder="Admin Email" value={email} onChange={(e) => setEmail(e.target.value)} className="w-full px-3 py-2 rounded-lg bg-slate-950 border border-slate-800 text-sm text-white" />
          <input required type="password" minLength={8} placeholder="Password (min 8 chars)" value={password} onChange={(e) => setPassword(e.target.value)} className="w-full px-3 py-2 rounded-lg bg-slate-950 border border-slate-800 text-sm text-white" />
          {authError && <div className="text-xs text-rose-400 bg-rose-950/40 border border-rose-900 rounded-lg p-2.5">{authError}</div>}
          <button type="submit" className="w-full py-2.5 rounded-lg bg-violet-600 hover:bg-violet-500 text-white font-semibold text-sm">
            {authMode === 'login' ? 'Sign In' : 'Initialize Super Admin'}
          </button>
        </form>
      </div>
    );
  }

  return (
    <div className="min-h-screen flex bg-slate-950 text-slate-100">
      <aside className="w-64 shrink-0 bg-slate-900 border-r border-slate-800 flex flex-col">
        <div className="p-4 border-b border-slate-800 flex items-center gap-2.5">
          <div className="w-8 h-8 rounded-lg bg-gradient-to-br from-violet-600 to-cyan-600 flex items-center justify-center font-bold text-white text-sm">Ψ</div>
          <div>
            <div className="font-bold text-sm text-white">Psycholexicon Sync</div>
            <div className="text-[11px] text-slate-400">{user.role} &bull; {user.email}</div>
          </div>
        </div>
        <nav className="flex-1 overflow-y-auto p-2 space-y-0.5">
          {NAV_ITEMS.map(({ key, label, icon: Icon }) => (
            <button
              key={key}
              onClick={() => setActiveNav(key)}
              className={`w-full flex items-center gap-2.5 px-3 py-2 rounded-lg text-xs font-medium transition ${
                activeNav === key ? 'bg-violet-600 text-white' : 'text-slate-300 hover:bg-slate-800'
              }`}
            >
              <Icon className="w-4 h-4 shrink-0" />
              <span className="truncate">{label}</span>
            </button>
          ))}
        </nav>
        <div className="p-3 border-t border-slate-800">
          <button onClick={() => { setStoredToken(''); setUser(null); }} className="w-full flex items-center justify-center gap-2 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs text-slate-200">
            <LogOut className="w-3.5 h-3.5" /> Sign Out
          </button>
        </div>
      </aside>

      <main className="flex-1 overflow-y-auto p-6 space-y-6">
        {toast && (
          <div className="fixed bottom-5 right-5 z-50 bg-slate-800 border border-violet-500 text-white px-4 py-2.5 rounded-xl text-xs font-semibold shadow-xl">
            {toast}
          </div>
        )}

        {activeNav === 'overview' && stats && (
          <div className="space-y-6">
            <h2 className="text-xl font-bold">Dashboard Overview</h2>
            <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
              {[
                ['Categories', stats.totalCategories],
                ['Stages', stats.totalStages],
                ['Units', stats.totalUnits],
                ['Parts', stats.totalParts],
                ['Lessons', stats.totalLessons],
                ['Questions', stats.totalQuestions],
                ['Published Items', stats.publishedContent],
                ['Draft / Pending', stats.draftContent],
                ['Validation Errors', stats.validationErrors],
                ['Validation Warnings', stats.validationWarnings],
                ['Published Version', stats.currentPublishedVersion || 'None'],
                ['Recent Sync Events', stats.recentSyncActivity?.length || 0],
              ].map(([lbl, val]) => (
                <div key={String(lbl)} className="bg-slate-900 border border-slate-800 rounded-xl p-4">
                  <div className="text-xs text-slate-400">{lbl}</div>
                  <div className="text-2xl font-bold text-white mt-1">{String(val)}</div>
                </div>
              ))}
            </div>
            <div className="bg-slate-900 border border-slate-800 rounded-xl p-4">
              <h3 className="font-semibold text-sm mb-3">Recent Synchronization Activity</h3>
              <div className="overflow-x-auto text-xs">
                <table className="w-full text-left">
                  <thead className="text-slate-400 border-b border-slate-800">
                    <tr><th className="py-2">Device</th><th>App</th><th>Mode</th><th>Version</th><th>Status</th><th>Time</th></tr>
                  </thead>
                  <tbody>
                    {(stats.recentSyncActivity || []).map((l: any) => (
                      <tr key={l.id} className="border-b border-slate-800/60">
                        <td className="py-2">{l.device_id}</td><td>{l.app_version}</td><td>{l.sync_mode}</td>
                        <td>{l.to_version || '-'}</td><td>{l.status}</td><td>{l.created_at}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        )}

        {activeNav === 'curriculum' && (
          <div className="space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-xl font-bold">Hierarchical Curriculum Tree</h2>
              <button onClick={async () => {
                const exp = await apiRequest('/curriculum/export');
                const blob = new Blob([JSON.stringify(exp, null, 2)], { type: 'application/json' });
                const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = 'psycholexicon_curriculum_export.json'; a.click();
              }} className="px-3 py-1.5 rounded-lg bg-violet-600 text-xs font-semibold">Export JSON</button>
            </div>
            {curriculumTree.map((cat) => (
              <div key={cat.id} className="bg-slate-900 border border-slate-800 rounded-xl p-4 space-y-2">
                <div className="font-bold text-violet-300">{cat.name} <span className="text-xs text-slate-500">({cat.id})</span></div>
                {(cat.stages || []).map((stg: any) => (
                  <div key={stg.id} className="ml-4 border-l border-slate-700 pl-3 space-y-1">
                    <div className="text-sm font-semibold text-cyan-300">{stg.name} ({stg.id})</div>
                    {(stg.units || []).map((u: any) => (
                      <div key={u.id} className="ml-4 text-xs text-slate-300">
                        <div className="font-semibold">{u.name} ({u.id})</div>
                        <ul className="ml-4 list-disc text-slate-400">
                          {(u.parts || []).map((p: any) => (
                            <li key={p.id}>{p.name} — {p.lesson ? `Lesson v${p.lesson.content_version} (${p.lesson.status})` : 'No lesson'}</li>
                          ))}
                        </ul>
                      </div>
                    ))}
                  </div>
                ))}
              </div>
            ))}
          </div>
        )}

        {(activeNav === 'categories' || activeNav === 'stages' || activeNav === 'units' || activeNav === 'parts') && (
          <div className="space-y-4">
            <h2 className="text-xl font-bold capitalize">{activeNav} Management</h2>
            <div className="bg-slate-900 border border-slate-800 rounded-xl p-4 grid grid-cols-1 md:grid-cols-4 gap-3">
              <input placeholder="Permanent ID (optional)" value={itemId} onChange={(e) => setItemId(e.target.value)} className="px-3 py-2 rounded-lg bg-slate-950 border border-slate-800 text-xs" />
              <input placeholder="Name" value={itemName} onChange={(e) => setItemName(e.target.value)} className="px-3 py-2 rounded-lg bg-slate-950 border border-slate-800 text-xs" />
              {activeNav !== 'categories' && (
                <select value={itemParent} onChange={(e) => setItemParent(e.target.value)} className="px-3 py-2 rounded-lg bg-slate-950 border border-slate-800 text-xs">
                  <option value="">Select Parent...</option>
                  {(activeNav === 'stages' ? categories : activeNav === 'units' ? stages : units).map((p) => (
                    <option key={p.id} value={p.id}>{p.name} ({p.id})</option>
                  ))}
                </select>
              )}
              <button onClick={() => createHierarchyItem(activeNav)} className="px-4 py-2 rounded-lg bg-violet-600 text-xs font-semibold">Add {activeNav.slice(0, -1)}</button>
            </div>
            <div className="bg-slate-900 border border-slate-800 rounded-xl p-4 space-y-2">
              {(activeNav === 'categories' ? categories : activeNav === 'stages' ? stages : activeNav === 'units' ? units : parts).map((item) => (
                <div key={item.id} className="flex items-center justify-between p-2.5 rounded-lg bg-slate-950 border border-slate-800 text-xs">
                  <div>
                    <span className="font-semibold text-white">{item.name}</span>
                    <span className="ml-2 text-slate-500">{item.id} &bull; v{item.content_version} &bull; {item.status}</span>
                  </div>
                  <button onClick={async () => { await apiRequest(`/${activeNav}/${item.id}/archive`, { method: 'POST' }); refreshSection(activeNav); }} className="text-rose-400 hover:underline">Archive</button>
                </div>
              ))}
            </div>
          </div>
        )}

        {activeNav === 'lessons' && (
          <div className="space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-xl font-bold">16-Section Lesson Editor</h2>
              <button onClick={startNewLesson} className="px-3 py-1.5 rounded-lg bg-violet-600 text-xs font-semibold">+ New 16-Section Lesson</button>
            </div>
            {!selectedLesson ? (
              <div className="grid gap-2">
                {lessons.map((l) => (
                  <div key={l.id} onClick={async () => { setSelectedLesson({ ...l, isNew: false }); setLessonRevs((await apiRequest(`/lessons/${l.id}/revisions`)).revisions || []); }} className="cursor-pointer bg-slate-900 border border-slate-800 hover:border-violet-500 rounded-xl p-3 flex justify-between text-xs">
                    <div><div className="font-semibold text-white">{l.title}</div><div className="text-slate-400">{l.id} &bull; Part: {l.part_id}</div></div>
                    <span className="px-2 py-0.5 rounded bg-slate-800 h-fit">v{l.content_version} &bull; {l.status}</span>
                  </div>
                ))}
              </div>
            ) : (
              <div className="bg-slate-900 border border-slate-800 rounded-xl p-4 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <input placeholder="Lesson Title" value={selectedLesson.title} onChange={(e) => setSelectedLesson({ ...selectedLesson, title: e.target.value })} className="flex-1 min-w-[240px] px-3 py-2 rounded-lg bg-slate-950 border border-slate-800 text-sm font-semibold" />
                  <div className="flex gap-2">
                    <button onClick={() => setLessonPreview(!lessonPreview)} className="px-3 py-2 rounded-lg bg-slate-800 text-xs">{lessonPreview ? 'Edit Mode' : 'Preview'}</button>
                    <button onClick={() => saveLesson('draft')} className="px-3 py-2 rounded-lg bg-cyan-700 text-xs font-semibold">Save Draft</button>
                    <button onClick={() => saveLesson('published')} className="px-3 py-2 rounded-lg bg-emerald-600 text-xs font-semibold">Validate & Publish</button>
                    <button onClick={() => setSelectedLesson(null)} className="px-3 py-2 rounded-lg bg-slate-800 text-xs">Close</button>
                  </div>
                </div>
                {lessonPreview ? (
                  <div className="space-y-4 bg-slate-950 p-4 rounded-xl border border-slate-800">
                    {(selectedLesson.sections || []).map((s: any, idx: number) => (
                      <div key={idx}><h3 className="font-bold text-violet-300 text-sm">{s.title}</h3><div className="text-xs text-slate-300 mt-1" dangerouslySetInnerHTML={{ __html: s.content || s.html || '' }} /></div>
                    ))}
                  </div>
                ) : (
                  <div className="space-y-3">
                    {(selectedLesson.sections || []).map((s: any, idx: number) => (
                      <div key={idx} className="bg-slate-950 border border-slate-800 rounded-lg p-3 space-y-1.5">
                        <div className="text-xs font-semibold text-violet-300">{s.title}</div>
                        <textarea rows={3} value={s.content ?? s.html ?? ''} onChange={(e) => {
                          const next = [...selectedLesson.sections];
                          next[idx] = { ...next[idx], content: e.target.value };
                          setSelectedLesson({ ...selectedLesson, sections: next });
                        }} className="w-full px-2.5 py-2 rounded bg-slate-900 border border-slate-800 text-xs text-slate-200" />
                      </div>
                    ))}
                  </div>
                )}
                {lessonRevs.length > 0 && (
                  <div className="text-xs text-slate-400 border-t border-slate-800 pt-3">
                    <div className="font-semibold text-slate-200 mb-1">Revision History ({lessonRevs.length})</div>
                    {lessonRevs.map((r) => <div key={r.id}>v{r.content_version} &bull; {r.edited_by} &bull; {r.change_note} ({r.created_at})</div>)}
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {activeNav === 'questions' && (
          <div className="space-y-4">
            <h2 className="text-xl font-bold">Centralized Question Bank (7 Types)</h2>
            <form onSubmit={createQuestion} className="bg-slate-900 border border-slate-800 rounded-xl p-4 grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
              <select required value={qForm.category_id} onChange={(e) => setQForm({ ...qForm, category_id: e.target.value })} className="px-3 py-2 rounded-lg bg-slate-950 border border-slate-800">
                <option value="">Category...</option>{categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </select>
              <select required value={qForm.unit_id} onChange={(e) => setQForm({ ...qForm, unit_id: e.target.value })} className="px-3 py-2 rounded-lg bg-slate-950 border border-slate-800">
                <option value="">Unit...</option>{units.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
              </select>
              <select required value={qForm.part_id} onChange={(e) => setQForm({ ...qForm, part_id: e.target.value })} className="px-3 py-2 rounded-lg bg-slate-950 border border-slate-800">
                <option value="">Part...</option>{parts.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </select>
              <select value={qForm.question_type} onChange={(e) => setQForm({ ...qForm, question_type: e.target.value })} className="px-3 py-2 rounded-lg bg-slate-950 border border-slate-800">
                {QUESTION_TYPES.map((t) => <option key={t} value={t}>{t}</option>)}
              </select>
              <input required placeholder="Correct Answer (index, true/false, or text)" value={qForm.correctAnswerText} onChange={(e) => setQForm({ ...qForm, correctAnswerText: e.target.value })} className="px-3 py-2 rounded-lg bg-slate-950 border border-slate-800" />
              <input placeholder="Source Reference" value={qForm.source_reference} onChange={(e) => setQForm({ ...qForm, source_reference: e.target.value })} className="px-3 py-2 rounded-lg bg-slate-950 border border-slate-800" />
              <textarea required placeholder="Question Text" value={qForm.question_text} onChange={(e) => setQForm({ ...qForm, question_text: e.target.value })} className="md:col-span-3 px-3 py-2 rounded-lg bg-slate-950 border border-slate-800" />
              <textarea placeholder="Options (one per line)" value={qForm.optionsText} onChange={(e) => setQForm({ ...qForm, optionsText: e.target.value })} className="md:col-span-2 px-3 py-2 rounded-lg bg-slate-950 border border-slate-800" />
              <textarea required placeholder="Answer Explanation" value={qForm.explanation} onChange={(e) => setQForm({ ...qForm, explanation: e.target.value })} className="px-3 py-2 rounded-lg bg-slate-950 border border-slate-800" />
              <button type="submit" className="md:col-span-3 py-2 rounded-lg bg-violet-600 font-semibold">Add Question</button>
            </form>
            <div className="space-y-2">
              {questions.map((q) => (
                <div key={q.id} className="bg-slate-900 border border-slate-800 rounded-xl p-3 text-xs">
                  <div className="flex justify-between"><span className="font-semibold text-white">{q.question_text}</span><span className="text-violet-300">{q.question_type} &bull; {q.difficulty}</span></div>
                  <div className="text-slate-400 mt-1">{q.explanation}</div>
                </div>
              ))}
            </div>
          </div>
        )}

        {activeNav === 'games' && (
          <div className="space-y-4">
            <h2 className="text-xl font-bold">Game Content Configuration</h2>
            <div className="grid gap-3">
              {games.map((g) => (
                <div key={g.id} className="bg-slate-900 border border-slate-800 rounded-xl p-4 flex items-center justify-between text-xs">
                  <div>
                    <div className="font-bold text-white">{g.display_name} ({g.game_mode})</div>
                    <div className="text-slate-400">Min App: {g.min_app_version} &bull; Types: {(g.allowed_question_types || []).join(', ')} &bull; Mapped Qs: {(g.mapped_question_ids || []).length}</div>
                  </div>
                  <button onClick={async () => { await apiRequest(`/games/${g.id}`, { method: 'PUT', body: { enabled: !g.enabled } }); refreshSection('games'); }} className={`px-3 py-1.5 rounded-lg font-semibold ${g.enabled ? 'bg-emerald-600' : 'bg-slate-700'}`}>
                    {g.enabled ? 'Enabled' : 'Disabled'}
                  </button>
                </div>
              ))}
            </div>
          </div>
        )}

        {activeNav === 'validation' && validation && (
          <div className="space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-xl font-bold">Content Validation Report</h2>
              <button onClick={() => refreshSection('validation')} className="px-3 py-1.5 rounded-lg bg-violet-600 text-xs font-semibold">Re-run Validation</button>
            </div>
            <div className="flex gap-3 text-xs">
              <span className="px-3 py-1.5 rounded-lg bg-rose-950 border border-rose-800 text-rose-300">Errors: {validation.summary.errors}</span>
              <span className="px-3 py-1.5 rounded-lg bg-amber-950 border border-amber-800 text-amber-300">Warnings: {validation.summary.warnings}</span>
              <span className="px-3 py-1.5 rounded-lg bg-cyan-950 border border-cyan-800 text-cyan-300">Info: {validation.summary.info}</span>
            </div>
            <div className="space-y-2">
              {(validation.issues || []).map((iss: any, idx: number) => (
                <div key={idx} className="bg-slate-900 border border-slate-800 rounded-lg p-3 text-xs flex justify-between">
                  <div><span className={`font-bold mr-2 ${iss.severity === 'ERROR' ? 'text-rose-400' : iss.severity === 'WARNING' ? 'text-amber-400' : 'text-cyan-400'}`}>[{iss.severity}]</span>{iss.message}</div>
                  <span className="text-slate-500">{iss.entityType}:{iss.entityId}</span>
                </div>
              ))}
              {validation.issues?.length === 0 && <div className="text-emerald-400 text-sm flex items-center gap-2"><CheckCircle2 className="w-4 h-4" /> Zero validation issues — ready to publish.</div>}
            </div>
          </div>
        )}

        {activeNav === 'publishing' && (
          <div className="space-y-4">
            <h2 className="text-xl font-bold">Publishing Gate</h2>
            <div className="bg-slate-900 border border-slate-800 rounded-xl p-4 space-y-3 text-xs">
              <div>Validation status: {validation?.canPublish ? <span className="text-emerald-400 font-bold">READY TO PUBLISH</span> : <span className="text-rose-400 font-bold">BLOCKED ({validation?.summary?.errors || 0} errors)</span>}</div>
              <input placeholder="Min App Version (e.g. 2.0.0)" value={minAppVersion} onChange={(e) => setMinAppVersion(e.target.value)} className="w-full px-3 py-2 rounded-lg bg-slate-950 border border-slate-800" />
              <textarea placeholder="Release Notes" value={releaseNotes} onChange={(e) => setReleaseNotes(e.target.value)} className="w-full px-3 py-2 rounded-lg bg-slate-950 border border-slate-800" />
              <button disabled={!validation?.canPublish} onClick={handlePublish} className="px-4 py-2 rounded-lg bg-emerald-600 disabled:opacity-40 font-semibold">Publish Immutable Release</button>
            </div>
            <div className="bg-slate-900 border border-slate-800 rounded-xl p-4 space-y-3 text-xs">
              <div className="font-semibold text-sm text-indigo-300">Push Latest Release to GitHub OTA</div>
              <p className="text-slate-400">Securely commits the latest published content to <code>ota/remote_content.json</code> using your server-side <code>GITHUB_TOKEN</code>. Installed APKs pick it up silently.</p>
              <input placeholder="Optional OTA announcement banner text" value={otaAnnouncement} onChange={(e) => setOtaAnnouncement(e.target.value)} className="w-full px-3 py-2 rounded-lg bg-slate-950 border border-slate-800" />
              <button onClick={handlePushGitHubOta} className="px-4 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-500 font-semibold">Publish to GitHub OTA</button>
            </div>
          </div>
        )}

        {(activeNav === 'versions' || activeNav === 'rollback') && (
          <div className="space-y-4">
            <h2 className="text-xl font-bold">{activeNav === 'versions' ? 'Version History & Comparison' : 'Rollback Management'}</h2>
            {activeNav === 'versions' && versions.length >= 2 && (
              <div className="bg-slate-900 border border-slate-800 rounded-xl p-4 flex flex-wrap gap-2 items-center text-xs">
                <select value={compareFrom} onChange={(e) => setCompareFrom(e.target.value)} className="px-3 py-1.5 rounded bg-slate-950 border border-slate-800"><option value="">From...</option>{versions.map((v) => <option key={v.id} value={v.version}>v{v.version}</option>)}</select>
                <select value={compareTo} onChange={(e) => setCompareTo(e.target.value)} className="px-3 py-1.5 rounded bg-slate-950 border border-slate-800"><option value="">To...</option>{versions.map((v) => <option key={v.id} value={v.version}>v{v.version}</option>)}</select>
                <button onClick={async () => { if (compareFrom && compareTo) setCompareDiff(await apiRequest(`/versions/compare?from=${compareFrom}&to=${compareTo}`)); }} className="px-3 py-1.5 rounded bg-violet-600 font-semibold">Compare</button>
                {compareDiff && <div className="w-full text-slate-300 mt-2">Added: {compareDiff.added.length} &bull; Modified: {compareDiff.modified.length} &bull; Removed: {compareDiff.removed.length}</div>}
              </div>
            )}
            <div className="space-y-2">
              {versions.map((v) => (
                <div key={v.id} className="bg-slate-900 border border-slate-800 rounded-xl p-4 flex items-center justify-between text-xs">
                  <div>
                    <div className="font-bold text-white">v{v.version} {v.is_active && <span className="ml-2 px-2 py-0.5 rounded bg-emerald-900 text-emerald-300">ACTIVE</span>}</div>
                    <div className="text-slate-400">SHA-256: {String(v.checksum).slice(0, 16)}… &bull; Published by {v.published_by} &bull; {v.published_at}</div>
                    {v.release_notes && <div className="text-slate-300 mt-1">{v.release_notes}</div>}
                  </div>
                  {activeNav === 'rollback' && !v.is_active && (
                    <button onClick={() => handleRollback(v.version)} className="px-3 py-1.5 rounded-lg bg-amber-600 font-semibold">Rollback to v{v.version}</button>
                  )}
                </div>
              ))}
            </div>
          </div>
        )}

        {activeNav === 'sync' && (
          <div className="space-y-4">
            <h2 className="text-xl font-bold">Synchronization Monitoring</h2>
            <div className="bg-slate-900 border border-slate-800 rounded-xl p-4 overflow-x-auto text-xs">
              <table className="w-full text-left">
                <thead className="text-slate-400 border-b border-slate-800">
                  <tr><th className="py-2">Device</th><th>App</th><th>From → To</th><th>Mode</th><th>Bytes</th><th>Status</th><th>Time</th></tr>
                </thead>
                <tbody>
                  {syncLogs.map((l) => (
                    <tr key={l.id} className="border-b border-slate-800/60">
                      <td className="py-2">{l.device_id}</td><td>{l.app_version}</td><td>{l.from_version || '-'} → {l.to_version || '-'}</td>
                      <td>{l.sync_mode}</td><td>{l.bytes_transferred}</td><td>{l.status}</td><td>{l.created_at}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {activeNav === 'keys' && (
          <div className="space-y-4">
            <h2 className="text-xl font-bold">Psycholexicon App Unlock Keys</h2>
            <div className="bg-slate-900 border border-slate-800 rounded-xl p-4 space-y-3 text-xs">
              <p className="text-slate-400">Generate verified <code>PL1-...-LIFE-XXXXXX</code> unlock keys accepted directly by the Psycholexicon Android APK (offline checksum verified, no server needed on the student phone).</p>
              <div className="grid sm:grid-cols-2 gap-2">
                <input placeholder="Student / Recipient Name" value={keyRecipient} onChange={(e) => setKeyRecipient(e.target.value)} className="px-3 py-2 rounded-lg bg-slate-950 border border-slate-800" />
                <select value={keyTier} onChange={(e) => setKeyTier(e.target.value as 'I' | 'A' | 'IA' | 'IAC')} className="px-3 py-2 rounded-lg bg-slate-950 border border-slate-800">
                  <option value="IAC">Complete Full Access (Intermediate + Advanced + Complimentary)</option>
                  <option value="IA">Intermediate + Advanced</option>
                  <option value="I">Intermediate Only</option>
                  <option value="A">Advanced Only</option>
                </select>
              </div>
              <button onClick={handleGenerateAppKey} className="px-4 py-2 rounded-lg bg-violet-600 hover:bg-violet-500 font-semibold">Generate &amp; Copy Unlock Key</button>
            </div>
            <div className="space-y-2">
              {issuedKeys.length === 0 && <div className="text-xs text-slate-400">No unlock keys generated in this browser yet.</div>}
              {issuedKeys.map((k) => (
                <div key={k.id} className="bg-slate-900 border border-slate-800 rounded-xl p-3 flex flex-wrap items-center justify-between gap-2 text-xs">
                  <div>
                    <div className="font-semibold text-white">{k.recipient} <span className="text-violet-400 ml-1">({k.tier})</span></div>
                    <div className="font-mono text-emerald-400 mt-0.5">{k.code}</div>
                    <div className="text-slate-500">{k.createdAt}</div>
                  </div>
                  <button onClick={() => { try { navigator.clipboard.writeText(k.code); } catch {} notify(`Copied ${k.code}`); }} className="px-3 py-1.5 rounded bg-slate-800 hover:bg-slate-700 font-semibold">Copy</button>
                </div>
              ))}
            </div>
          </div>
        )}

        {activeNav === 'learners' && (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-xl font-bold">Learners &amp; Access Control</h2>
                <p className="text-xs text-slate-400">Grant or revoke Premium access for any signed-up app user. Changes sync automatically on next app open.</p>
              </div>
              <button
                onClick={async () => {
                  try {
                    const q = learnerSearch.trim() ? `?q=${encodeURIComponent(learnerSearch.trim())}` : '';
                    const res = await apiRequest(`/admin/learners${q}`);
                    setLearnersList(res.learners || []);
                    notify('Learners list refreshed');
                  } catch (e: any) { notify(e.message || 'Refresh failed'); }
                }}
                className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs font-semibold"
              >
                Refresh
              </button>
            </div>

            <div className="grid grid-cols-2 md:grid-cols-4 gap-3 text-xs">
              <div className="bg-slate-900 border border-slate-800 rounded-xl p-3">
                <div className="text-slate-400">Total Learners</div>
                <div className="text-lg font-bold text-white mt-0.5">{learnersList.length}</div>
              </div>
              <div className="bg-slate-900 border border-slate-800 rounded-xl p-3">
                <div className="text-slate-400">Premium Active</div>
                <div className="text-lg font-bold text-emerald-400 mt-0.5">{learnersList.filter((l) => l.plan === 'premium').length}</div>
              </div>
              <div className="bg-slate-900 border border-slate-800 rounded-xl p-3">
                <div className="text-slate-400">Upgrade Requested</div>
                <div className="text-lg font-bold text-amber-400 mt-0.5">{learnersList.filter((l) => l.plan === 'upgrade_selected').length}</div>
              </div>
              <div className="bg-slate-900 border border-slate-800 rounded-xl p-3">
                <div className="text-slate-400">Free Trial</div>
                <div className="text-lg font-bold text-violet-300 mt-0.5">{learnersList.filter((l) => l.plan === 'free_trial').length}</div>
              </div>
            </div>

            <div className="flex gap-2">
              <input
                value={learnerSearch}
                onChange={(e) => setLearnerSearch(e.target.value)}
                placeholder="Search learner by email or name..."
                className="flex-1 bg-slate-900 border border-slate-700 rounded-lg px-3 py-2 text-xs text-white"
              />
            </div>

            <div className="space-y-2">
              {learnersList
                .filter((l) => {
                  const q = learnerSearch.trim().toLowerCase();
                  if (!q) return true;
                  return String(l.email || '').toLowerCase().includes(q) || String(l.fullName || '').toLowerCase().includes(q);
                })
                .map((l) => (
                  <div key={l.id} className="bg-slate-900 border border-slate-800 rounded-xl p-3 flex flex-wrap items-center justify-between gap-3 text-xs">
                    <div>
                      <div className="font-semibold text-white flex items-center gap-2">
                        <span>{l.fullName}</span>
                        {l.emailVerified && <span className="px-1.5 py-0.5 rounded bg-emerald-950 text-emerald-300 text-[10px]">Verified</span>}
                      </div>
                      <div className="text-slate-400 mt-0.5">{l.email} &bull; {l.provider}</div>
                      <div className="text-slate-500 text-[11px] mt-0.5">Joined {new Date(l.createdAt).toLocaleDateString()}</div>
                    </div>
                    <div className="flex items-center gap-2">
                      <span className={`px-2.5 py-1 rounded-full font-semibold ${
                        l.plan === 'premium'
                          ? 'bg-emerald-900/60 text-emerald-300'
                          : l.plan === 'upgrade_selected'
                          ? 'bg-amber-900/60 text-amber-300'
                          : 'bg-slate-800 text-slate-300'
                      }`}>
                        {l.plan === 'premium' ? 'Premium' : l.plan === 'upgrade_selected' ? 'Upgrade Selected' : 'Free Trial'}
                      </span>
                      {l.plan !== 'premium' ? (
                        <button
                          onClick={async () => {
                            try {
                              const res = await apiRequest(`/admin/learners/${l.id}/plan`, { method: 'PATCH', body: { plan: 'premium' } });
                              setLearnersList((prev) => prev.map((x) => (x.id === l.id ? res.learner : x)));
                              notify(`Granted Premium to ${l.email}`);
                            } catch (e: any) { notify(e.message || 'Update failed'); }
                          }}
                          className="px-3 py-1.5 rounded-lg bg-violet-600 hover:bg-violet-500 text-white font-semibold"
                        >
                          Grant Premium
                        </button>
                      ) : (
                        <button
                          onClick={async () => {
                            try {
                              const res = await apiRequest(`/admin/learners/${l.id}/plan`, { method: 'PATCH', body: { plan: 'free_trial' } });
                              setLearnersList((prev) => prev.map((x) => (x.id === l.id ? res.learner : x)));
                              notify(`Switched ${l.email} to Free Trial`);
                            } catch (e: any) { notify(e.message || 'Update failed'); }
                          }}
                          className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 font-semibold"
                        >
                          Set Free Trial
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              {learnersList.length === 0 && (
                <div className="bg-slate-900 border border-slate-800 rounded-xl p-6 text-center text-xs text-slate-400">
                  No registered learners yet.
                </div>
              )}
            </div>
          </div>
        )}

        {activeNav === 'community_ops' && (
          <div className="space-y-6">
            <div className="flex items-center justify-between">
              <div>
                <h2 className="text-xl font-bold flex items-center gap-2"><Bell className="w-5 h-5 text-violet-400" /> Notifications, Support & Community</h2>
                <p className="text-xs text-slate-400 mt-1">Broadcast real notifications to all learners, resolve support tickets, and moderate community posts.</p>
              </div>
              <button onClick={() => refreshSection('community_ops')} className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs font-semibold">Refresh</button>
            </div>

            <div className="bg-slate-900 border border-slate-800 rounded-xl p-4 space-y-3">
              <h3 className="text-sm font-bold text-white flex items-center gap-2"><Send className="w-4 h-4 text-cyan-400" /> Send Notification to All Learners</h3>
              <input
                value={bcastTitle}
                onChange={(e) => setBcastTitle(e.target.value)}
                placeholder="Notification title (e.g. New Clinical Psychology Unit Live)"
                className="w-full px-3 py-2 rounded-lg bg-slate-950 border border-slate-800 text-xs text-white"
              />
              <textarea
                value={bcastBody}
                onChange={(e) => setBcastBody(e.target.value)}
                rows={3}
                placeholder="Write the notification message..."
                className="w-full px-3 py-2 rounded-lg bg-slate-950 border border-slate-800 text-xs text-white"
              />
              <button
                onClick={async () => {
                  if (!bcastTitle.trim() || !bcastBody.trim()) { notify('Enter both title and message'); return; }
                  try {
                    await apiRequest('/admin/community/notifications/broadcast', {
                      method: 'POST',
                      body: { title: bcastTitle.trim(), body: bcastBody.trim() },
                    });
                    setBcastTitle(''); setBcastBody('');
                    notify('Notification broadcast sent to all learners');
                    refreshSection('community_ops');
                  } catch (e: any) { notify(e.message || 'Broadcast failed'); }
                }}
                className="px-4 py-2 rounded-lg bg-violet-600 hover:bg-violet-500 text-xs font-semibold text-white"
              >
                Send Notification
              </button>
              {broadcasts.length > 0 && (
                <div className="pt-2 space-y-1.5 border-t border-slate-800">
                  <div className="text-[11px] font-semibold text-slate-400">Recent Broadcasts</div>
                  {broadcasts.map((b) => (
                    <div key={b.id} className="bg-slate-950 border border-slate-800 rounded-lg p-2.5 text-xs flex justify-between gap-3">
                      <div>
                        <div className="font-semibold text-white">{b.title}</div>
                        <div className="text-slate-400 mt-0.5">{b.body}</div>
                      </div>
                      <span className="text-[11px] text-slate-500 whitespace-nowrap">{new Date(b.created_at).toLocaleString()}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="bg-slate-900 border border-slate-800 rounded-xl p-4 space-y-3">
              <h3 className="text-sm font-bold text-white flex items-center gap-2"><LifeBuoy className="w-4 h-4 text-emerald-400" /> Support Tickets & Lesson Issue Reports ({supportTickets.length})</h3>
              <div className="space-y-2">
                {supportTickets.map((t) => (
                  <div key={t.id} className="bg-slate-950 border border-slate-800 rounded-lg p-3 text-xs flex flex-wrap items-start justify-between gap-3">
                    <div className="space-y-1 max-w-2xl">
                      <div className="flex items-center gap-2">
                        <span className="px-2 py-0.5 rounded bg-slate-800 text-cyan-300 text-[10px] font-semibold uppercase">{t.category}</span>
                        <span className="font-semibold text-white">{t.subject}</span>
                      </div>
                      <div className="text-slate-300">{t.message}</div>
                      <div className="text-[11px] text-slate-500">
                        From: {t.learner_name || 'Learner'} {t.learner_email ? `(${t.learner_email})` : ''}
                        {t.lesson_id ? ` • Lesson: ${t.lesson_id}` : ''}
                        {t.app_version ? ` • v${t.app_version}` : ''}
                        {' • '}{new Date(t.created_at).toLocaleString()}
                      </div>
                    </div>
                    <div className="flex items-center gap-2">
                      <span className={`px-2 py-0.5 rounded-full text-[11px] font-semibold ${t.status === 'RESOLVED' ? 'bg-emerald-900/60 text-emerald-300' : 'bg-amber-900/60 text-amber-300'}`}>
                        {t.status}
                      </span>
                      <button
                        onClick={async () => {
                          const nextStatus = t.status === 'RESOLVED' ? 'OPEN' : 'RESOLVED';
                          try {
                            await apiRequest(`/admin/community/support/${t.id}`, { method: 'PATCH', body: { status: nextStatus } });
                            setSupportTickets((prev) => prev.map((x) => (x.id === t.id ? { ...x, status: nextStatus } : x)));
                            notify(`Ticket marked ${nextStatus}`);
                          } catch (e: any) { notify(e.message || 'Update failed'); }
                        }}
                        className="px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 font-semibold"
                      >
                        {t.status === 'RESOLVED' ? 'Reopen' : 'Mark Resolved'}
                      </button>
                    </div>
                  </div>
                ))}
                {supportTickets.length === 0 && (
                  <div className="text-center text-xs text-slate-500 py-4">No support tickets submitted yet.</div>
                )}
              </div>
            </div>

            <div className="bg-slate-900 border border-slate-800 rounded-xl p-4 space-y-3">
              <h3 className="text-sm font-bold text-white">Community Feed Moderation ({communityPosts.length})</h3>
              <div className="space-y-2">
                {communityPosts.map((p) => (
                  <div key={p.id} className="bg-slate-950 border border-slate-800 rounded-lg p-3 text-xs flex items-start justify-between gap-3">
                    <div className="space-y-1">
                      <div className="flex items-center gap-2">
                        <span className="font-semibold text-white">{p.author_name}</span>
                        <span className="px-1.5 py-0.5 rounded bg-slate-800 text-violet-300 text-[10px] uppercase">{p.post_type}</span>
                        {p.topic && <span className="text-slate-400 text-[11px]">{p.topic}</span>}
                      </div>
                      <div className="text-slate-300">{p.body}</div>
                      {p.video_url && <div className="text-cyan-400 text-[11px] truncate max-w-xl">Video: {p.video_url}</div>}
                      <div className="text-[11px] text-slate-500">{new Date(p.created_at).toLocaleString()}</div>
                    </div>
                    <button
                      onClick={async () => {
                        try {
                          await apiRequest(`/admin/community/posts/${p.id}`, { method: 'DELETE' });
                          setCommunityPosts((prev) => prev.filter((x) => x.id !== p.id));
                          notify('Post removed');
                        } catch (e: any) { notify(e.message || 'Delete failed'); }
                      }}
                      className="px-2.5 py-1.5 rounded-lg bg-rose-950 hover:bg-rose-900 text-rose-300 font-semibold flex items-center gap-1"
                    >
                      <Trash2 className="w-3.5 h-3.5" /> Delete
                    </button>
                  </div>
                ))}
                {communityPosts.length === 0 && (
                  <div className="text-center text-xs text-slate-500 py-4">No community posts yet.</div>
                )}
              </div>
            </div>
          </div>
        )}

        {activeNav === 'users' && (
          <div className="space-y-4">
            <h2 className="text-xl font-bold">User & Administrator Management</h2>
            <div className="space-y-2">
              {usersList.map((u) => (
                <div key={u.id} className="bg-slate-900 border border-slate-800 rounded-xl p-3 flex justify-between text-xs">
                  <div><span className="font-semibold text-white">{u.name}</span> ({u.email})</div>
                  <span className="px-2 py-0.5 rounded bg-violet-900/60 text-violet-300">{u.role}</span>
                </div>
              ))}
            </div>
          </div>
        )}

        {activeNav === 'settings' && (
          <div className="space-y-4">
            <h2 className="text-xl font-bold">System Settings</h2>
            <div className="bg-slate-900 border border-slate-800 rounded-xl p-4 space-y-3 text-xs">
              <pre className="bg-slate-950 p-3 rounded-lg border border-slate-800 overflow-x-auto">{JSON.stringify(settings, null, 2)}</pre>
              <button onClick={async () => { await apiRequest('/settings', { method: 'PUT', body: { minSupportedAppVersion: minAppVersion, strictValidationGate: true } }); notify('Settings saved'); refreshSection('settings'); }} className="px-4 py-2 rounded-lg bg-violet-600 font-semibold">Save Default Governance Settings</button>
            </div>
          </div>
        )}

        {activeNav === 'audit' && (
          <div className="space-y-4">
            <h2 className="text-xl font-bold">Audit Logs</h2>
            <div className="space-y-2">
              {auditLogs.map((a) => (
                <div key={a.id} className="bg-slate-900 border border-slate-800 rounded-xl p-3 text-xs flex justify-between">
                  <div><span className="font-bold text-cyan-300">{a.action}</span> &bull; {a.entity_type}:{a.entity_id} by {a.actor_email}</div>
                  <span className="text-slate-500">{a.created_at}</span>
                </div>
              ))}
            </div>
          </div>
        )}
      </main>
    </div>
  );
}
