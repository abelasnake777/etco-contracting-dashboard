import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { AuthProvider, useAuth } from './auth';
import { DbGate } from './components/DbGate';
import { Shell } from './components/Shell';
import { LoginPage } from './pages/LoginPage';
import { HomePage } from './pages/HomePage';
import { AccountPage } from './pages/AccountPage';
import { InstallerPage } from './pages/InstallerPage';

function RequireLogin({ children }: { children: React.ReactNode }) {
  const { me, loading } = useAuth();
  if (loading) return null;
  return me ? <>{children}</> : <Navigate to="/login" replace />;
}

export function App() {
  return (
    <DbGate>
      <BrowserRouter>
        <AuthProvider>
          <Routes>
            <Route path="/login" element={<LoginPage />} />
            <Route path="/installer" element={<InstallerPage />} />
            <Route
              element={
                <RequireLogin>
                  <Shell />
                </RequireLogin>
              }
            >
              <Route path="/" element={<HomePage />} />
              <Route path="/account" element={<AccountPage />} />
            </Route>
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </AuthProvider>
      </BrowserRouter>
    </DbGate>
  );
}
