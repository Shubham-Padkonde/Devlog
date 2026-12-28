import { useState, lazy, Suspense } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Routes, Route, Navigate, useLocation } from 'react-router-dom';
import { Toaster } from 'react-hot-toast';
import { session } from './utils/api';
import Shell from './components/Shell';
import Auth from './pages/Auth';
import { Skeleton, Failure } from './components/Kit';
const Imports = lazy(() => import('./pages/Imports'));
const Today = lazy(() => import('./pages/Today'));
const Inbox = lazy(() => import('./pages/Inbox'));
const Board = lazy(() => import('./pages/Board'));
const Engineering = lazy(() => import('./pages/Engineering'));
const Planning = lazy(() => import('./pages/Planning'));
import Projects from './pages/Projects';
import Team from './pages/Team';

export default function App() {
  const [dark, setDark] = useState(() => localStorage.getItem('theme') === 'dark');
  const auth = useQuery({ queryKey: ['session'], queryFn: session, staleTime: Infinity, networkMode: 'always' });
  const { pathname, search } = useLocation();
  const user = auth.data?.user;
  function toggle() {
    localStorage.setItem('theme', dark ? 'light' : 'dark');
    setDark(!dark);
  }
  const isAuth = ['/login', '/register'].includes(pathname);
  return (
    <div data-theme={dark ? 'dark' : 'light'}>
      <Toaster
        position="bottom-center"
        toastOptions={{ style: { fontSize: 14, color: 'var(--ink)', background: 'var(--surface)' } }}
      />
      {auth.isPending ? (
        <Skeleton />
      ) : auth.isError && !user ? (
        <Failure retry={auth.refetch} message={navigator.onLine
          ? 'Unable to check your session.' : 'Unable to check your session. Go online and try again.'} />
      ) : !user ? (
        <Auth
          register={pathname === '/register'}
          demo={auth.data.demo}
          returnTo={isAuth ? '/' : pathname + search}
        />
      ) : (
        <Suspense fallback={<Skeleton board />}>
          <Routes>
            <Route element={<Shell key={user._id} user={user} toggle={toggle} dark={dark} />}>
              <Route path="/projects/:id/board" element={<Board />} />
              <Route path="/projects/:id/engineering" element={<Engineering />} />
              <Route path="/projects/:id/planning" element={<Planning />} />
              <Route path="/imports" element={<Imports />} />
              <Route path="/today" element={<Today />} />
              <Route path="/inbox" element={<Inbox />} />
              <Route path="/my-issues" element={<Board mine />} />
              <Route path="/dashboard" element={<Projects dashboard />} />
              <Route path="/projects" element={<Projects />} />
              <Route path="/team" element={<Team />} />
              <Route path="*" element={<Navigate to="/" replace />} />
            </Route>
          </Routes>
        </Suspense>
      )}
    </div>
  );
}
