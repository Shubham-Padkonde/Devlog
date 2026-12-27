import { statuses } from './config';

export const issueLink = (issue) => '/projects/' + issue.project + '/board?issue=' + issue._id;
export const nameOf = (project, id) =>
  project.members.find((member) => member._id === id)?.name || 'Former member';

const timestamp = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
export const when = (value) => timestamp.format(new Date(value));

export function describe(event, project, user) {
  const actor = event.actor === user._id ? 'You' : nameOf(project, event.actor);
  const subject = event.subject === user._id ? 'you' : nameOf(project, event.subject);
  const lane = project.workflow?.find((column) => column.id === event.status);
  const destination = lane?.name || statuses[event.category || event.status] || 'an archived status';
  const actions = {
    'project.created': 'created this project',
    'project.edited': 'updated project details',
    'member.added': event.actor === event.subject ? 'joined the project' : 'added ' + subject,
    'member.role': 'changed access for ' + subject + ' to ' + event.role,
    'member.removed': 'removed a project member',
    'issue.created': 'created the issue' + (event.subject ? ' and assigned it to ' + subject : ''),
    'issue.assigned': event.subject ? 'assigned the issue to ' + subject : 'cleared the assignment',
    'issue.moved': 'moved the issue to ' + destination,
    'issue.linked': 'linked an issue',
    'issue.unlinked': 'removed an issue link',
    'issue.blocked': 'marked this issue as blocked',
    'issue.unblocked': 'cleared the last blocker',
    'issue.edited': 'edited the issue',
    'issue.commented': 'left a comment',
    'review.requested': 'requested a review from ' + subject,
    'review.approved': 'approved the review',
    'review.changes': 'requested changes',
    'review.cancelled': 'cancelled the review',
  };
  return actor + ' ' + (actions[event.kind] || 'updated the project');
}
