import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { AuthProvider, useAuth } from './auth';
import { DbGate } from './components/DbGate';
import { Shell } from './components/Shell';
import { LoginPage } from './pages/LoginPage';
import { HomePage } from './pages/HomePage';
import { AccountPage } from './pages/AccountPage';
import { InstallerPage } from './pages/InstallerPage';
import { RecordsPage } from './pages/RecordsPage';
import { RecordPage } from './pages/RecordPage';
import { ServicesPage } from './pages/ServicesPage';
import { FormBuilderPage } from './pages/FormBuilderPage';
import { ProvidersPage } from './pages/ProvidersPage';
import { ActivityPage } from './pages/ActivityPage';
import { SettingsPage } from './pages/SettingsPage';
import { ReportEditorPage, ReportViewPage, ReportsPage } from './pages/ReportsPage';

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
              <Route path="/records" element={<RecordsPage />} />
              <Route path="/records/:id" element={<RecordPage />} />
              <Route path="/services" element={<ServicesPage />} />
              <Route path="/services/:id" element={<FormBuilderPage />} />
              <Route path="/providers" element={<ProvidersPage />} />
              <Route path="/activity" element={<ActivityPage />} />
              <Route path="/settings" element={<SettingsPage />} />
              <Route path="/reports" element={<ReportsPage />} />
              <Route path="/reports/:id" element={<ReportEditorPage />} />
            </Route>
            <Route
              path="/reports/:id/view"
              element={
                <RequireLogin>
                  <ReportViewPage />
                </RequireLogin>
              }
            />
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </AuthProvider>
      </BrowserRouter>
    </DbGate>
  );
}
