import { lazy, Suspense } from 'react';
import { Routes, Route, Navigate } from 'react-router-dom';
import { Toaster } from 'react-hot-toast';
import * as Sentry from '@sentry/react';
import { ThemeProvider } from './context/ThemeContext';
import { AuthProvider } from './context/AuthContext';
import { PomodoroProvider } from './context/PomodoroContext';
import { GamificationProvider } from './context/GamificationContext';
import ProtectedRoute from './components/ProtectedRoute';
import AIChatbot from './components/AIChatbot';

const Home = lazy(() => import('./pages/Home'));
const Login = lazy(() => import('./pages/Login'));
const Register = lazy(() => import('./pages/Register'));
const Dashboard = lazy(() => import('./pages/Dashboard'));
const MyTasks = lazy(() => import('./pages/MyTasks'));
const Kanban = lazy(() => import('./pages/Kanban'));
const Calendar = lazy(() => import('./pages/Calendar'));
const TaskDetail = lazy(() => import('./pages/TaskDetail'));
const Profile = lazy(() => import('./pages/Profile'));
const OAuthSuccess = lazy(() => import('./pages/OAuthSuccess'));

const PageLoader = () => (
  <div className="min-h-screen flex items-center justify-center bg-slate-50 dark:bg-slate-950">
    <div className="w-9 h-9 border-4 border-indigo-500 border-t-transparent rounded-full animate-spin" />
  </div>
);

const RouteErrorFallback = ({ error }) => (
  <div className="min-h-screen flex flex-col items-center justify-center bg-slate-50 dark:bg-slate-950 p-6 text-center">
    <div className="w-14 h-14 bg-red-100 dark:bg-red-900/30 text-red-500 rounded-2xl flex items-center justify-center mb-4 text-2xl">⚠️</div>
    <h2 className="text-xl font-bold text-slate-800 dark:text-slate-100 mb-2">Đã có lỗi xảy ra khi tải trang</h2>
    <p className="text-sm text-slate-500 dark:text-slate-400 max-w-md mb-6">{error?.message || 'Vui lòng thử lại hoặc tải lại trang.'}</p>
    <button
      onClick={() => window.location.reload()}
      className="px-5 py-2.5 bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl font-semibold shadow-lg shadow-indigo-500/25 transition-all text-sm"
    >
      Tải lại trang
    </button>
  </div>
);

function App() {
  return (
    <ThemeProvider>
      <GamificationProvider>
        <AuthProvider>
          <PomodoroProvider>
            <Toaster
              position="bottom-right"
              toastOptions={{
                className: 'dark:bg-slate-800 dark:text-white',
                style: {
                  borderRadius: '10px',
                  background: '#333',
                  color: '#fff',
                },
              }}
            />
            <Sentry.ErrorBoundary fallback={RouteErrorFallback}>
              <Suspense fallback={<PageLoader />}>
                <Routes>
                  <Route path="/" element={<Home />} />
                  <Route path="/login" element={<Login />} />
                  <Route path="/register" element={<Register />} />
                  <Route path="/oauth-success" element={<OAuthSuccess />} />

                  {/* Protected Routes */}
                  <Route element={<ProtectedRoute />}>
                    <Route path="/dashboard" element={<Dashboard />} />
                    <Route path="/my-tasks" element={<MyTasks />} />
                    <Route path="/kanban" element={<Kanban />} />
                    <Route path="/calendar" element={<Calendar />} />
                    <Route path="/tasks/:id" element={<TaskDetail />} />
                    <Route path="/profile" element={<Profile />} />
                    <Route path="*" element={<Navigate to="/dashboard" replace />} />
                  </Route>
                </Routes>
              </Suspense>
            </Sentry.ErrorBoundary>
            {/* Render Chatbot globally */}
            <AIChatbot />
          </PomodoroProvider>
        </AuthProvider>
      </GamificationProvider>
    </ThemeProvider>
  );
}

export default App;
