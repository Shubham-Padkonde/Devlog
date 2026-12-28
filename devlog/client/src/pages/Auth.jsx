import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ArrowRight, Eye, EyeOff } from 'lucide-react';
import { cache, api, message, clearPrivateQueries, sessionChanged } from '../utils/api';
import { Logo } from '../components/Kit';
import Twilight from '../components/Twilight';
import './auth.css';

export default function Auth(props) {
  return (
    <main className="auth">
      <AuthForm key={props.register ? 'register' : 'login'} {...props} />
      <Twilight />
    </main>
  );
}

function AuthForm({ register, returnTo, demo }) {
  const navigate = useNavigate();
  const [visible, show] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  async function signIn(url, form) {
    setBusy(true);
    setError('');
    try {
      const { data } = await api.post(url, form);
      sessionStorage.removeItem('signedOut');
      cache.cancelQueries({ queryKey: ['session'] });
      clearPrivateQueries();
      cache.setQueryData(['session'], data);
      sessionChanged();
      navigate(returnTo, { replace: true });
    } catch (e) {
      setError(message(e));
      setBusy(false);
    }
  }
  return (
    <form
      aria-labelledby="auth-title"
      aria-describedby="auth-help"
      onSubmit={(e) => {
        e.preventDefault();
        signIn(
          register ? '/auth/register' : '/auth/login',
          Object.fromEntries(new FormData(e.currentTarget))
        );
      }}
    >
      <Logo />
      <h1 id="auth-title">{register ? 'Create your account' : 'Welcome back'}</h1>
      <p id="auth-help">
        {import.meta.env.VITE_TEMPORARY_WORKSPACE === '1'
          ? 'Temporary workspace. Use test details only. Data resets when the server sleeps or restarts.'
          : register ? 'Set up your DevLog workspace.' : 'Sign in to your DevLog workspace.'}
      </p>
      {register && (
        <label>
          Full name
          <input name="name" autoComplete="name" placeholder="Your full name" required maxLength={90} />
        </label>
      )}
      {!register && cache.getQueryData(['session'])?.expired && (
        <p role="status">Your session ended. Sign in again to continue.</p>
      )}
      <label>
        Email
        <input name="email" type="email" autoComplete="email" required placeholder="you@company.com" />
      </label>
      <div className="password-field">
        <label htmlFor="account-password">Password</label>
        <div className="password">
          <input
            id="account-password"
            name="password"
            type={visible ? 'text' : 'password'}
            required
            minLength={register ? 8 : 1}
            autoComplete={register ? 'new-password' : 'current-password'}
            placeholder={register ? 'At least 8 characters' : 'Enter your password'}
          />
          <button
            className="icon-btn"
            type="button"
            aria-label={visible ? 'Hide password' : 'Show password'}
            onClick={() => show(!visible)}
          >
            {visible ? <EyeOff /> : <Eye />}
          </button>
        </div>
      </div>
      {error && <p role="alert">{error}</p>}
      <button className="btn primary" disabled={busy}>
        {busy ? 'Please wait…' : register ? 'Create account' : 'Sign in'}
        <ArrowRight size={17} />
      </button>
      {import.meta.env.MODE === 'demo' && demo && (
        <button type="button" className="btn" disabled={busy} onClick={() => signIn('/demo')}>
          Open demo workspace
        </button>
      )}
      <p>
        {register ? 'Already registered?' : 'New to DevLog?'}{' '}
        <Link to={register ? '/login' : '/register'}>{register ? 'Sign in' : 'Create account'}</Link>
      </p>
    </form>
  );
}
