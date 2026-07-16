import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useProjects } from '../hooks/useProjects';
import { useAuth } from '../context/AuthContext';
import Sidebar from '../components/Sidebar';
import Avatar from '../components/Avatar';
import NewIssueModal from '../components/NewIssueModal';
import toast from 'react-hot-toast';

function NewProjectModal({ onClose, onCreate }) {
  const [name, setName] = useState('');
  const [desc, setDesc] = useState('');
  const [loading, setLoading] = useState(false);
  const focus = e => { e.target.style.borderColor = '#6C63FF'; e.target.style.boxShadow = '0 0 0 1px #6C63FF'; };
  const blur  = e => { e.target.style.borderColor = '#1E1E22'; e.target.style.boxShadow = 'none'; };

  const submit = async e => {
    e.preventDefault();
    if (!name.trim()) return toast.error('Name required');
    setLoading(true);
    try { await onCreate(name.trim(), desc); onClose(); toast.success('Project created'); }
    catch (err) { toast.error(err.response?.data?.message || 'Failed'); }
    finally { setLoading(false); }
  };

  return (
    <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.6)', zIndex: 60, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 }}>
      <div style={{ background: '#141416', border: '1px solid #1E1E22', borderRadius: 8, width: '100%', maxWidth: 420, boxShadow: '0 20px 60px rgba(0,0,0,0.5)' }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '14px 16px', borderBottom: '1px solid #1E1E22' }}>
          <span style={{ fontWeight: 600, fontSize: 15, color: '#e4e1ee' }}>New Project</span>
          <button onClick={onClose} style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#918fa1', padding: 4, borderRadius: 4 }}>
            <span className="material-symbols-outlined ms-sm">close</span>
          </button>
        </div>
        <form onSubmit={submit} style={{ padding: 16, display: 'flex', flexDirection: 'column', gap: 14 }}>
          <div>
            <label style={{ fontSize: 11, fontWeight: 500, color: '#918fa1', letterSpacing: '0.06em', textTransform: 'uppercase', marginBottom: 5, display: 'block' }}>Project Name *</label>
            <input autoFocus value={name} onChange={e => setName(e.target.value)} placeholder="e.g. Cloud API" onFocus={focus} onBlur={blur}
              style={{ width: '100%', background: '#09090B', border: '1px solid #1E1E22', borderRadius: 4, padding: '8px 12px', color: '#e4e1ee', fontSize: 13, fontFamily: 'Inter, sans-serif', outline: 'none', transition: 'border-color 0.15s, box-shadow 0.15s' }} />
          </div>
          <div>
            <label style={{ fontSize: 11, fontWeight: 500, color: '#918fa1', letterSpacing: '0.06em', textTransform: 'uppercase', marginBottom: 5, display: 'block' }}>Description</label>
            <textarea value={desc} onChange={e => setDesc(e.target.value)} placeholder="What is this project about?" rows={3} onFocus={focus} onBlur={blur}
              style={{ width: '100%', background: '#09090B', border: '1px solid #1E1E22', borderRadius: 4, padding: '8px 12px', color: '#e4e1ee', fontSize: 13, fontFamily: 'Inter, sans-serif', outline: 'none', resize: 'none', transition: 'border-color 0.15s, box-shadow 0.15s' }} />
          </div>
          <div style={{ display: 'flex', gap: 10, paddingTop: 4 }}>
            <button type="button" onClick={onClose} className="dl-btn-ghost" style={{ flex: 1, justifyContent: 'center' }}>Cancel</button>
            <button type="submit" disabled={loading} className="dl-btn-primary" style={{ flex: 1, justifyContent: 'center' }}>
              {loading ? 'Creating…' : 'Create Project'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

export default function Projects() {
  const { user } = useAuth();
  const { projects, loading, createProject } = useProjects();
  const navigate = useNavigate();
  const [showNewProject, setShowNewProject] = useState(false);
  const [showNewIssue, setShowNewIssue] = useState(false);

  return (
    <div style={{ display: 'flex', minHeight: '100vh', background: '#0D0D0F', fontFamily: 'Inter, sans-serif' }}>
      <Sidebar onNewIssue={() => setShowNewIssue(true)} />

      <main style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column' }}>
        <header style={{
          height: 56, display: 'flex', alignItems: 'center', justifyContent: 'space-between',
          padding: '0 24px', background: '#0D0D0F', borderBottom: '1px solid #1E1E22',
          position: 'sticky', top: 0, zIndex: 40,
        }}>
          <h1 style={{ fontSize: 20, fontWeight: 700, color: '#e4e1ee', margin: 0, letterSpacing: '-0.02em' }}>Projects</h1>
          <div style={{ display: 'flex', alignItems: 'center', gap: 16 }}>
            <button onClick={() => setShowNewProject(true)} className="dl-btn-primary" style={{ fontSize: 12, padding: '7px 14px' }}>
              <span className="material-symbols-outlined ms-xs">add</span>
              New Project
            </button>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, paddingLeft: 16, borderLeft: '1px solid #1E1E22' }}>
              <Avatar user={user} size="sm" />
              <span style={{ fontSize: 12, fontWeight: 500, color: '#e4e1ee' }}>{user?.name}</span>
            </div>
          </div>
        </header>

        <div style={{ padding: 24, overflowY: 'auto', flex: 1 }}>
          <p style={{ fontSize: 13, color: '#918fa1', marginBottom: 24, marginTop: 0 }}>
            {projects.length} project{projects.length !== 1 ? 's' : ''} in your workspace
          </p>

          {loading ? (
            <div style={{ display: 'flex', justifyContent: 'center', padding: 64 }}>
              <div style={{ width: 24, height: 24, border: '2px solid #6C63FF', borderTopColor: 'transparent', borderRadius: '50%', animation: 'spin 0.7s linear infinite' }} />
              <style>{`@keyframes spin { to { transform: rotate(360deg); } }`}</style>
            </div>
          ) : projects.length === 0 ? (
            <div style={{ textAlign: 'center', padding: '80px 24px', border: '1px dashed #1E1E22', borderRadius: 8 }}>
              <span className="material-symbols-outlined" style={{ fontSize: 48, color: '#2a2933', display: 'block', marginBottom: 12 }}>folder_open</span>
              <p style={{ color: '#918fa1', fontSize: 14, marginBottom: 16 }}>No projects yet</p>
              <button onClick={() => setShowNewProject(true)} className="dl-btn-primary">Create your first project</button>
            </div>
          ) : (
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(300px, 1fr))', gap: 16 }}>
              {projects.map(p => (
                <div
                  key={p._id}
                  onClick={() => navigate(`/projects/${p._id}/board`)}
                  style={{
                    background: '#141416', border: '1px solid #1E1E22', borderRadius: 8,
                    padding: 20, cursor: 'pointer', transition: 'border-color 0.15s, transform 0.1s',
                  }}
                  onMouseEnter={e => e.currentTarget.style.borderColor = '#6C63FF'}
                  onMouseLeave={e => e.currentTarget.style.borderColor = '#1E1E22'}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: 12 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                      <div style={{ width: 32, height: 32, borderRadius: 6, background: 'rgba(108,99,255,0.15)', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
                        <span className="material-symbols-outlined ms-sm" style={{ color: '#6C63FF' }}>folder</span>
                      </div>
                      <div>
                        <h4 style={{ fontSize: 15, fontWeight: 600, color: '#e4e1ee', margin: 0 }}>{p.name}</h4>
                        <p style={{ fontSize: 12, color: '#918fa1', margin: '2px 0 0' }}>
                          {p.members.length} member{p.members.length !== 1 ? 's' : ''}
                        </p>
                      </div>
                    </div>
                    <span className="material-symbols-outlined ms-sm" style={{ color: '#464555', flexShrink: 0 }}>arrow_forward</span>
                  </div>

                  <p style={{ fontSize: 13, color: '#918fa1', margin: '0 0 16px', lineHeight: 1.5 }}>
                    {p.description || 'No description'}
                  </p>

                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <div style={{ display: 'flex' }}>
                      {p.members.slice(0, 4).map(m => (
                        <div key={m._id} style={{ marginRight: -6 }}>
                          <Avatar user={m} size="xs" borderColor="#141416" />
                        </div>
                      ))}
                    </div>
                    <span style={{ fontSize: 11, color: '#4ade80', background: 'rgba(74,222,128,0.1)', padding: '2px 8px', borderRadius: 4, fontWeight: 600 }}>
                      Active
                    </span>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </main>

      {showNewProject && <NewProjectModal onClose={() => setShowNewProject(false)} onCreate={createProject} />}
      {showNewIssue && (
        <NewIssueModal
          defaultStatus="backlog"
          members={[]}
          onClose={() => setShowNewIssue(false)}
          onCreate={async () => { toast('Select a project first'); setShowNewIssue(false); }}
        />
      )}
    </div>
  );
}
