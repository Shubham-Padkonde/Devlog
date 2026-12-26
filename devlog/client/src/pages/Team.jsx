import { useState } from 'react';
import { UserPlus, UserMinus } from 'lucide-react';
import toast from 'react-hot-toast';
import { useWorkspace } from '../hooks/data';
import { Avatar, ProjectIcon, Empty, Modal } from '../components/Kit';
import { requestKey, message } from '../utils/api';

export default function Team() {
  const { user, projects, open } = useWorkspace();
  const [removing, confirm] = useState(null);
  const [busy, set] = useState(false);
  const [send] = useState(requestKey);
  async function remove() {
    set(true);
    try {
      await send('delete', '/projects/' + removing.p._id + '/members/' + removing.m._id);
      confirm(null);
      toast.success('Member removed');
    } catch (e) {
      toast.error(message(e));
    } finally {
      set(false);
    }
  }
  return (
    <div className="directory">
      <h1>Team</h1>
      {!projects.length && (
        <Empty
          title="Create a project to invite teammates"
          label="New project"
          action={() => open({ type: 'project' })}
        />
      )}
      {projects.map((p) => (
        <section key={p._id}>
          <div className="page-heading">
            <ProjectIcon icon={p.icon} />
            <h2>{p.name}</h2>
            {p.createdBy === user._id && (
              <button className="btn" onClick={() => open({ type: 'invite', p })}>
                <UserPlus size={15} />
                Invite
              </button>
            )}
          </div>
          {p.members.map((m) => (
            <div className="person" key={m._id}>
              <Avatar user={m} size={32} />
              <div>
                <strong>{m.name}</strong>
              </div>
              <span>{p.createdBy === m._id ? 'Owner' : 'Member'}</span>
              {user._id === p.createdBy && m._id !== user._id && (
                <button
                  className="icon-btn"
                  aria-label={'Remove ' + m.name + ' from ' + p.name}
                  onClick={() => confirm({ m, p })}
                >
                  <UserMinus />
                </button>
              )}
            </div>
          ))}
        </section>
      ))}
      {removing &&
        projects.some(
          (p) => p._id === removing.p._id && p.members.some((m) => m._id === removing.m._id)
        ) && (
          <Modal label="Remove member" close={() => confirm(null)}>
            <p>
              Remove {removing.m.name} from {removing.p.name}? Their issues will become unassigned.
            </p>
            <div className="actions">
              <button className="btn" onClick={() => confirm(null)}>
                Cancel
              </button>
              <button className="btn danger" disabled={busy} onClick={remove}>
                Remove
              </button>
            </div>
          </Modal>
        )}
    </div>
  );
}
