import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { toast } from 'react-hot-toast';
import { useDraftSave } from '../hooks/useDraft';
import { useDelayed, useWorkspace } from '../hooks/data';
import { api, cache, get, message, requestKey } from '../utils/api';
import { when } from '../utils/handoff';
import { Avatar, Failure, Modal, SearchField } from './Kit';

const refreshInvitations = () => cache.invalidateQueries({ queryKey: ['invitations'] });
const roleName = (role) => role === 'viewer' ? 'Viewer' : 'Member';

export function Invite({ project, close }) {
  const [email, setEmail] = useState('');
  const [role, choose] = useState('member');
  const [busy, save] = useDraftSave(close);
  const [error, report] = useState('');
  const [send] = useState(requestKey);
  const search = useDelayed(email.trim());
  const complete = search === email.trim() && /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(search);
  const path = '/projects/' + project._id;
  const candidate = useQuery({
    queryKey: ['candidates', project._id, search, project.revision],
    enabled: complete,
    queryFn: async ({ signal }) =>
      (await api.post(path + '/candidates', { email: search }, { signal })).data,
    gcTime: 0,
  });
  const pending = useQuery({
    queryKey: ['invitations', 'outgoing', project._id, project.revision],
    queryFn: ({ signal }) => get(path + '/invitations', {}, signal),
    refetchInterval: 30000,
    gcTime: 0,
  });
  const recipient = candidate.data?.[0];
  const invited = pending.data?.some((i) => i.recipient._id === recipient?._id);
  function change(invitation) {
    report('');
    save(
      () => invitation
        ? send('delete', path + '/invitations/' + invitation._id)
        : send('post', path + '/invitations', { userId: recipient._id, role }),
      () => {
        refreshInvitations();
        if (!invitation) {
          toast.success('Invitation pending in DevLog');
          close();
        } else toast.success('Invitation revoked');
      },
      (err) => {
        report(message(err));
        refreshInvitations();
      }
    );
  }

  return (
    <Modal label={'Invite to ' + project.name} close={close} busy={busy}>
      <p>Choose an existing DevLog account. They must accept in DevLog. No email will be sent.</p>
      <fieldset className="invite-fields" disabled={busy}>
        <SearchField value={email} set={setEmail} placeholder="Account email" email />
        {!complete ? (
          <small>Enter the full account email.</small>
        ) : candidate.isPending ? (
          <small>Checking account…</small>
        ) : candidate.isError ? (
          <Failure retry={candidate.refetch} />
        ) : recipient ? (
          <>
            <div className="person">
              <Avatar user={recipient} />
              <strong>{recipient.name}</strong>
              {invited && <span>Pending</span>}
            </div>
            {!invited && (
              <>
                <label>Project role
                  <select value={role} onChange={(e) => choose(e.target.value)}>
                    <option value="member">Member</option>
                    <option value="viewer">Viewer</option>
                  </select>
                </label>
                <small>{role === 'viewer'
                  ? 'Viewers can read project work and mark their own updates as seen.'
                  : 'Members can create and edit issues, comment and review.'}</small>
                <button type="button" className="btn primary" onClick={() => change()}>Send invitation</button>
              </>
            )}
          </>
        ) : (
          <small>No matching account outside this project.</small>
        )}
      </fieldset>
      {error && <p role="alert">{error}</p>}
      {pending.isError ? <Failure retry={pending.refetch} /> : !!pending.data?.length && (
        <section className="invitation-list" aria-label="Pending invitations">
          <h3>Pending invitations</h3>
          {pending.data.map((i) => (
            <div key={i._id} className="invite-row">
              <div>
                <strong>{i.recipient.name} · {roleName(i.role)}</strong>
                <small>Expires {when(i.expiresAt)}</small>
              </div>
              <button className="btn" disabled={busy} onClick={() => change(i)}>Revoke</button>
            </div>
          ))}
        </section>
      )}
    </Modal>
  );
}

function Invitation({ invitation }) {
  const [busy, save] = useDraftSave();
  const [send] = useState(requestKey);
  function respond(action) {
    save(
      () => send('post', '/projects/invitations/' + invitation._id + '/respond', { action }),
      () => {
        refreshInvitations();
        toast.success(action === 'accept' ? 'Project joined' : 'Invitation declined');
      },
      (err) => {
        refreshInvitations();
        toast.error(message(err));
      }
    );
  }
  return (
    <div className="invite-row">
      <div>
        <strong>{invitation.projectName} · {roleName(invitation.role)}</strong>
        <small>Invited by {invitation.invitedBy} · Expires {when(invitation.expiresAt)}</small>
      </div>
      <div className="actions">
        <button className="btn" disabled={busy} onClick={() => respond('decline')}>Decline</button>
        <button className="btn tinted" disabled={busy} onClick={() => respond('accept')}>Accept</button>
      </div>
    </div>
  );
}

export function Inbox() {
  const { invitations } = useWorkspace();
  if (invitations.isError)
    return <button className="notice" onClick={() => invitations.refetch()}>Invitations unavailable. Retry</button>;
  if (!invitations.data?.length) return null;
  return (
    <section className="invitation-list" aria-label="Project invitations">
      <h2>Project invitations</h2>
      {invitations.data.map((i) => <Invitation key={i._id} invitation={i} />)}
    </section>
  );
}
