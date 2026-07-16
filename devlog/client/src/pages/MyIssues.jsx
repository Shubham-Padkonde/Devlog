import { useState, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { useProjects } from '../hooks/useProjects';
import Sidebar from '../components/Sidebar';
import Avatar from '../components/Avatar';
import api from '../utils/api';

const PRIORITY_COLOR = {
  critical: '#f87171',
  high: '#fb923c',
  medium: '#facc15',
  low: '#4ade80',
};

const STATUS_LABEL = {
  backlog: 'Backlog',
  'in-progress': 'In Progress',
  review: 'Review',
  done: 'Done',
};

const STATUS_COLOR = {
  backlog: '#918fa1',
  'in-progress': '#6C63FF',
  review: '#facc15',
  done: '#4ade80',
};

export default function MyIssues() {
  const { user } = useAuth();
  const { projects, loading: projectsLoading } = useProjects();
  const navigate = useNavigate();
  const [issues, setIssues] = useState([]);
  const [loading, setLoading] = useState(true);
  const [filterStatus, setFilterStatus] = useState('');
  const [filterPrio, setFilterPrio] = useState('');

  useEffect(() => {
    if (projectsLoading || !projects.length) {
      if (!projectsLoading) setLoading(false);
      return;
    }

    let cancelled = false;
    async function fetchAll() {
      setLoading(true);
      try {
        const results = await Promise.all(
          projects.map(p => api.get(`/issues?projectId=${p._id}`).then(r => r.data.map(i => ({ ...i, _projectName: p.name, _projectId: p._id }))))
        );
        if (!cancelled) {
          const mine = results.flat().filter(i => i.assignee?._id === user._id);
          setIssues(mine);
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    fetchAll();
    return () => { cancelled = true; };
  }, [projects, projectsLoading, user._id]);

  const filtered = issues.filter(i => {
    if (filterStatus && i.status !== filterStatus) return false;
    if (filterPrio && i.priority !== filterPrio) return false;
    return true;
  });

  const grouped = { backlog: [], 'in-progress': [], review: [], done: [] };
  filtered.forEach(i => grouped[i.status]?.push(i));

  return (
    <div style={{ display: 'flex', minHeight: '100vh', background: '#0D0D0F', fontFamily: 'Inter, sans-serif' }}>
      <Sidebar onNewIssue={() => {}} />

      <main style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column' }}>
        <header style={{
          height: 56, display: 'flex', alignItems: 'center', justifyContent: 'space-between',
          padding: '0 24px', background: '#0D0D0F', borderBottom: '1px solid #1E1E22',
          position: 'sticky', top: 0, zIndex: 40,
        }}>
          <h1 style={{ fontSize: 20, fontWeight: 700, color: '#e4e1ee', margin: 0, letterSpacing: '-0.02em' }}>My Issues</h1>
          <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
            <select value={filterStatus} onChange={e => setFilterStatus(e.target.value)}
              style={{ background: '#09090B', border: '1px solid #1E1E22', borderRadius: 6, padding: '6px 10px', color: filterStatus ? '#e4e1ee' : '#918fa1', fontSize: 12, fontFamily: 'Inter, sans-serif', outline: 'none', cursor: 'pointer' }}>
              <option value="">All statuses</option>
              {Object.keys(STATUS_LABEL).map(s => <option key={s} value={s}>{STATUS_LABEL[s]}</option>)}
            </select>
            <select value={filterPrio} onChange={e => setFilterPrio(e.target.value)}
              style={{ background: '#09090B', border: '1px solid #1E1E22', borderRadius: 6, padding: '6px 10px', color: filterPrio ? '#e4e1ee' : '#918fa1', fontSize: 12, fontFamily: 'Inter, sans-serif', outline: 'none', cursor: 'pointer' }}>
              <option value="">All priorities</option>
              {['critical', 'high', 'medium', 'low'].map(p => <option key={p} value={p}>{p.charAt(0).toUpperCase() + p.slice(1)}</option>)}
            </select>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, paddingLeft: 16, borderLeft: '1px solid #1E1E22' }}>
              <Avatar user={user} size="sm" />
              <span style={{ fontSize: 12, fontWeight: 500, color: '#e4e1ee' }}>{user?.name}</span>
            </div>
          </div>
        </header>

        <div style={{ padding: 24, overflowY: 'auto', flex: 1 }}>
          {loading ? (
            <div style={{ display: 'flex', justifyContent: 'center', padding: 64 }}>
              <div style={{ width: 24, height: 24, border: '2px solid #6C63FF', borderTopColor: 'transparent', borderRadius: '50%', animation: 'spin 0.7s linear infinite' }} />
              <style>{`@keyframes spin { to { transform: rotate(360deg); } }`}</style>
            </div>
          ) : filtered.length === 0 ? (
            <div style={{ textAlign: 'center', padding: '80px 24px', border: '1px dashed #1E1E22', borderRadius: 8 }}>
              <span className="material-symbols-outlined" style={{ fontSize: 48, color: '#2a2933', display: 'block', marginBottom: 12 }}>assignment_late</span>
              <p style={{ color: '#918fa1', fontSize: 14 }}>No issues assigned to you yet</p>
            </div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 32 }}>
              {/* Summary chips */}
              <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap' }}>
                {Object.entries(grouped).map(([status, list]) => list.length > 0 && (
                  <div key={status} style={{ display: 'flex', alignItems: 'center', gap: 8, background: '#141416', border: '1px solid #1E1E22', borderRadius: 6, padding: '8px 14px' }}>
                    <div style={{ width: 8, height: 8, borderRadius: '50%', background: STATUS_COLOR[status] }} />
                    <span style={{ fontSize: 13, color: '#e4e1ee', fontWeight: 600 }}>{list.length}</span>
                    <span style={{ fontSize: 12, color: '#918fa1' }}>{STATUS_LABEL[status]}</span>
                  </div>
                ))}
              </div>

              {/* Issue list */}
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                {filtered.map(issue => (
                  <div
                    key={issue._id}
                    onClick={() => navigate(`/projects/${issue._projectId}/board`)}
                    style={{
                      background: '#141416', border: '1px solid #1E1E22', borderRadius: 8,
                      padding: '14px 16px', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 16,
                      transition: 'border-color 0.15s',
                    }}
                    onMouseEnter={e => e.currentTarget.style.borderColor = '#6C63FF'}
                    onMouseLeave={e => e.currentTarget.style.borderColor = '#1E1E22'}
                  >
                    {/* Priority dot */}
                    <div style={{ width: 8, height: 8, borderRadius: '50%', background: PRIORITY_COLOR[issue.priority] || '#918fa1', flexShrink: 0 }} />

                    {/* Issue ID */}
                    <span style={{ fontSize: 11, fontFamily: 'monospace', color: '#918fa1', fontWeight: 600, flexShrink: 0, minWidth: 60 }}>
                      {issue.issueId}
                    </span>

                    {/* Title */}
                    <span style={{ fontSize: 14, color: '#e4e1ee', flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {issue.title}
                    </span>

                    {/* Project name */}
                    <span style={{ fontSize: 11, color: '#6C63FF', background: 'rgba(108,99,255,0.1)', padding: '2px 8px', borderRadius: 4, flexShrink: 0 }}>
                      {issue._projectName}
                    </span>

                    {/* Status badge */}
                    <span style={{ fontSize: 11, color: STATUS_COLOR[issue.status], background: `${STATUS_COLOR[issue.status]}18`, padding: '2px 8px', borderRadius: 4, flexShrink: 0, fontWeight: 600 }}>
                      {STATUS_LABEL[issue.status]}
                    </span>

                    <span className="material-symbols-outlined ms-sm" style={{ color: '#464555', flexShrink: 0 }}>arrow_forward</span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      </main>
    </div>
  );
}
