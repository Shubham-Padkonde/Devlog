import { available } from '../utils/shortcuts';
import { useRef, useEffect, useLayoutEffect, useState } from 'react';
import {
  Box,
  Layers,
  Smartphone,
  PenTool,
  Globe,
  Zap,
  X,
  Search,
  CircleDashed,
  CircleCheck,
  CircleAlert,
  UserRound,
  ArrowRight,
} from 'lucide-react';
import { priorities, statuses, labels } from '../utils/config';

const icons = { layers: Layers, box: Box, phone: Smartphone, pen: PenTool, globe: Globe, bolt: Zap };
export function ProjectIcon({ icon = 'layers', size = 17 }) {
  const Icon = icons[icon] || Layers;
  return (
    <span className={'project-icon ' + icon}>
      <Icon size={size} strokeWidth={2.2} />
    </span>
  );
}
export function Logo() {
  return (
    <span className="logo">
      <img src="/favicon.svg" alt="" width="30" height="30" />
      DevLog
    </span>
  );
}

export function Avatar({ user, size = 27 }) {
  return (
    <span className="avatar" title={user?.name || 'Unassigned'} style={{ width: size, height: size }}>
      {user?.avatar ? (
        <img src={user.avatar} loading="lazy" alt={user.name} width={size} height={size} />
      ) : user ? (
        user.name
          .split(/\s+/)
          .slice(0, 2)
          .map((n) => n[0])
          .join('')
          .toUpperCase()
      ) : (
        <UserRound size={size * 0.56} />
      )}
    </span>
  );
}
export function Faces({ members, size = 30 }) {
  return (
    <span className="faces">
      {members.slice(0, 4).map((m) => (
        <Avatar key={m._id} user={m} size={size} />
      ))}
      {members.length > 4 && (
        <span className="avatar extra" style={{ width: size, height: size }}>
          +{members.length - 4}
        </span>
      )}
    </span>
  );
}

export function Status({ value, iconOnly, name }) {
  return (
    <span className={'status ' + value} title={name || statuses[value]}>
      {value === 'backlog' ? (
        <CircleDashed size={17} strokeWidth={2.4} />
      ) : value === 'done' ? (
        <CircleCheck size={18} fill="currentColor" className="check-icon" />
      ) : (
        <svg width="18" height="18" viewBox="0 0 18 18" fill="none">
          <circle cx="9" cy="9" r="7.1" stroke="currentColor" strokeWidth="1.9" />
          <path
            d={value === 'review' ? 'M9 4.3a4.7 4.7 0 1 1-4.7 4.7H9Z' : 'M9 4.3a4.7 4.7 0 0 1 0 9.4Z'}
            fill="currentColor"
          />
        </svg>
      )}
      {!iconOnly && (name || statuses[value])}
    </span>
  );
}
export function Priority({ value }) {
  const count = ['low', 'medium', 'high'].indexOf(value) + 1;
  return (
    <span className={'priority ' + value}>
      {value === 'critical' ? (
        <CircleAlert size={15} />
      ) : (
        <svg width="15" height="14" viewBox="0 0 15 14">
          {[0, 1, 2].map((i) => (
            <rect
              key={i}
              x={1 + i * 5}
              y={9 - i * 3.5}
              width="3.2"
              height={4 + i * 3.5}
              rx=".85"
              fill={i < count ? 'currentColor' : 'var(--bar)'}
            />
          ))}
        </svg>
      )}
      {priorities[value]}
    </span>
  );
}
export function Tag({ value }) {
  return value && <span className={labels.includes(value) ? 'tag tag-' + value : 'tag'}>{value}</span>;
}
export function Modal({ label, close, children, drawer = false, busy = false }) {
  const ref = useRef(null);
  useLayoutEffect(() => {
    const node = ref.current;
    const previous = document.activeElement;
    node.showModal();
    node.querySelector('[data-focus]')?.focus();
    return () => {
      node.close();
      if (previous?.isConnected && previous !== document.body && document.activeElement === document.body)
        previous.focus({ preventScroll: true });
    };
  }, []);
  return (
    <dialog
      ref={ref}
      aria-label={label}
      aria-busy={busy}
      className={drawer ? 'drawer' : 'modal'}
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) close();
      }}
      onClick={(e) => {
        if (!busy && e.target === ref.current) close();
      }}
    >
      <div className="dialog-body">
        <header className="dialog-header">
          <h2>{label}</h2>
          <button className="icon-btn" aria-label="Close" disabled={busy} onClick={close}>
            <X />
          </button>
        </header>
        {children}
      </div>
    </dialog>
  );
}
export function SearchField({ value, set, placeholder = 'Search issues', email = false }) {
  const ref = useRef(null);
  useEffect(() => {
    function focus(e) {
      if (e.key === '/' && !e.shiftKey && available(e, true)) {
        e.preventDefault();
        ref.current?.focus();
      }
    }
    window.addEventListener('keydown', focus);
    return () => window.removeEventListener('keydown', focus);
  }, []);
  return (
    <label className="search">
      <Search size={16} />
      <input
        ref={ref}
        value={value}
        onChange={(e) => set(e.target.value)}
        aria-label={placeholder}
        placeholder={placeholder}
        maxLength={email ? 254 : 80}
        type={email ? 'email' : 'text'}
        data-focus={email ? true : undefined}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            set('');
            ref.current.blur();
          }
        }}
      />
      {value ? (
        <button aria-label="Clear search" onClick={() => set('')}>
          <X size={14} />
        </button>
      ) : (
        !email && <kbd>/</kbd>
      )}
    </label>
  );
}
export function Popover({ trigger, children, label, active }) {
  const [open, set] = useState(false);
  const ref = useRef(null);
  useEffect(() => {
    const hide = (e) => {
      if (!ref.current?.contains(e.target)) set(false);
    };
    if (open) document.addEventListener('pointerdown', hide);
    return () => document.removeEventListener('pointerdown', hide);
  }, [open]);
  return (
    <div
      className="pop"
      ref={ref}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          set(false);
          ref.current.firstChild.focus();
        }
      }}
      onBlur={(e) => {
        if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget)) set(false);
      }}
    >
      <button
        className={'btn ' + (active || open ? 'tinted' : '')}
        aria-expanded={open}
        aria-label={label}
        onClick={() => set(!open)}
      >
        {trigger}
      </button>
      {open && <div className="pop-body">{children(() => set(false))}</div>}
    </div>
  );
}
export function Empty({ title, detail, action, label }) {
  return (
    <div className="empty">
      <Box size={26} />
      <h3>{title}</h3>
      {detail && <p>{detail}</p>}
      {action && (
        <button className="btn" onClick={action}>
          {label}
          <ArrowRight size={15} />
        </button>
      )}
    </div>
  );
}
export function Failure({ retry, message = 'Could not load this page.' }) {
  return <Empty title={message} label="Try again" action={retry} />;
}
export function Skeleton({ board = false }) {
  return (
    <div aria-label="Loading" role="status" className={'skeleton ' + (board ? 'sk-board' : '')}>
      {Array.from({ length: board ? 8 : 4 }, (_, i) => (
        <div key={i} />
      ))}
    </div>
  );
}

export function Conflicts({ editor, members = [] }) {
  function display(name, value) {
    if (name === 'assignee')
      return value ? members.find((m) => m._id === value)?.name || 'Former member' : 'Unassigned';
    return (Array.isArray(value) ? value.join(', ') : value) || 'Empty';
  }
  return editor.conflicts.map((name) => (
    <section className="conflict" key={name} aria-label={'Resolve ' + name} aria-live="polite">
      <strong>Both editors changed {name === 'due' ? 'the due date' : 'the ' + name}.</strong>
      <p>Server · {display(name, editor.server[name])}</p>
      <p>Your draft · {display(name, editor.values[name])}</p>
      <button type="button" className="btn" onClick={() => editor.resolve(name, false)}>
        Use server
      </button>
      <button type="button" className="btn" onClick={() => editor.resolve(name, true)}>
        Keep mine
      </button>
    </section>
  ));
}
