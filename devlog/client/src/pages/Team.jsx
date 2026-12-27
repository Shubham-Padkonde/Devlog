import { useState } from 'react';
import { UserPlus, UserMinus } from 'lucide-react';
import toast from 'react-hot-toast';
import { useWorkspace } from '../hooks/data';
import { useDraftSave } from '../hooks/useDraft';
import { Avatar, ProjectIcon, Empty, Modal } from '../components/Kit';
import { Inbox } from '../components/Invitations';
import { requestKey, message } from '../utils/api';

function AccessChange({ intent, close }) {
  const { project, member, role } = intent;
  const [send] = useState(requestKey);
  const [busy, save] = useDraftSave(close);
  const [error, report] = useState('');
  const path = '/projects/' + project._id + '/members/' + member._id;
  const expectedRevision = project.revision;
  function submit() {
    report('');
    save(
      () => role
        ? send('put', path, { role, expectedRevision })
        : send('delete', path, { expectedRevision }),
      () => {
        close();
        toast.success(role ? 'Project access updated' : 'Member removed');
      },
      (err) => report(message(err))
    );
  }
  return (
    <Modal label={role ? 'Change project access' : 'Remove member'} close={close} busy={busy}>
      <p className="project-warning">
        {role ? 'Make ' + member.name + ' a ' + role + ' on ' + project.name + '?'
          : 'Remove ' + member.name + ' from ' + project.name + '?'}
        {role === 'member'
          ? ' They will be able to create and edit issues, comment and review.'
          : ' Their issues will become unassigned and their open review requests will be cancelled.'}
      </p>
      {error && <p role="alert">{error}</p>}
      <div className="actions">
        <button data-focus className="btn" disabled={busy} onClick={close}>Cancel</button>
        <button className={'btn ' + (role ? 'primary' : 'delete-confirm')} disabled={busy} onClick={submit}>
          {role ? 'Change access' : 'Remove'}
        </button>
      </div>
    </Modal>
  );
}

export default function Team() {
  const { user, projects, open, invitations } = useWorkspace();
  const [intent, confirm] = useState(null);
  const manageable = intent && projects.some((p) =>
    p._id === intent.project._id && p.createdBy === user._id && p.members.some((m) => m._id === intent.member._id)
  );
  return (
    <div className="directory">
      <h1>Team</h1>
      <Inbox />
      {!projects.length && !invitations.data?.length && (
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
            {p.createdBy === user._id && !p.sample && (
              <button className="btn" onClick={() => open({ type: 'invite', p })}>
                <UserPlus size={15} />
                Invite
              </button>
            )}
          </div>
          {p.sample && <p className="team-note">This fictional practice project is private.</p>}
          {p.members.map((m) => {
            const owner = m._id === p.createdBy;
            const viewer = p.viewers?.includes(m._id);
            return (
              <div className="person" key={m._id}>
                <Avatar user={m} size={32} />
                <div><strong>{m.name}</strong></div>
                {user._id === p.createdBy && !owner ? (
                  <>
                    <div className="role-select">
                      <select aria-label={'Role for ' + m.name + ' in ' + p.name}
                        value={viewer ? 'viewer' : 'member'}
                        onChange={(e) => confirm({ project: p, member: m, role: e.target.value })}>
                        <option value="member">Member</option>
                        <option value="viewer">Viewer</option>
                      </select>
                    </div>
                    <button className="icon-btn" aria-label={'Remove ' + m.name + ' from ' + p.name}
                      onClick={() => confirm({ project: p, member: m })}>
                      <UserMinus />
                    </button>
                  </>
                ) : <span>{owner ? 'Owner' : viewer ? 'Viewer' : 'Member'}</span>}
              </div>
            );
          })}
        </section>
      ))}
      {manageable && <AccessChange intent={intent} close={() => confirm(null)} />}
    </div>
  );
}
